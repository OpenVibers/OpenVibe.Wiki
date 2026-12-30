'use strict';
// The home's fold (server/render/layout.js FOLD_HEAD) and Boost (openvibe-shared/boost.js, which swaps <main> in place only
// when the next page names the same external scripts as the one shown). With the fold's head line on the home alone, and
// ov-fold.js added by itself when the home folds, every move to or from the home was a full page load. Here, on the real
// app: every page names the same scripts; in real Chrome at 390 px a folded home still draws its blocks as the reader
// nears them, Boost moves from it and back to it in place, Back finds it whole at the place it was left, a move to it from
// another page is in place and whole, and a home whose ov-fold.js never comes is not left folded.
//   node test/home-fold-boost-chrome.test.js
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const H = require('./helpers');
const { seed } = require('../server/wiki/seed');
let h;
try { h = require('openvibe-shared/browser-harness'); } catch { h = null; }

// The external scripts a page's HTML names, as Boost compares them (path only, sorted, each as often as it is named).
const scriptsOf = (html) => [...html.matchAll(/<script\b[^>]*\bsrc="([^"?#]+)/g)].map((m) => m[1]).sort().join(' ');
const STATE = `(() => {
    const blocks = [...document.querySelectorAll('[data-ov-fold-root] [data-ov-fold]')].map((b) => ({ name: b.dataset.ovFold,
        shown: [...b.children].some((c) => getComputedStyle(c).display !== 'none') }));
    return { at: location.pathname + location.search, kept: window.__mark === 1, folding: document.documentElement.hasAttribute('data-ov-folding'),
        blocks, y: Math.round(scrollY), watching: !!(window.OVFold && OVFold.watching), foldTags: document.querySelectorAll('script[src*="/ov-fold.js"]').length };
})()`;

(async () => {
    const frame = http.createServer((_q, r) => { r.writeHead(200, { 'content-type': 'application/json' }); r.end('{"groups":[],"nav":[]}'); });
    await new Promise((ok) => frame.listen(0, '127.0.0.1', ok));
    const wiki = await H.boot({ env: { WIKI_FRAME_URL: `http://127.0.0.1:${frame.address().port}/api/chrome` } });
    let b = null;
    try {
        await seed(wiki.svc, JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'seeds', 'openvibe.json'), 'utf8')), { log: H.quiet });
        await wiki.svc.createSpace({ slug: 'jazz', name: 'Jazz', description: 'Every page about jazz.', kind: 'user', visibility: 'public' }, { kind: 'user', subject: H.subject(), staff: false });

        // The served HTML: the home and the pages Boost moves between name the same external scripts.
        const home = (await H.req(wiki, 'GET', '/')).text;
        assert.ok(home.includes('data-ov-fold-root="/"') && /<script src="\/shared\/ov-fold-first\.js\?v=[0-9a-f]+"><\/script>/.test(home), 'the home folds');
        for (const p of ['/recent', '/s/jazz', '/search?q=jazz']) {
            const other = (await H.req(wiki, 'GET', p)).text;
            assert.strictEqual(scriptsOf(other), scriptsOf(home), `${p} names the same external scripts as the home, so Boost can swap between them`);
            assert.ok(!other.includes('data-ov-fold'), `${p} does not fold`);
            assert.ok(/<script src="\/shared\/ov-fold-first\.js\?v=[0-9a-f]+" defer><\/script>/.test(other), `${p} names the fold's head file deferred: it blocks nothing there`);
        }

        if (process.env.OV_SKIP_BROWSER === '1' || !h || !h.findChrome()) {
            if (process.env.OV_REQUIRE_BROWSER === '1') throw new Error('home-fold-boost-chrome requires Chrome');
            console.log('home-fold-boost-chrome: skipped (no Chrome)');
            return;
        }
        b = await h.launch({ tmpDir: fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-fold-boost-')) });
        const tab = async (block = []) => h.openPage(b, await b.newContext(), { width: 390, height: 844, block: ['https://*', ...block] });
        const open = async (p, to) => { await p.goto(wiki.base + to, { quietMs: 300, maxMs: 20000 }); await p.evaluate('window.__mark = 1'); return p.evaluate(STATE); };
        const arrive = async (p, at) => {
            await h.eventually(async () => assert.strictEqual((await p.evaluate(STATE)).at, at), { timeout: 10000 });
            await p.settle({ quietMs: 300, maxMs: 10000 });
            return p.evaluate(STATE);
        };

        // A fresh visit folds, and ov-fold.js runs although its tag left the document: a block far below opens as it nears.
        let p = await tab();
        try {
            const s = await open(p, '/');
            assert.ok(s.folding && s.blocks.some((x) => !x.shown), `a fresh visit to the home folds: ${JSON.stringify(s)}`);
            assert.ok(s.watching, 'ov-fold.js runs');
            assert.strictEqual(s.foldTags, 0, 'the tag ov-fold-first.js adds is not left in the document');
            await p.evaluate("document.getElementById('faq').scrollIntoView()");
            await h.eventually(async () => assert.ok((await p.evaluate(STATE)).blocks.find((x) => x.name === 'faq').shown, 'the questions open as they near'), { timeout: 4000 });
        } finally { await p.close(); }

        // From the folded home to another page, and Back: both moves in place, the home whole and where it was left.
        p = await tab();
        try {
            const s = await open(p, '/');
            assert.ok(s.folding && s.blocks.some((x) => !x.shown), 'the home starts folded');
            await p.evaluate('scrollTo(0, 1200)');
            await p.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
            const y = await p.evaluate('Math.round(scrollY)');
            await p.evaluate("OVBoost.controller.go('/recent')");
            const recent = await arrive(p, '/recent');
            assert.ok(recent.kept, 'the move from the home to /recent is a Boost swap, not a page load');
            await p.evaluate('history.back()');
            const back = await arrive(p, '/');
            assert.ok(back.kept, 'Back to the home is a Boost swap, not a page load');
            assert.ok(back.blocks.length >= 5 && back.blocks.every((x) => x.shown), `Back finds the home whole: ${JSON.stringify(back.blocks)}`);
            assert.ok(Math.abs(back.y - y) <= 2, `Back finds the home where it was left (${back.y}, was ${y})`);
        } finally { await p.close(); }

        // From another page to the home: in place, and whole.
        p = await tab();
        try {
            await open(p, '/recent');
            await p.evaluate("OVBoost.controller.go('/')");
            const s = await arrive(p, '/');
            assert.ok(s.kept, 'the move from /recent to the home is a Boost swap, not a page load');
            assert.ok(s.blocks.length >= 5 && s.blocks.every((x) => x.shown), `the home swapped in is whole: ${JSON.stringify(s.blocks)}`);
        } finally { await p.close(); }

        // ov-fold.js never comes: nothing stays folded.
        p = await tab(['*/ov-fold.js*']);
        try {
            await p.goto(`${wiki.base}/`, { quietMs: 300, maxMs: 20000 });
            await h.eventually(async () => {
                const s = await p.evaluate(STATE);
                assert.ok(!s.folding && s.blocks.every((x) => x.shown), `without ov-fold.js the home is whole: ${JSON.stringify(s)}`);
            }, { timeout: 5000 });
        } finally { await p.close(); }
    } finally {
        if (b) await b.close();
        await wiki.stop();
        frame.close();
    }
    console.log('home-fold-boost-chrome: ok');
})().catch((e) => { console.error(e); process.exit(1); });
