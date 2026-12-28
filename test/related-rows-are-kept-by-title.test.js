'use strict';
/**
 * An article's relatives (server/integrations/related.js) are kept by title: a popular page asks the public Search
 * Fabric once, a slow Search Fabric never holds an article answer longer than the short wait, and the tests' Wikis
 * never reach openvibe.network. A pinned Shared without openvibe-shared/related leaves the Wiki booting and drawing
 * nothing on the server.
 *   node test/related-rows-are-kept-by-title.test.js
 */
const assert = require('assert');
const { setImmediate: tick } = require('timers/promises');
const H = require('./helpers');
const { createRelated, loadShared } = require('../server/integrations/related');

/** A stand-in for openvibe-shared/related: each search waits for the test to answer it. */
function fakeLib() {
    const searches = [];
    return {
        searches,
        search(q, opts) {
            let answer;
            const p = new Promise((resolve) => { answer = resolve; });
            searches.push({ q, opts, answer });
            return p;
        },
        render: ({ items, q, site, css }) => `<section data-ov-ssr data-q="${q}" data-site="${site}" data-css="${css}">${items.map((i) => i.url).join(' ')}</section>`,
    };
}
const card = (url) => ({ url, title: url });

(async () => {
    // Kept by title: the second answer for a title asks nobody; requests for one title share one search.
    {
        let t = 0;
        const lib = fakeLib();
        const stub = async () => ({ ok: true, json: async () => ({ results: [] }) });
        const r = createRelated({ lib, fetchImpl: stub, now: () => t, waitMs: 1000 });
        assert.strictEqual(r.available, true);
        const a = r.rows('Raspi robots');
        const b = r.rows('  Raspi   robots ');
        await tick();
        assert.strictEqual(lib.searches.length, 1, 'two requests for one title share one search');
        assert.strictEqual(lib.searches[0].q, 'Raspi robots');
        assert.strictEqual(lib.searches[0].opts.site, 'openvibe.wiki', 'never a card for this site');
        assert.strictEqual(lib.searches[0].opts.fetch, stub, 'the search goes through the fetch it was given, not the process fetch');
        lib.searches[0].answer([card('https://openvibe.video/watch?v=robot')]);
        assert.deepStrictEqual(await a, [card('https://openvibe.video/watch?v=robot')]);
        assert.deepStrictEqual(await b, [card('https://openvibe.video/watch?v=robot')]);
        t += 60_000;
        assert.deepStrictEqual(await r.rows('Raspi robots'), [card('https://openvibe.video/watch?v=robot')]);
        assert.strictEqual(lib.searches.length, 1, 'a fresh title is answered from what was kept');
        assert.strictEqual(r.render(await r.rows('Raspi robots'), { title: 'Raspi robots', css: '/x.css' }),
            '<section data-ov-ssr data-q="Raspi robots" data-site="openvibe.wiki" data-css="/x.css">https://openvibe.video/watch?v=robot</section>');
        assert.strictEqual(r.render([], { title: 'Raspi robots' }), '', 'nothing to show: the view keeps the browser place');

        // Stale: answered at once with what was kept, refreshed behind the answer, once.
        t += 10 * 60_000;
        assert.deepStrictEqual(await r.rows('Raspi robots'), [card('https://openvibe.video/watch?v=robot')], 'a stale title answers at once');
        assert.deepStrictEqual(await r.rows('Raspi robots'), [card('https://openvibe.video/watch?v=robot')]);
        assert.strictEqual(lib.searches.length, 2, 'one refresh for a stale title');
        lib.searches[1].answer([card('https://openvibe.deals/p/raspberry-pi')]);
        await tick();
        assert.deepStrictEqual(await r.rows('Raspi robots'), [card('https://openvibe.deals/p/raspberry-pi')], 'the refresh replaces the rows');
        assert.strictEqual(lib.searches.length, 2);
    }

    // A slow Search Fabric: the answer waits at most waitMs and gets the browser's place; the search goes on and fills
    // the title for the next answer.
    {
        const lib = fakeLib();
        const r = createRelated({ lib, waitMs: 0 });
        assert.strictEqual(await r.rows('Slow robots'), null, 'a slow search never holds the article');
        assert.strictEqual(lib.searches.length, 1);
        assert.strictEqual(await r.rows('Slow robots'), null, 'still waiting: still the browser place, and no second search');
        assert.strictEqual(lib.searches.length, 1);
        lib.searches[0].answer([card('https://openvibe.live/c/robots')]);
        await tick();
        assert.deepStrictEqual(await r.rows('Slow robots'), [card('https://openvibe.live/c/robots')]);
        assert.strictEqual(lib.searches.length, 1);
    }

    // A failed search is no rows (the page keeps the browser place), never a thrown error, and is kept only a minute:
    // the Search Fabric that failed once is asked again soon and its rows are drawn.
    {
        let t = 0;
        let calls = 0;
        const lib = { search: async () => { calls += 1; if (calls === 1) throw new Error('down'); return [card('https://openvibe.video/watch?v=robot')]; }, render: () => 'x' };
        const r = createRelated({ lib, now: () => t, waitMs: 1000 });
        assert.deepStrictEqual(await r.rows('Broken robots'), []);
        t += 30_000;
        assert.deepStrictEqual(await r.rows('Broken robots'), []);
        assert.strictEqual(calls, 1, 'not asked again at once');
        t += 30_000;
        await r.rows('Broken robots');
        await tick();
        assert.strictEqual(calls, 2, 'asked again after a minute');
        assert.deepStrictEqual(await r.rows('Broken robots'), [card('https://openvibe.video/watch?v=robot')], 'the second answer is drawn');
        assert.strictEqual(await r.rows(''), null, 'no title, no search');
    }

    // At most `max` titles are kept: the oldest goes first.
    {
        const lib = { calls: 0, search: async () => { lib.calls += 1; return []; }, render: () => '' };
        const r = createRelated({ lib, max: 2, waitMs: 1000 });
        await r.rows('a'); await r.rows('b'); await r.rows('c');
        assert.strictEqual(r.size(), 2);
        await r.rows('a');
        assert.strictEqual(lib.calls, 4, 'the evicted title is asked again');
    }

    // Without openvibe-shared/related nothing is searched or drawn.
    {
        const r = createRelated({ lib: null });
        assert.strictEqual(r.available, false);
        assert.strictEqual(await r.rows('Raspi robots'), null);
        assert.strictEqual(r.render([card('https://openvibe.video/')], { title: 'x' }), '');
    }

    // A test Wiki renders a public published article without reaching openvibe.network: the helpers answer the Search
    // Fabric with their own stub unless a test passes one.
    {
        assert.deepStrictEqual(await (await H.noRelated('https://openvibe.network/api/frame/query?q=x')).json(), { results: [] });
        const reached = [];
        const realFetch = globalThis.fetch;
        globalThis.fetch = async (url, init) => {
            const u = new URL(String(url));
            if (u.hostname !== '127.0.0.1') { reached.push(String(url)); throw new Error(`a test reached ${u.host}`); }
            return realFetch(url, init);
        };
        const h = await H.boot();
        try {
            assert.strictEqual(h.platform.related.available, !!loadShared(), 'the Wiki boots on the pinned Shared');
            const me = { kind: 'user', subject: H.subject() };
            const space = await h.svc.createSpace({ name: 'Robots', slug: 'robots' }, me);
            const { page } = await h.svc.createPage(space.id, { title: 'Raspi robots', body: 'A small robot. ' + H.LONG }, me);
            await h.svc.publish(page.id, {}, me);
            const r = await H.req(h, 'GET', '/w/robots/raspi-robots');
            assert.strictEqual(r.status, 200, r.text.slice(0, 200));
            assert.deepStrictEqual(reached.filter((u) => u.includes('openvibe.network')), [], 'the article never asks the real Search Fabric');
        } finally {
            globalThis.fetch = realFetch;
            await h.stop();
        }
    }
    console.log('related rows: kept by title, never waited on long, never fetched from the network in a test');
})().catch((e) => { console.error(e); process.exit(1); });
