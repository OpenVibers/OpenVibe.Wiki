'use strict';
// M6-1: one shared home summary serves the layout default, the AI summary
// (llms.txt/llms-full and the home ai-summary meta), the home route's meta
// description and the WebSite JSON-LD; the default home title leads with the
// searched words and carries the brand suffix.
delete process.env.NODE_USE_ENV_PROXY;
process.env.NO_PROXY = '127.0.0.1,localhost';
const assert = require('assert');
const { renderPage, AI_SUMMARY, DEFAULT_DESCRIPTION } = require('../server/render/layout');
const views = require('../server/render/views');

const SHARED = 'Read the OpenVibe wiki or start your own: every page keeps its full revision history, lists the sources behind it and has a discussion thread.';
const config = { baseUrl: 'https://openvibe.wiki' };
const decode = (s) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const titleOf = (html) => decode((html.match(/<title>([^<]*)<\/title>/) || [])[1] || '');
const metaOf = (html, name) => decode((html.match(new RegExp(`<meta (?:name|property)="${name}" content="([^"]*)"`)) || [])[1] || '');

assert.strictEqual(AI_SUMMARY, SHARED, 'AI_SUMMARY is the shared home summary');
assert.strictEqual(DEFAULT_DESCRIPTION, SHARED, 'DEFAULT_DESCRIPTION is the shared home summary');
assert.ok(SHARED.length <= 160, `shared summary too long (${SHARED.length})`);

const html = String(renderPage({ config, path: '/', robots: 'index, follow', body: '<p>x</p>' }));
assert.strictEqual(titleOf(html), 'Wikis with full history and cited sources · OpenVibe.Wiki', 'default home title is searched-words first with the brand suffix');
assert.ok(titleOf(html).length <= 60, `default title too long (${titleOf(html).length})`);
assert.strictEqual(metaOf(html, 'og:title'), titleOf(html), 'og:title matches');
assert.strictEqual(metaOf(html, 'twitter:title'), titleOf(html), 'twitter:title matches');
assert.strictEqual(metaOf(html, 'description'), SHARED, 'default description is the shared summary');
assert.strictEqual(metaOf(html, 'og:description'), SHARED, 'og:description matches');
assert.strictEqual(metaOf(html, 'twitter:description'), SHARED, 'twitter:description matches');
assert.ok(html.includes(SHARED), 'ai-summary meta carries the shared summary');

const ld = views.homeJsonLd({ baseUrl: 'https://openvibe.wiki' });
const site = ld.find((j) => j['@type'] === 'WebSite');
assert.ok(site, 'homeJsonLd carries a WebSite node');
assert.strictEqual(site.description, SHARED, 'WebSite description is the shared summary');

// The JSON-LD literal is shared, not copied: views.js must not carry its own copy of the string.
const viewsSrc = require('fs').readFileSync(require('path').join(__dirname, '..', 'server', 'render', 'views.js'), 'utf8');
assert.ok(!viewsSrc.includes(SHARED), 'views.js does not duplicate the shared summary literal');
assert.ok(viewsSrc.includes('DEFAULT_DESCRIPTION'), 'views.js imports the shared summary constant');

// The agent summary is pinned too: /.well-known/agent.json purpose stays the richer agent-facing text.
const descriptor = require('../server/agent-descriptor');
assert.strictEqual(descriptor.purpose, 'Wikis with page trees, immutable revision history, citations attached to the revision that used them, infoboxes and internal links, and a discussion thread on every page.', 'agent summary stays pinned');

console.log('seo-titles: ok');
