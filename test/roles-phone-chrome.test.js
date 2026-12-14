'use strict';
// A wiki's Roles on a phone (12-13, Codex's UI note #849 at 390 px): the person's usr_ id squeezed the table until Remove
// wrapped as Remo / ve, 74 x 63 px, and the date split between its digits. In real Chrome with wiki.css and the settings
// page's own Roles markup: Remove is one line and at least 44 px tall, no row is wider than the screen, nothing scrolls
// sideways; a computer keeps the table.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
let h;
try { h = require('openvibe-shared/browser-harness'); } catch { h = null; }
if (process.env.OV_SKIP_BROWSER === '1' || !h || !h.findChrome()) { console.log('roles-phone-chrome: skipped (no Chrome)'); process.exit(0); }

const root = path.join(__dirname, '..');
const css = fs.readFileSync(path.join(root, 'public', 'css', 'wiki.css'), 'utf8');
const views = fs.readFileSync(path.join(root, 'server', 'render', 'views.js'), 'utf8');
assert.ok(views.includes('<table class="wk-roles">') && views.includes('<td data-label="Person">'), 'the settings page marks its Roles table');
const row = (who, role) => `<tr><td data-label="Person"><code>${who}</code></td><td data-label="Role">${role}</td><td data-label="Since">2026-12-13</td><td><form class="wk-inline"><button type="submit">Remove</button></form></td></tr>`;
const page = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/wiki.css"></head>
<body><main style="padding:0 16px"><h2>Roles</h2><table class="wk-roles"><thead><tr><th scope="col">Person</th><th scope="col">Role</th><th scope="col">Since</th><th scope="col"><span class="wk-sr">Change</span></th></tr></thead><tbody>
${row('usr_01M9C2WHAE25GYV9EDSSK69FVQ', 'owner')}${row('usr_01M9C2WHAE25GYV9EDSSK69FVR', 'editor')}</tbody></table></main></body></html>`;
const server = http.createServer((req, res) => {
    if (req.url === '/wiki.css') { res.writeHead(200, { 'content-type': 'text/css' }); return res.end(css); }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(page);
});
const measure = `(() => {
    const b = [...document.querySelectorAll('.wk-roles button')].map((x) => { const r = x.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; });
    const lineH = parseFloat(getComputedStyle(document.querySelector('.wk-roles button')).lineHeight) || 20;
    const rows = [...document.querySelectorAll('.wk-roles tr')].map((x) => Math.round(x.getBoundingClientRect().right));
    return { b, lineH, rows, doc: document.documentElement.scrollWidth, display: getComputedStyle(document.querySelector('.wk-roles tbody tr')).display };
})()`;

(async () => {
    await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
    const browser = await h.launch({ tmpDir: fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-roles-')) });
    try {
        const p = await h.openPage(browser, await browser.newContext(), { width: 390, height: 800 });
        await p.goto(`http://127.0.0.1:${server.address().port}/`, { maxMs: 6000 });
        const m = await p.evaluate(measure);
        assert.ok(m.b.every(([, hgt]) => hgt >= 44 && hgt < 44 + m.lineH), `Remove is one line, 44 px or more: ${JSON.stringify(m)}`);
        assert.ok(m.rows.every((r) => r <= 390), `no row past the screen: ${JSON.stringify(m.rows)}`);
        assert.strictEqual(m.doc, 390, 'no sideways scroll');
        const d = await h.openPage(browser, await browser.newContext(), { width: 1280, height: 800 });
        await d.goto(`http://127.0.0.1:${server.address().port}/`, { maxMs: 6000 });
        assert.strictEqual((await d.evaluate(measure)).display, 'table-row', 'a computer keeps the table');
        console.log(`roles-phone-chrome: Remove ${JSON.stringify(m.b[0])} on one line at 390 px; a table at 1280: passed`);
    } finally {
        await browser.close();
        server.close();
    }
})().catch((e) => { console.error(e); process.exit(1); });
