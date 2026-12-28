'use strict';
/**
 * Public pages below the home say where they sit and what they belong to (the owner, 12-27: pages say what they belong
 * to; related things link across sites; easy to read for a program): /vibe, /glossary and /updates carry their trail on
 * the page and as BreadcrumbList and have a Markdown twin; an article links to its discussion on OpenVibe.Community and
 * to what else OpenVibe has on its subject, in the HTML the server sends. Nothing private is searched.
 *   node test/pages-say-where-they-sit.test.js
 */
const assert = require('assert');
const H = require('./helpers');
const audit = require('openvibe-shared/crawler-readability');

// What the public Search Fabric answers for the page's title: rows on other sites, one here, one private.
const ROWS = [
    { url: 'https://openvibe.video/watch?v=robot', title: 'A robot on a stream', type: 'vod', snippet: 'The build, live.' },
    { url: 'https://openvibe.community/p/robot-thread', title: 'A thread about the robot', type: 'thread' },
    { url: 'https://openvibe.deals/p/raspberry-pi', title: 'Raspberry Pi', type: 'product' },
    { url: 'https://openvibe.wiki/w/robots/raspi-robots', title: 'This page again', type: 'page' },
    { url: 'https://openvibe.pics/p/1?token=abc', title: 'A private picture', type: 'pic' },
];

(async () => {
    let threadIds = 0;
    const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    const fetchStub = async (url) => {
        const u = new URL(url);
        if (u.host === 'community.internal') {
            if (u.pathname === '/api/v1/comments/threads/resolve') { threadIds += 1; return json(201, { thread: { id: threadIds, visibility: 'public', comment_count: 0 }, created: true }); }
            const th = u.pathname.match(/^\/api\/v1\/comments\/threads\/(\d+)$/);
            if (th) return json(200, { thread: { id: Number(th[1]), visibility: 'public', comment_count: 0 }, comments: [], next_cursor: null });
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
    const h = await H.boot({ fetch: fetchStub, tokens, env: { OV_COMMUNITY_INTERNAL_URL: 'http://community.internal' } });
    const asked = [];
    h.platform.relatedFetch = async (url) => { asked.push(url); return { ok: true, json: async () => ({ results: ROWS }) }; };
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
            const problems = audit.page(r.text, { url: 'https://openvibe.wiki' + path, type: 'page' }).problems.map((p) => p.code);
            for (const code of ['no-breadcrumbs', 'no-markdown-link']) assert.ok(!problems.includes(code), path + ' is not named for ' + code);
        }

        const r = await H.req(h, 'GET', '/w/robots/raspi-robots');
        assert.strictEqual(r.status, 200);
        const section = r.text.match(/<section class="ovrl" data-ov-related data-ov-ssr[\s\S]*?<\/section>/);
        assert.ok(section, 'the relatives are in the HTML the server sends');
        assert.strictEqual((section[0].match(/<li>/g) || []).length, 3, 'three rows on other sites');
        for (const href of ['https://openvibe.video/watch?v=robot', 'https://openvibe.community/p/robot-thread', 'https://openvibe.deals/p/raspberry-pi']) assert.ok(section[0].includes('href="' + href + '"'), 'links to ' + href);
        assert.ok(!section[0].includes('href="https://openvibe.wiki'), 'never a card for this site');
        assert.ok(!section[0].includes('token='), 'never a link carrying a secret');
        assert.ok(!r.text.includes('class="wk-related"'), 'the empty place the browser used to fill is gone');
        assert.match(r.text, /<a href="https:\/\/openvibe\.community\/c\/1" rel="noopener">This discussion on OpenVibe\.Community<\/a>/);
        assert.ok(asked.some((u) => u.startsWith('https://openvibe.network/api/frame/query?q=Raspi%20robots')), 'the rows come from the public Search Fabric');
        const problems = audit.page(r.text, { url: 'https://openvibe.wiki/w/robots/raspi-robots', type: 'article' }).problems.map((p) => p.code);
        assert.ok(!problems.includes('no-related-links'), 'the main content links to another OpenVibe site');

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
