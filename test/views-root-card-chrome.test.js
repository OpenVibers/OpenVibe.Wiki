'use strict';
// The official shelf's "Start with…" card carries its view count (views on everything, 12-25). `.wk-h-root span` made
// every span inside that card a block, also the shared count place (.ov-view-count) and its number (.ov-view-num): the
// eye stood on one line and the number on the next, and the card was a line taller. In real Chrome, with the home's own
// markup from the app, wiki.css and openvibe-shared's ov-views.js filling the place from the server's number: the eye
// and the number share one line at 390 and 1280 px, like every other card's count.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
let hb;
try { hb = require('openvibe-shared/browser-harness'); } catch { hb = null; }
if (process.env.OV_SKIP_BROWSER === '1' || !hb || !hb.findChrome()) { console.log('views-root-card-chrome: skipped (no Chrome)'); process.exit(0); }
const H = require('./helpers');
const { seed } = require('../server/wiki/seed');

const root = path.join(__dirname, '..');
const shared = path.join(root, 'node_modules', 'openvibe-shared');
const official = {
    space: { slug: 'openvibe', name: 'OpenVibe', description: 'The official fixture wiki.', kind: 'official', visibility: 'public' },
    pages: [
        { title: 'OpenVibe', parent: null, body: `**OpenVibe** is a fixture. It links to [[OpenVibe.Notes]]. ${H.LONG}\n`, summary: 'The root.' },
        { title: 'OpenVibe.Notes', parent: 'OpenVibe', body: `Notes. ${H.LONG}\n`, summary: 'Notes.' },
    ],
};
// The page never reaches the network: Media's view store answers nothing, and the number comes from the card.
const noNetwork = '<script>window.fetch = () => new Promise(() => {}); navigator.sendBeacon = () => true;</script>';
const measure = `new Promise((done) => {
    const read = () => {
        const place = document.querySelector('.wk-h-root .ov-view-count');
        const eye = place && place.querySelector('.ov-view-eye'), num = place && place.querySelector('.ov-view-num');
        if (!eye || !num) return false;
        const e = eye.getBoundingClientRect(), n = num.getBoundingClientRect();
        done({ text: num.textContent, eyeMid: e.top + e.height / 2, numMid: n.top + n.height / 2, eyeRight: e.right, numLeft: n.left,
            height: place.getBoundingClientRect().height, line: parseFloat(getComputedStyle(place).fontSize) * 1.6 });
        return true;
    };
    if (!read()) new MutationObserver((_, mo) => { if (read()) mo.disconnect(); }).observe(document.body, { childList: true, subtree: true });
})`;

(async () => {
    const fetch = async (url) => {
        const u = new URL(String(url));
        const counts = {};
        for (const ref of JSON.parse(u.searchParams.get('refs') || '[]')) counts[`${ref.service}:${ref.kind}:${ref.id}`] = { views: 1234 };
        return new Response(JSON.stringify({ counts }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    const h = await H.boot({ env: { OV_MEDIA_INTERNAL_URL: 'http://media.test' }, fetch });
    let card;
    try {
        await seed(h.svc, official, { log: H.quiet });
        const r = await H.req(h, 'GET', '/');
        assert.strictEqual(r.status, 200);
        card = (/<p class="wk-h-root">[\s\S]*?<\/p>/.exec(r.text) || [])[0];
        assert.ok(card && card.includes('data-ov-views="1234"') && card.includes('data-ov-view-count'), `the root card carries its number and place: ${card}`);
    } finally {
        await h.stop();
    }
    const page = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">${noNetwork}
<link rel="stylesheet" href="/wiki.css"><script src="/shared/ov-views.js" defer></script></head><body><main style="padding:0 16px">${card}</main></body></html>`;
    const server = http.createServer((req, res) => {
        if (req.url === '/wiki.css') { res.writeHead(200, { 'content-type': 'text/css' }); return res.end(fs.readFileSync(path.join(root, 'public', 'css', 'wiki.css'))); }
        const file = /^\/shared\/(ov-views\.(?:js|css))(?:\?|$)/.exec(req.url);
        if (file) { res.writeHead(200, { 'content-type': file[1].endsWith('.js') ? 'text/javascript' : 'text/css' }); return res.end(fs.readFileSync(path.join(shared, file[1]))); }
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(page);
    });
    await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
    const browser = await hb.launch({ tmpDir: fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-root-views-')) });
    try {
        for (const width of [390, 1280]) {
            const p = await hb.openPage(browser, await browser.newContext(), { width, height: 800 });
            await p.goto(`http://127.0.0.1:${server.address().port}/`, { maxMs: 6000 });
            const m = await p.evaluate(measure);
            assert.strictEqual(m.text, '1.2k', `the shared client drew the server's number: ${JSON.stringify(m)}`);
            assert.ok(Math.abs(m.eyeMid - m.numMid) < 4 && m.numLeft >= m.eyeRight, `${width} px: the eye and the number share one line: ${JSON.stringify(m)}`);
            assert.ok(m.height < m.line, `${width} px: the count is one line tall: ${JSON.stringify(m)}`);
        }
        console.log('views-root-card-chrome: the "Start with" card shows its eye and number on one line at 390 and 1280 px');
    } finally {
        await browser.close();
        server.close();
    }
})().catch((e) => { console.error(e); process.exit(1); });
