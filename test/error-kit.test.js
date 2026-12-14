'use strict';
// The wiki's error pages are openvibe-shared's kit.gone (12-13, the owner, of a not-found page on a phone: "the button
// styles are lame, need icons, and the overall layout and design for these kinda pages needs overhaul"): its icon by what
// happened, Back to the wiki / Search the wiki / Recent changes, a search of the wiki, a report link on a 404, kit.css.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ssr = require('openvibe-publishing/ssr');
const views = require('../server/render/views');

const out = (v) => (ssr.render ? ssr.render(v) : String(v && v.html !== undefined ? v.html : v));
const nf = out(views.errorBody({ status: 404, title: 'Page not found', message: 'Nothing lives at that address.' }));
assert.match(nf, /<section class="ovk-gone[^"]*" aria-labelledby="ovk-gone-h">/, 'the shared card');
assert.match(nf, /<h1 id="ovk-gone-h" class="ovk-gone-title">Page not found<\/h1>/, 'its title');
for (const href of ['/', '/search', '/recent']) {
    const e = href.replace(/\//g, '\\/');
    assert.match(nf, new RegExp(`class="ovk-btn[^"]*"[^>]*href="${e}"|href="${e}"[^>]*class="ovk-btn`), `a way on to ${href}`);
}
const gone = out(views.errorBody({ status: 410, title: 'Gone', message: 'This page was deleted.' }));
assert.match(gone, /ovk-gone/, 'a deleted page too');
assert.ok(!/ovk-gone-foot/.test(gone), 'no broken-link report where nothing is broken');
const pages = fs.readFileSync(path.join(__dirname, '..', 'server', 'http', 'pages.js'), 'utf8');
assert.match(pages, /views\.errorBody\(\{ status, title, message \}\), \{ title, robots: 'noindex, nofollow', styles: \['kit\.css'\] \}/, 'the page links kit.css');
console.log('error kit: the wiki\'s error pages are the shared card with their ways on');
