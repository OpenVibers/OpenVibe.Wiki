'use strict';
/**
 * /glossary (plan-link-graph-1218 piece 7): the per-site glossary page rendered from the
 * network term registry. The registry client caches by TTL, serves its last good entry when
 * a refresh fails, and propagates the failure when it has nothing — the page then answers an
 * honest 503. Entries without a label or an https target never reach the page.
 */
const assert = require('assert');
const H = require('./helpers');
const { createTermsClient, cleanTerm } = require('../server/wiki/terms');
const views = require('../server/render/views');

process.env.NO_PROXY = '127.0.0.1,localhost';
process.env.no_proxy = '127.0.0.1,localhost';

const TERMS = {
    version: '2026-12-19.1',
    terms: [
        { id: 't1', label: 'OpenVibe.Live', url: 'https://openvibe.live/', summary: 'Watch streams live.', site: 'live', kind: 'site', aliases: ['Live'] },
        { id: 't2', label: 'WebRTC', url: 'https://wiki.test/w/openvibe/webrtc/', summary: 'Real-time media in the browser.', site: 'wiki', kind: 'concept', aliases: [] },
        { id: 't3', label: 'javascript:alert(1)', url: 'javascript:alert(1)', kind: 'concept' },
        { id: 't4', label: '', url: 'https://openvibe.live/no-label', kind: 'site' },
        'not-an-object',
    ],
};
const jsonRes = (body, ok = true, status = 200) => ({ ok, status, json: async () => body });

(async () => {
    // cleanTerm: only labelled https targets survive.
    assert.equal(cleanTerm(null), null);
    assert.equal(cleanTerm({ label: 'X', url: 'javascript:alert(1)' }), null);
    assert.equal(cleanTerm({ label: 'X', url: 'http://openvibe.live/' }), null, 'http targets are not linked');
    assert.equal(cleanTerm({ label: ' ', url: 'https://openvibe.live/' }), null);
    assert.deepStrictEqual(cleanTerm(TERMS.terms[0]).aliases, ['Live']);

    // Client: TTL cache, stale-on-error, propagate-with-nothing.
    let now = 1000000;
    let calls = 0;
    let fail = false;
    const client = createTermsClient({
        networkUrl: 'https://network.test', ttlMs: 60000, now: () => now,
        fetchImpl: async () => { calls++; if (fail) throw new Error('registry down'); return jsonRes(TERMS); },
    });
    const first = await client.list();
    assert.equal(first.version, '2026-12-19.1');
    assert.deepStrictEqual(first.terms.map((t) => t.id), ['t1', 't2'], 'bad entries filtered');
    await client.list();
    assert.equal(calls, 1, 'fresh cache serves without fetching');
    now += 61000;
    await client.list();
    assert.equal(calls, 2, 'expired cache refetches');
    fail = true;
    now += 61000;
    assert.equal((await client.list()).terms.length, 2, 'failed refresh serves the last good entry');
    const empty = createTermsClient({ networkUrl: 'https://network.test', fetchImpl: async () => { throw new Error('down'); } });
    await assert.rejects(empty.list(), /down/);
    const badStatus = createTermsClient({ networkUrl: 'https://network.test', fetchImpl: async () => jsonRes({}, false, 503) });
    await assert.rejects(badStatus.list(), /503/);

    // Renderer: kind order, label order, escaping, honest empty state.
    const page = String(views.glossaryPage({ version: 'v9', terms: [
        { label: 'WebRTC', url: 'https://openvibe.wiki/s/openvibe/webrtc', summary: 'Real-time media.', site: 'wiki', kind: 'concept', aliases: [] },
        { label: 'OpenVibe.Live', url: 'https://openvibe.live/', summary: 'Watch streams live.', site: 'live', kind: 'site', aliases: ['Live'] },
        { label: '<script>alert(1)</script>', url: 'https://openvibe.live/x', summary: '', site: '', kind: 'site', aliases: [] },
    ] }));
    assert.ok(page.indexOf('>Sites<') > -1 && page.indexOf('>Sites<') < page.indexOf('>Concepts<'), 'plan kind order: sites before concepts');
    assert.ok(page.indexOf('&lt;script&gt;') > -1 && !page.includes('<script>alert(1)</script>'), 'labels are escaped');
    assert.match(page, /Also called: Live/);
    assert.match(page, /version v9/);
    assert.match(String(views.glossaryPage({ terms: [] })), /Nothing is in the network glossary yet/);

    // Backlinks: term found by canonical URL (trailing slash insensitive), detail backlinks
    // filtered to https, cached; any failure answers null so articles never break over the strip.
    {
        let listCalls = 0, detailCalls = 0, detailFails = false;
        const api = createTermsClient({
            networkUrl: 'https://network.test', ttlMs: 60000,
            fetchImpl: async (url) => {
                if (String(url).endsWith('/api/v1/terms')) { listCalls++; return jsonRes(TERMS); }
                if (String(url).includes('/api/v1/terms/t2')) {
                    detailCalls++;
                    if (detailFails) throw new Error('detail down');
                    return jsonRes({ term: TERMS.terms[1], backlinks: [
                        { url: 'https://openvibe.live/@alex', title: 'Alex <b>streams</b>', site: 'live' },
                        { url: 'http://bad.example/page', title: 'Bad scheme', site: 'bad' },
                        { nope: true },
                    ] });
                }
                return jsonRes({}, false, 404);
            },
        });
        const found = await api.backlinksForUrl('https://wiki.test/w/openvibe/webrtc');
        assert.equal(found.term.label, 'WebRTC');
        assert.deepStrictEqual(found.backlinks, [{ url: 'https://openvibe.live/@alex', title: 'Alex <b>streams</b>', site: 'live' }]);
        await api.backlinksForUrl('https://wiki.test/w/openvibe/webrtc');
        assert.equal(listCalls, 1, 'list served from cache');
        assert.equal(detailCalls, 1, 'detail served from cache');
        assert.equal(await api.backlinksForUrl('https://wiki.test/w/openvibe/nope'), null, 'no term for this URL: no strip');
        detailFails = true;
        const failing = createTermsClient({
            networkUrl: 'https://network.test',
            fetchImpl: async (url) => String(url).endsWith('/api/v1/terms') ? jsonRes(TERMS) : Promise.reject(new Error('down')),
        });
        assert.equal(await failing.backlinksForUrl('https://wiki.test/w/openvibe/webrtc'), null, 'registry failure never throws into the article');

        const strip = String(views.mentionsStrip({ term: { label: 'WebRTC' }, backlinks: found.backlinks }));
        assert.match(strip, /Mentioned across OpenVibe/);
        assert.match(strip, /Alex &lt;b&gt;streams&lt;\/b&gt;/, 'backlink titles are escaped');
        assert.match(strip, /href="https:\/\/openvibe\.live\/@alex"/);
        assert.equal(String(views.mentionsStrip({ term: { label: 'WebRTC' }, backlinks: [] })), '');
    }

    // HTTP: registry stubbed at the global fetch the client resolves per call; localhost passes through.
    const realFetch = globalThis.fetch;
    let registryCalls = 0;
    globalThis.fetch = async (url, init) => {
        if (String(url).includes('/api/v1/terms/t2')) return jsonRes({ term: TERMS.terms[1], backlinks: [{ url: 'https://openvibe.live/@alex', title: 'Alex streams', site: 'live' }] });
        if (String(url).includes('/api/v1/terms')) { registryCalls++; return jsonRes(TERMS); }
        return realFetch(url, init);
    };
    let h;
    try {
        h = await H.boot({ env: { BASE_URL: 'https://wiki.test' } });
        const r = await H.req(h, 'GET', '/glossary');
        assert.equal(r.status, 200);
        assert.match(r.text, /OpenVibe\.Live/);
        assert.match(r.text, /WebRTC/);
        assert.doesNotMatch(r.text, /javascript:alert/);
        assert.match(r.headers.get('cache-control') || '', /public/);
        const ld = [...r.text.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
        const itemList = ld.find((x) => x['@type'] === 'ItemList');
        assert.ok(itemList, 'glossary carries ItemList JSON-LD');
        assert.deepStrictEqual(itemList.itemListElement.map((e) => e.name), ['OpenVibe.Live', 'WebRTC']);
        await H.req(h, 'GET', '/glossary');
        assert.equal(registryCalls, 1, 'second anonymous view is served from the registry cache');
        const map = await H.req(h, 'GET', '/sitemaps/spaces.xml');
        assert.equal(map.status, 200);
        assert.match(map.text, /\/glossary/);
        // The mentions strip: only on the article that is the term's page, never breaking the article.
        const me = { kind: 'user', subject: H.subject() };
        const space = await h.svc.createSpace({ name: 'OpenVibe', slug: 'openvibe' }, me);
        const publish = async (title) => {
            const { page } = await h.svc.createPage(space.id, { title, body: `About ${title}. ${H.LONG}`, summary: `${title} in one line.`, citations: [{ url: 'https://example.org/', title: 'Example', retrievedAt: '2026-10-01' }] }, me);
            await h.svc.publish(page.id, {}, me);
        };
        await publish('WebRTC');
        await publish('Other Topic');
        const art = await H.req(h, 'GET', '/w/openvibe/webrtc');
        assert.equal(art.status, 200);
        assert.match(art.text, /Mentioned across OpenVibe/);
        assert.match(art.text, /Alex streams/);
        assert.match(art.text, /Pages that link/);
        const other = await H.req(h, 'GET', '/w/openvibe/other-topic');
        assert.equal(other.status, 200);
        assert.doesNotMatch(other.text, /Mentioned across OpenVibe/, 'no term for this page: no strip');
    } finally {
        globalThis.fetch = realFetch;
        if (h) await h.stop();
    }

    // Registry unreachable with nothing cached: an honest 503, never invented terms.
    globalThis.fetch = async (url, init) => {
        if (String(url).includes('/api/v1/terms')) throw new Error('registry down');
        return realFetch(url, init);
    };
    let h2;
    try {
        h2 = await H.boot({ env: { BASE_URL: 'https://wiki.test' } });
        const r = await H.req(h2, 'GET', '/glossary');
        assert.equal(r.status, 503);
        const me2 = { kind: 'user', subject: H.subject() };
        const space2 = await h2.svc.createSpace({ name: 'OpenVibe', slug: 'openvibe' }, me2);
        const { page: downPage } = await h2.svc.createPage(space2.id, { title: 'WebRTC', body: `About WebRTC. ${H.LONG}`, summary: 'WebRTC in one line.', citations: [{ url: 'https://example.org/', title: 'Example', retrievedAt: '2026-10-01' }] }, me2);
        await h2.svc.publish(downPage.id, {}, me2);
        const art2 = await H.req(h2, 'GET', '/w/openvibe/webrtc');
        assert.equal(art2.status, 200, 'registry down must not break the article');
        assert.doesNotMatch(art2.text, /Mentioned across OpenVibe/);
        assert.match(r.text, /Glossary unavailable/);
    } finally {
        globalThis.fetch = realFetch;
        if (h2) await h2.stop();
    }

    console.log('glossary terms: client cache/stale/errors, renderer grouping+escaping, HTTP page, JSON-LD, sitemap pass');
    process.exit(0);
})().catch((err) => { console.error(err); process.exit(1); });
