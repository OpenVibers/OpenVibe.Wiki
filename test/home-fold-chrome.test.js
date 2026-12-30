'use strict';
// The home draws what is far below the first screen when the reader gets near it (server/render/layout.js FOLD_HEAD,
// openvibe-shared docs/fold.md). The served HTML is whole: <main> is the fold's root for / only, the shelves, the pages to
// start with and the folds under them are its blocks, and nothing in the hero is one; no other page folds but for the
// shared footer (a block on every page since openvibe-shared 4.583.0), and the head line is loaded once. In real Chrome
// at 390 (touch), 768 and 1280: what is on the first screen is open and what is far below is folded; a hard swipe to the
// bottom never shows a folded block; the page shifts no more than the same page unfolded as it loads, never scrolls
// sideways, keeps the blocks' places for the next visit, and is not folded on a reload or on a visit to an #anchor; a jump
// to an #anchor inside a folded block opens it, and so does a Boost swap back to the home.
//   node test/home-fold-chrome.test.js
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const express = require('express');
const shared = require('openvibe-shared/serve');
const H = require('./helpers');
const { seed } = require('../server/wiki/seed');
let h;
try { h = require('openvibe-shared/browser-harness'); } catch { h = null; }

const BLOCKS = ['shelf-1', 'read', 'wikis', 'faq', 'network', 'shipped'];
// The Network's site groups, so the official wiki's pages are shelved as on openvibe.wiki.
const CHROME = JSON.stringify({
    groups: [{ id: 'watch', name: 'Watch & stream' }, { id: 'talk', name: 'Talk & belong' }, { id: 'build', name: 'For developers' }],
    nav: [['live', 'watch'], ['media', 'watch'], ['chat', 'talk'], ['community', 'talk'], ['codes', 'build'], ['wiki', 'build']]
        .map(([id, group]) => ({ id, url: `https://openvibe.${id}/`, group })),
});

const STATE = `(() => {
    const blocks = [...document.querySelectorAll('[data-ov-fold-root] [data-ov-fold]')].map((b) => {
        const r = b.getBoundingClientRect();
        return { name: b.dataset.ovFold, open: !document.documentElement.hasAttribute('data-ov-folding') || b.hasAttribute('data-ov-open'),
            top: r.top, bottom: r.bottom, shown: [...b.children].some((c) => getComputedStyle(c).display !== 'none') };
    });
    return { folding: document.documentElement.hasAttribute('data-ov-folding'), blocks, vh: innerHeight, y: scrollY,
        cls: Math.round(window.__cls * 1000) / 1000, wide: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        kept: (() => { try { return JSON.parse(localStorage.getItem('ov_fold') || '{}')['/'] || null; } catch { return null; } })() };
})()`;
const WATCH = `(() => { window.__cls = 0;
    new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: 'layout-shift', buffered: true }); })()`;
// Every frame of a swipe: a folded block that is on the screen.
const SAMPLE = `(() => { window.__seen = []; window.__frames = 0; window.__sampling = true;
    const tick = () => { if (!window.__sampling) return; window.__frames++;
        for (const b of document.querySelectorAll('[data-ov-fold]:not([data-ov-open])')) { const r = b.getBoundingClientRect(); if (r.height && r.top < innerHeight && r.bottom > 0) window.__seen.push(b.dataset.ovFold + '@' + Math.round(scrollY)); }
        requestAnimationFrame(tick); };
    requestAnimationFrame(tick); })()`;
// In how many frames of a swipe a folded block was on the screen (several blocks in one frame are one).
const framesWith = (swipe) => new Set(swipe.seen.map((x) => x.split('@')[1])).size;

(async () => {
    const frame = http.createServer((_q, r) => { r.writeHead(200, { 'content-type': 'application/json' }); r.end(CHROME); });
    await new Promise((ok) => frame.listen(0, '127.0.0.1', ok));
    const wiki = await H.boot({ env: { WIKI_FRAME_URL: `http://127.0.0.1:${frame.address().port}/api/chrome` } });
    let html, recent;
    try {
        await seed(wiki.svc, JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'seeds', 'openvibe.json'), 'utf8')), { log: H.quiet });
        for (const [slug, name] of [['classic-rock', 'Classic rock'], ['tokyo', 'Tokyo'], ['jazz', 'Jazz']]) {
            await wiki.svc.createSpace({ slug, name, description: `Every page about ${name}.`, kind: 'user', visibility: 'public' }, { kind: 'user', subject: H.subject(), staff: false });
        }
        const r = await H.req(wiki, 'GET', '/');
        assert.strictEqual(r.status, 200);
        html = r.text;
        recent = (await H.req(wiki, 'GET', '/recent')).text;
    } finally { await wiki.stop(); frame.close(); }

    // The served HTML: <main> is the root for / only, each block once, none in the hero, and all of it there.
    assert.strictEqual((html.match(/data-ov-fold-root=/g) || []).length, 1, 'one fold root');
    assert.ok(html.includes('<main id="main" class="wk-main" data-ov-fold-root="/">'), '<main> is the fold root, for / only');
    for (const name of BLOCKS) assert.strictEqual((html.match(new RegExp(`<[a-z]+ [^<>]*data-ov-fold="${name}"`, 'g')) || []).length, 1, `${name} is a block once`);
    const hero = html.slice(html.indexOf('<section class="sc-hero'), html.indexOf('data-ov-fold="shelf-1"'));
    assert.ok(hero.length > 1000 && !/data-ov-fold=/.test(hero), 'nothing in the hero is folded');
    for (const text of ['The OpenVibe wiki', 'Most linked pages', 'Recently revised', 'Community wikis', 'Classic rock', 'Who can start a wiki?', 'Part of OpenVibe', 'Recently shipped on OpenVibe.Wiki']) {
        assert.ok(html.includes(text), `"${text}" is in the HTML`);
    }
    const line = /<script src="\/shared\/ov-fold-first\.js\?v=[0-9a-f]+"><\/script>\n/.exec(html);
    assert.ok(line, 'the home loads the shared fold');
    // openvibe-shared/shell prints the head line on every page (4.583.0); the home must not load it a second time.
    assert.strictEqual((html.match(/ov-fold-first\.js/g) || []).length, 1, 'the home loads the shared fold once');
    const after = html.slice(html.indexOf(line[0]) + line[0].length, html.indexOf('</head>'));
    assert.ok(html.indexOf(line[0]) > html.lastIndexOf('rel="stylesheet"', html.indexOf('</head>')) && html.indexOf(line[0]) < html.indexOf('</head>')
        && !/rel="stylesheet"|<script [^>]*src="(?![^"]*"[^>]* defer)/.test(after), 'the head line comes after every stylesheet in <head>, not deferred, and nothing after it in <head> blocks');
    // Every page has the shared head line and the shared footer as a block of its own (openvibe-shared 4.583.0, docs/fold.md);
    // no other page has a fold root or a block of Wiki's, nor the home's Boost line.
    assert.strictEqual((recent.match(/ov-fold-first\.js/g) || []).length, 1, 'another page loads the shared fold once, from the shell');
    assert.deepStrictEqual((recent.match(/data-ov-fold(?:-root)?(?:="[^"]*")?/g) || []), ['data-ov-fold-root', 'data-ov-fold="ov-footer"'], 'no other page folds anything but the shared footer');
    assert.ok(!recent.includes('OVFold.openAll'), 'no other page opens a fold on a Boost swap');

    if (process.env.OV_SKIP_BROWSER === '1' || !h || !h.findChrome()) {
        if (process.env.OV_REQUIRE_BROWSER === '1') throw new Error('home-fold-chrome requires Chrome');
        console.log('home-fold-chrome: skipped (no Chrome)');
        return;
    }
    const serve = (page) => {
        const app = express();
        app.get('/', (_q, res) => res.type('html').send(page));
        app.use('/shared', shared.handler());
        app.use(express.static(path.join(__dirname, '..', 'public')));
        return new Promise((resolve, reject) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); s.once('error', reject); });
    };
    const folded = await serve(html), unfolded = await serve(html.replace(line[0], ''));
    const url = (s, rest = '') => `http://127.0.0.1:${s.address().port}/${rest}`;
    const b = await h.launch({ tmpDir: fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-fold-')) });
    try {
        let farFolded = 0;
        for (const width of [390, 768, 1280]) {
            const where = `${width}px`, height = width < 700 ? 844 : 900;
            const tab = async () => {
                const t = await h.openPage(b, await b.newContext(), { width, height, block: ['https://*', '*/shared/ov-trending.js*'] });
                await t.send('Page.addScriptToEvaluateOnNewDocument', { source: WATCH });
                return t;
            };
            // One visit: load, then a hard swipe to the bottom at 6000 px/s (headless Chrome scrolls no synthesized touch;
            // the part reads the scroll's speed whatever moves it).
            const visit = async (p, to, swipeToo = true) => {
                await p.goto(to, { quietMs: 300, maxMs: 20000 });
                const loaded = await p.evaluate(STATE);
                if (!swipeToo) return { loaded };
                await p.evaluate(SAMPLE);
                const total = await p.evaluate('document.documentElement.scrollHeight');
                await p.send('Input.synthesizeScrollGesture', { x: Math.round(width / 2), y: Math.round(height * 0.7), yDistance: -total, speed: 6000 }, 30000);
                await p.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
                const swipe = await p.evaluate('(() => { window.__sampling = false; return { seen: window.__seen, frames: window.__frames, y: scrollY }; })()');
                return { loaded, swipe, after: await p.evaluate(STATE) };
            };
            const p = await tab();
            try {
                const { loaded: s, swipe, after } = await visit(p, url(folded));
                assert.strictEqual(s.folding, true, `${where}: a fresh visit folds`);
                for (const x of s.blocks) {
                    if (x.top < s.vh && x.bottom > 0) assert.ok(x.open && x.shown, `${where}: ${x.name} is on the first screen and open`);
                    if (x.top > s.vh * 2.2) { farFolded++; assert.ok(!x.open && !x.shown, `${where}: ${x.name}, far below the first screen, is folded (top ${Math.round(x.top)})`); }
                }
                assert.strictEqual(s.wide, false, `${where}: no sideways scroll`);
                assert.ok(swipe.frames >= 5 && swipe.y > 1000, `${where}: the swipe ran (${swipe.frames} frames, at ${swipe.y})`);
                // Two frames at most, as on OpenVibe.Network and OpenVibe.Live: a machine at twice its load may draw one.
                assert.ok(framesWith(swipe) <= 2, `${where}: a hard swipe never shows a folded block: ${swipe.seen}`);
                assert.ok(after.blocks.every((x) => x.open && x.shown), `${where}: every block passed is open`);
                assert.strictEqual(after.wide, false, `${where}: no sideways scroll once open`);

                // The same visit unfolded: the folded page shifts no more as it loads.
                const q = await tab();
                let plain;
                try { plain = await visit(q, url(unfolded), false); } finally { await q.close(); }
                assert.strictEqual(plain.loaded.folding, false);
                assert.ok(s.cls <= plain.loaded.cls + 0.005, `${where}: layout shift at the load ${s.cls} folded, ${plain.loaded.cls} unfolded`);

                // Leaving keeps each block's place at this width, and the next visit takes it.
                const { loaded: next, swipe: swipe2 } = await visit(p, url(folded));
                const kept = (next.kept || {})[`w${width}`] || {};
                assert.ok(next.folding && Object.keys(kept).length >= 3, `${where}: the blocks' places are kept for the next visit (${Object.keys(kept)})`);
                for (const x of next.blocks.filter((y) => !y.open && kept[y.name])) assert.ok(Math.abs(x.bottom - x.top - kept[x.name][0]) <= 1, `${where}: folded again, ${x.name} takes the place it took open (${Math.round(x.bottom - x.top)}, ${kept[x.name][0]})`);
                assert.ok(framesWith(swipe2) <= 2, `${where}: the next visit's hard swipe shows no folded block either: ${swipe2.seen}`);

                // The ways in that open everything are the head's and Shared's, the same at any width: checked on a phone.
                if (width !== 390) { console.log(`home-fold-chrome ${where}: ok (folded at load: ${s.blocks.filter((x) => !x.open).map((x) => x.name).join(', ') || 'none'}; swipe ${swipe.frames} frames; shift at load ${s.cls} vs ${plain.loaded.cls})`); continue; }
                // A jump to an #anchor inside a folded block opens it and goes there.
                await p.goto(url(folded), { quietMs: 300, maxMs: 20000 });
                assert.ok((await p.evaluate(STATE)).blocks.some((x) => x.name === 'faq' && !x.open), `${where}: the questions start folded`);
                await p.evaluate("location.hash = '#wk-faq-h'");
                await h.eventually(async () => {
                    const st = await p.evaluate(STATE), faq = st.blocks.find((x) => x.name === 'faq');
                    assert.ok(faq.open && faq.shown && faq.top < st.vh && faq.bottom > 0, `${where}: #wk-faq-h opens the questions and shows them (${JSON.stringify(faq)})`);
                }, { timeout: 4000 });
                // A Boost swap back to the home opens all of it (the part watches the blocks it was loaded with).
                await p.goto(url(folded), { quietMs: 300, maxMs: 20000 });
                await p.evaluate("document.dispatchEvent(new CustomEvent('ov:boost:load'))");
                assert.ok((await p.evaluate(STATE)).blocks.every((x) => x.open && x.shown), `${where}: a Boost swap opens every block`);

                // A reload, and a visit to an #anchor, are not folded.
                await p.send('Page.reload');
                await h.eventually(async () => assert.strictEqual(await p.evaluate('document.readyState'), 'complete'), { timeout: 15000 });
                const again = await p.evaluate(STATE);
                assert.ok(!again.folding && again.blocks.every((x) => x.shown), `${where}: a reload is not folded`);
                const a = await tab();
                try {
                    await a.goto(url(folded, '#network'), { quietMs: 300, maxMs: 20000 });
                    assert.ok((await a.evaluate(STATE)).blocks.every((x) => x.shown), `${where}: a visit to /#network is not folded`);
                } finally { await a.close(); }
                console.log(`home-fold-chrome ${where}: ok (folded at load: ${s.blocks.filter((x) => !x.open).map((x) => x.name).join(', ') || 'none'}; swipe ${swipe.frames} frames; shift at load ${s.cls} vs ${plain.loaded.cls})`);
            } finally { await p.close(); }
        }
        assert.ok(farFolded >= 6, `blocks far below the first screen were checked folded (${farFolded})`);
    } finally {
        await b.close();
        folded.close(); unfolded.close();
    }
    console.log('home-fold-chrome: ok');
})().catch((e) => { console.error(e); process.exit(1); });
