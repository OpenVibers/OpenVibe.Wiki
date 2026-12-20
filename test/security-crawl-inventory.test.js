'use strict';
/**
 * The routes the router-stack walk cannot see, written by hand: the mounted Share API, the agent
 * discovery documents and the Markdown twins. They are mounted behind a middleware, so the walk that lists
 * every route of the app never asks them - and a count that cannot see a case is not coverage. This file
 * asserts the inventory on its own, with a list of its own: every path in it is really served by the app,
 * the walk really does not see it, and the crawler's own path lists do.
 *
 *   node test/security-crawl-inventory.test.js
 */
const assert = require('assert');
const H = require('./helpers');
const { expand, getPaths, writePaths, listRoutes, HIDDEN } = require('./security-crawl');

/** The app's own origin, as a browser sends a write. */
const ORIGIN = 'http://wiki.test';

/** The routes the walk cannot see, written by hand here: this list is the check. */
const GET_ROUTES = [
    '/api/v1/shared-with-me',
    '/api/v1/share/people',
    '/api/v1/page/:id/share',
    '/api/v1/page/:id/share/requests',
    '/api/v1/page/:id/share/transfer',
    '/.well-known/agent.json',
    '/.well-known/mcp.json',
    '/.well-known/mcp',
    '/index.md',
    '/s/:space.md',
    '/w/:space/:slug.md',
];
const WRITE_ROUTES = [
    { method: 'put', path: '/api/v1/page/:id/share' },
    { method: 'post', path: '/api/v1/page/:id/share/requests' },
    { method: 'post', path: '/api/v1/page/:id/share/requests/:request/dismiss' },
    { method: 'post', path: '/api/v1/page/:id/share/transfer' },
    { method: 'post', path: '/api/v1/page/:id/share/transfer/accept' },
    { method: 'post', path: '/api/v1/page/:id/share/transfer/decline' },
    { method: 'post', path: '/api/v1/page/:id/share/transfer/cancel' },
];

(async () => {
    const h = await H.boot();
    const owner = { kind: 'user', subject: H.subject(), staff: false };
    try {
        const space = await h.svc.createSpace({ name: 'Notes', slug: 'notes' }, owner);
        const page = (await h.svc.createPage(space.id, { title: 'Open page', body: H.LONG, citations: [{ url: 'https://example.org/a', retrievedAt: '2026-09-20T00:00:00Z' }] }, owner)).page;
        await h.svc.publish(page.id, {}, owner);
        const values = (name) => (name === 'space' ? ['notes'] : name === 'slug' ? ['open-page'] : name === 'request' ? ['req_1'] : [page.id]);

        // The crawl asks every one of them: the walk cannot see them, so the inventory is what asks.
        const getList = getPaths(h.app, values);
        for (const t of GET_ROUTES) for (const p of expand(t, values)) assert.ok(getList.includes(p), 'the crawl asks ' + p);
        const writeList = writePaths(h.app, values);
        for (const r of WRITE_ROUTES) for (const p of expand(r.path, values)) {
            assert.ok(writeList.some((w) => w.method === r.method && w.path === p), 'the crawl asks ' + r.method + ' ' + p);
        }
        // The crawler carries the same list: the two do not drift.
        assert.deepStrictEqual(HIDDEN && HIDDEN.get, GET_ROUTES, 'the crawler carries the same GET list');
        assert.deepStrictEqual(HIDDEN && HIDDEN.write, WRITE_ROUTES, 'and the same write list');

        // The walk really does not see them: that is why they are written by hand.
        const walked = new Set(listRoutes(h.app).map((r) => r.path));
        for (const t of GET_ROUTES) assert.ok(!walked.has(t), 'the walk does not see ' + t);
        for (const r of WRITE_ROUTES) assert.ok(!walked.has(r.path), 'the walk does not see ' + r.path);

        // Every one of them is really served: the app answers it, and the answer is not its 404.
        for (const t of GET_ROUTES) for (const p of expand(t, values)) {
            const res = await H.req(h, 'GET', p);
            assert.ok(res.status, p + ' got no answer');
            assert.ok(!/Nothing lives at that address/.test(res.text), p + ' is a miss');
            assert.ok(!(res.json && res.json.code === 'route.not_found'), p + ' is a miss');
        }
        for (const r of WRITE_ROUTES) for (const p of expand(r.path, values)) {
            const res = await H.req(h, r.method.toUpperCase(), p, { raw: '{"broken": ', headers: { 'content-type': 'application/json', origin: ORIGIN, 'sec-fetch-site': 'same-origin' } });
            assert.ok(res.status, r.method + ' ' + p + ' got no answer');
            assert.ok(!(res.json && res.json.code === 'route.not_found'), r.method + ' ' + p + ' is a miss');
        }

        console.log('security-crawl-inventory: ' + GET_ROUTES.length + ' GET routes and ' + WRITE_ROUTES.length + ' write routes are served, and the walk cannot see them');
    } finally {
        await h.stop();
    }
})().catch((e) => { console.error(e); process.exit(1); });