'use strict';
/**
 * Wiki's secrets never leave in a response or an event (roadmap WS-R task 5, the internal-secret
 * class). The Wiki boots with a sentinel as its Network OAuth client secret and as the service token
 * it presents to Community, Sources, Media, VIP and Events; every outbound call it makes carries the
 * token (the stub records them). Then the shared route walker (openvibe-sdk/testing crawlRoutes) asks
 * every route of the booted app (plus the ones it cannot see - the Share API, the agent documents and
 * the Markdown twins - and a few addresses nothing lives at, test/security-walk.js) as anonymous, a
 * user, the owner of a space and Network staff, with real and nonsense ids, once bare and once with a
 * query (the sign-in callback gets a forged code: it posts the client secret to Network, and the error
 * it answers with must not echo it), and every write route with a broken body and with one that makes
 * the Wiki call another service. No body or header may carry either sentinel, nor may any event in the
 * outbox.
 *
 *   node test/security-secrets.test.js
 */
const assert = require('assert');
const H = require('./helpers');
const { crawlRoutes } = require('openvibe-sdk/testing');
const { walkable } = require('./security-walk');

const SECRETS = {
    OV_OAUTH_CLIENT_SECRET: 'sentinel-not-a-secret-wiki-oauth-client',
    serviceToken: 'sentinel-not-a-secret-wiki-service-token',
};

(async () => {
    const outbound = [];
    // Every other service answers, badly: the error paths are what is being read.
    const fetchStub = async (url, opts = {}) => {
        outbound.push({ url: String(url), headers: opts.headers || {}, body: String(opts.body || '') });
        return new Response(JSON.stringify({ error: 'upstream says no', detail: 'nope' }), { status: 500, headers: { 'content-type': 'application/json' } });
    };
    const tokens = { getToken: async () => SECRETS.serviceToken, authHeaders: async () => ({ Authorization: `Bearer ${SECRETS.serviceToken}` }), invalidate() {} };
    const h = await H.boot({
        env: { OV_OAUTH_CLIENT_SECRET: SECRETS.OV_OAUTH_CLIENT_SECRET, OV_OAUTH_CLIENT_ID: 'wiki', OV_NETWORK_INTERNAL_URL: 'http://network.test', OV_COMMUNITY_INTERNAL_URL: 'http://community.test', OV_SOURCES_INTERNAL_URL: 'http://sources.test', OV_MEDIA_INTERNAL_URL: 'http://media.test', OV_VIP_INTERNAL_URL: 'http://vip.test' },
        fetch: fetchStub, tokens,
    });
    let failures = 0;
    const check = async (name, fn) => { try { await fn(); console.log(`  ✓ ${name}`); } catch (e) { failures++; console.log(`  ✗ ${name}\n    ${String(e.stack || e.message).split('\n').slice(0, 10).join('\n    ')}`); } };
    try {
        const owner = { kind: 'user', subject: H.subject(), staff: false };
        const space = await h.svc.createSpace({ name: 'Notes', slug: 'notes' }, owner);
        const cite = [{ url: 'https://example.org/a', retrievedAt: '2026-09-20T00:00:00Z' }];
        const page = (await h.svc.createPage(space.id, { title: 'Open page', body: H.LONG, citations: cite }, owner)).page;
        await h.svc.publish(page.id, {}, owner);
        // The writes get a wiki of their own: a write the walk makes (a delete, a move) leaves the page the
        // reads are asked about as it was.
        const scratch = await h.svc.createSpace({ name: 'Scratch', slug: 'scratch' }, owner);
        const scratchPage = (await h.svc.createPage(scratch.id, { title: 'Scratch page', body: H.LONG, citations: cite }, owner)).page;
        await h.svc.publish(scratchPage.id, {}, owner);
        const as = (subject, username, role = 'user') => { const token = H.userToken({ subject, username, role }); return { token, cookie: H.cookieFor(token) }; };
        const identities = {
            anonymous: null,
            user: as(H.subject(), 'someone'),
            owner: as(owner.subject, 'owner'),
            staff: as(H.subject(), 'staffer', 'admin'),
        };
        const nonsense = ['-1', 'pg_00000000000000000000000000', "'\"<x>", 'x'.repeat(300)];
        const params = (name, route) => {
            if (!['GET', 'HEAD', 'OPTIONS'].includes(route.method)) return name === 'space' ? 'scratch' : name === 'slug' ? 'scratch-page' : scratchPage.id;
            if (name === 'format') return ['atom', 'json', ...nonsense];
            return name === 'space' ? ['notes', ...nonsense] : name === 'slug' ? ['open-page', ...nonsense] : [page.id, 1, ...nonsense];
        };
        // A broken body as the two who own nothing, a well-formed one (it makes the Wiki call Media, Sources and
        // Community) as the owner and staff, who get past the checks.
        const WELL_FORMED = JSON.stringify({ title: 'x', body: H.LONG, media_id: 'med_x', citations: cite, decision: 'approve', visibility: 'public' });
        const body = (route, who) => (who === 'owner' || who === 'staff' ? WELL_FORMED : '{"broken": ');
        const walk = (query, writes) => crawlRoutes(walkable(h.app), {
            identities, secrets: SECRETS, fixtures: { params, query },
            writes: writes && { origin: 'http://wiki.test', headers: { 'content-type': 'application/json' }, body },
        });
        const proved = (r) => {
            r.assert();   // every cell was really asked: a route with no fixture fails here
            const unread = r.cells.filter((c) => c.outcome !== 'answered').map((c) => `${c.identity} ${c.method} ${c.path}: ${c.outcome}`);
            assert.deepStrictEqual(unread, [], 'every request got an answer that could be read');
            const leaks = r.cells.filter((c) => c.leaks.length).map((c) => `${c.identity} ${c.method} ${c.path} -> ${c.status}: ${c.leakDetails.map((l) => `${l.name} in ${l.where}`).join(', ')}`);
            assert.deepStrictEqual(leaks, []);
            console.log(`    (${r.cells.length} requests: ${r.routes.length} routes as ${r.identities.length} people)`);
        };

        await check('every route, page, probe and write, as four people: neither secret appears', async () => {
            const r = await walk('', true);
            assert.ok(r.cells.some((c) => c.method === 'POST' && c.identity === 'owner'), 'the writes were asked');
            proved(r);
        });

        await check('every GET route again with a query (a forged sign-in code among it): neither secret appears', async () => {
            proved(await walk('q=x&next=%2F&revision=-1&from=a&to=b&code=forged&state=forged', false));
        });

        await check('the sentinels are live: the Wiki really sent them to the services it called', async () => {
            const sent = JSON.stringify(outbound);
            assert.ok(outbound.length > 0, 'the crawl made the Wiki call out');
            assert.ok(sent.includes(SECRETS.serviceToken) || sent.includes(SECRETS.OV_OAUTH_CLIENT_SECRET), 'a credential went where it belongs');
        });

        await check('the events outbox carries neither', async () => {
            const text = JSON.stringify(await H.outbox(h));
            for (const [k, v] of Object.entries(SECRETS)) assert.ok(!text.includes(v), `outbox carries ${k}`);
        });
    } finally {
        await h.stop();
    }
    if (failures) { console.log(`\n${failures} failure(s)`); process.exit(1); }
    console.log('\nsecurity-secrets: all checks passed');
    process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
