'use strict';
/**
 * Public pages below the home say where they sit and what they belong to (the owner, 12-27: pages say what they belong
 * to; related things link across sites; easy to read for a program): /vibe, /glossary and /updates carry their trail on
 * the page and as BreadcrumbList and have a Markdown twin; an article links to its discussion on OpenVibe.Community and
 * to what else OpenVibe has on its subject, in the HTML the server sends. Nothing private is searched.
 *
 * openvibe-shared/related and openvibe-shared/crawler-readability ship with OpenVibe.Shared #1317. Until the pinned
 * Shared carries them the Wiki still boots, and an article keeps the place the browser fills (checked below too).
 *   node test/pages-say-where-they-sit.test.js
 */
const assert = require('assert');
const H = require('./helpers');
const { loadShared } = require('../server/integrations/related');

let audit = null;
try { audit = require('openvibe-shared/crawler-readability'); } catch (err) { if (err.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED' && err.code !== 'MODULE_NOT_FOUND') throw err; }
const problemsOf = (html, o) => (audit ? audit.page(html, o).problems.map((p) => p.code) : []);

// What the public Search Fabric answers for the page's title: rows on other sites, one here, one private.
const ROWS = [
    { url: 'https://openvibe.video/watch?v=robot', title: 'A robot on a stream', type: 'vod', snippet: 'The build, live.' },
    { url: 'https://openvibe.community/p/robot-thread', title: 'A thread about the robot', type: 'thread' },
    { url: 'https://openvibe.deals/p/raspberry-pi', title: 'Raspberry Pi', type: 'product' },
    { url: 'https://openvibe.wiki/w/robots/raspi-robots', title: 'This page again', type: 'page' },
    { url: 'https://openvibe.pics/p/1?token=abc', title: 'A private picture', type: 'pic' },
];

(async () => {
    // Community names a thread by its access id (cth_…, the id GET /c/:accessId opens); a page whose stored id is an old
    // numeric one ("Old robots") gets no link, since Community answers 404 there.
    const ACCESS = 'cth_RaspiRobotsThread00001';
    const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    const threadOf = (id) => ({ id, ...(typeof id === 'string' ? { access_id: id } : {}), visibility: 'public', comment_count: 0 });
    const fetchStub = async (url, init = {}) => {
        const u = new URL(url);
        if (u.host === 'community.internal') {
            if (u.pathname === '/api/v1/comments/threads/resolve') {
                const old = /Old robots/.test(String(init.body || ''));
                return json(201, { thread: threadOf(old ? 7 : ACCESS), created: true });
            }
            const th = u.pathname.match(/^\/api\/v1\/comments\/threads\/([^/]+)$/);
            if (th) return json(200, { thread: threadOf(/^\d+$/.test(th[1]) ? Number(th[1]) : decodeURIComponent(th[1])), comments: [], next_cursor: null });
            return json(404, { error: 'stub: no route' });
        }
        if (u.host === 'network.test' && u.pathname === '/api/v1/terms') {
            return json(200, { version: '1', terms: [{ id: 't1', label: 'OpenVibe.Live', url: 'https://openvibe.live/', summary: 'Watch streams live.', site: 'live', kind: 'site', aliases: [] }] });
        }
        return json(404, { error: 'stub: no route' });
    };
    const tokens = { getToken: async () => 'stub-token', authHeaders: async () => ({ Authorization: 'Bearer stub-token' }), invalidate() {} };
    // The glossary reads the network term registry with the process's own fetch (server/wiki/terms.js): answer it here.
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
        const u = new URL(String(url));
        if (u.host === 'network.test' && u.pathname === '/api/v1/terms') {
            return json(200, { version: '1', terms: [{ id: 't1', label: 'OpenVibe.Live', url: 'https://openvibe.live/', summary: 'Watch streams live.', site: 'live', kind: 'site', aliases: [] }] });
        }
        return realFetch(url, init);
    };
    const asked = [];
    const relatedFetch = async (url) => { asked.push(url); return { ok: true, json: async () => ({ results: ROWS }) }; };
    const h = await H.boot({ fetch: fetchStub, tokens, relatedFetch, env: { OV_COMMUNITY_INTERNAL_URL: 'http://community.internal' } });
    const drawn = !!loadShared();
    assert.strictEqual(h.platform.related.available, drawn, 'the Wiki boots whether or not the pinned Shared draws relatives');
    try {
        const me = { kind: 'user', subject: H.subject() };
        const space = await h.svc.createSpace({ name: 'Robots', slug: 'robots' }, me);
        const { page } = await h.svc.createPage(space.id, {
            title: 'Raspi robots', body: 'A small robot built from a Raspberry Pi. ' + H.LONG, summary: 'A robot in one line.',
            citations: [{ url: 'https://example.org/', title: 'Example', retrievedAt: '2026-10-01' }],
        }, me);
        await h.svc.publish(page.id, {}, me);

        for (const [path, name] of [['/vibe', 'Vibe a wiki'], ['/glossary', 'Glossary'], ['/updates', 'What shipped']]) {
            const r = await H.req(h, 'GET', path);
            assert.strictEqual(r.status, 200, path + ': ' + r.text.slice(0, 200));
            assert.match(r.text, new RegExp('<nav class="ov-breadcrumbs" aria-label="Breadcrumb"><ol><li><a href="/">Wiki</a></li><li aria-current="page">' + name + '</li></ol></nav>'), path + ' shows its trail');
            assert.match(r.text, /<link rel="alternate" type="text\/markdown"/, path + ' names its Markdown twin');
            const ld = [...r.text.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
            const crumbs = ld.find((n) => n['@type'] === 'BreadcrumbList');
            assert.ok(crumbs, path + ' carries a BreadcrumbList');
            assert.deepStrictEqual(crumbs.itemListElement.map((i) => i.name), ['Wiki', name]);
            assert.deepStrictEqual(crumbs.itemListElement.map((i) => i.item), ['http://wiki.test/', 'http://wiki.test' + path]);
            const problems = problemsOf(r.text, { url: 'https://openvibe.wiki' + path, type: 'page' });
            for (const code of ['no-breadcrumbs', 'no-markdown-link']) assert.ok(!problems.includes(code), path + ' is not named for ' + code);
        }

        const r = await H.req(h, 'GET', '/w/robots/raspi-robots');
        assert.strictEqual(r.status, 200);
        assert.match(r.text, /<a href="https:\/\/openvibe\.community\/c\/cth_RaspiRobotsThread00001" rel="noopener">This discussion on OpenVibe\.Community<\/a>/, 'links to the thread page Community opens');
        if (drawn) {
            const section = r.text.match(/<section class="ovrl" data-ov-related data-ov-ssr[\s\S]*?<\/section>/);
            assert.ok(section, 'the relatives are in the HTML the server sends');
            assert.strictEqual((section[0].match(/<li>/g) || []).length, 3, 'three rows on other sites');
            for (const href of ['https://openvibe.video/watch?v=robot', 'https://openvibe.community/p/robot-thread', 'https://openvibe.deals/p/raspberry-pi']) assert.ok(section[0].includes('href="' + href + '"'), 'links to ' + href);
            assert.ok(!section[0].includes('href="https://openvibe.wiki'), 'never a card for this site');
            assert.ok(!section[0].includes('token='), 'never a link carrying a secret');
            assert.ok(!r.text.includes('class="wk-related"'), 'the empty place the browser used to fill is gone');
            assert.ok(asked.some((u) => u.startsWith('https://openvibe.network/api/frame/query?q=Raspi%20robots')), 'the rows come from the public Search Fabric');
        } else {
            assert.match(r.text, /<section class="wk-related" data-ov-related data-q="Raspi robots" data-site="openvibe\.wiki" data-limit="6"><\/section>/, 'without the shared module the browser fills the place, as before');
            assert.strictEqual(asked.length, 0, 'nothing is searched on the server');
        }
        const problems = problemsOf(r.text, { url: 'https://openvibe.wiki/w/robots/raspi-robots', type: 'article' });
        if (drawn) assert.ok(!problems.includes('no-related-links'), 'the main content links to another OpenVibe site');

        // A thread Wiki knows by an old numeric id: Community's /c/7 is 404, so no link is printed.
        const old = await h.svc.createPage(space.id, { title: 'Old robots', body: 'An older robot. ' + H.LONG }, me);
        await h.svc.publish(old.page.id, {}, me);
        const o = await H.req(h, 'GET', '/w/robots/old-robots');
        assert.strictEqual(o.status, 200, o.text.slice(0, 200));
        assert.match(o.text, /id="discussion"/, 'the discussion itself is shown');
        assert.ok(!o.text.includes('This discussion on OpenVibe.Community'), 'no link to a thread page Community would answer 404 for');
        assert.ok(!o.text.includes('openvibe.community/c/'), 'never /c/<numeric id>');

        // A page not everyone may read: its title never goes to a search, and it has no public discussion to link to.
        const secret = await h.svc.createSpace({ name: 'Secret', slug: 'secret', visibility: 'private' }, me);
        const hidden = await h.svc.createPage(secret.id, { title: 'The hidden robot', body: 'Only the owner reads this. ' + H.LONG }, me);
        await h.svc.publish(hidden.page.id, {}, me);
        const mine = await H.req(h, 'GET', '/w/secret/the-hidden-robot', { token: H.userToken({ subject: me.subject }) });
        assert.strictEqual(mine.status, 200, mine.text.slice(0, 200));
        assert.ok(!mine.text.includes('data-ov-related'), 'a private page asks for nothing');
        assert.ok(!mine.text.includes('This discussion on OpenVibe.Community'), 'a private page links to no discussion');
        assert.strictEqual(asked.filter((u) => u.includes('hidden')).length, 0, 'a private title is never searched');
        const anon = await H.req(h, 'GET', '/w/secret/the-hidden-robot');
        assert.strictEqual(anon.status, 404, 'a visitor without access is told nothing');
        console.log('pages say where they sit: trails, twins, the discussion link and the relatives are in the HTML');
    } finally {
        globalThis.fetch = realFetch;
        await h.stop();
    }
})().catch((e) => { console.error(e); process.exit(1); });
