'use strict';
/**
 * The Wiki is wired to the shared route walker (openvibe-sdk/testing crawlRoutes) the way the security
 * suites need it: through test/security-walk.js the walk asks every address the Share API and the agent
 * layer answer behind their gates, each reaches the router behind its gate (not the app's own "not
 * found"), and a fixture the site forgot is a failure, not a route quietly left out.
 *
 *   node test/security-walk.test.js
 */
const assert = require('assert');
const H = require('./helpers');
const { crawlRoutes } = require('openvibe-sdk/testing');
const { walkable, OPAQUE } = require('./security-walk');

(async () => {
    const h = await H.boot();
    try {
        const owner = { kind: 'user', subject: H.subject(), staff: false };
        const space = await h.svc.createSpace({ name: 'Notes', slug: 'notes' }, owner);
        const page = (await h.svc.createPage(space.id, { title: 'Open page', body: H.LONG, citations: [{ url: 'https://example.org/a', retrievedAt: '2026-09-20T00:00:00Z' }] }, owner)).page;
        await h.svc.publish(page.id, {}, owner);
        const token = H.userToken({ subject: owner.subject, username: 'owner' });
        const params = (name) => (name === 'space' ? 'notes' : name === 'slug' ? 'open-page' : name === 'format' ? 'atom' : name === 'n' ? 1 : page.id);
        const r = await crawlRoutes(walkable(h.app), {
            identities: { owner: { token, cookie: H.cookieFor(token) } },
            fixtures: { params },
            // A broken body: the walk reaches every write route and changes nothing.
            writes: { origin: 'http://wiki.test', headers: { 'content-type': 'application/json' }, body: '{"broken": ' },
        });
        r.assert();
        for (const [method, templates] of Object.entries(OPAQUE)) {
            for (const t of templates) {
                const cells = r.cells.filter((c) => c.method === method.toUpperCase() && c.route === t);
                assert.ok(cells.length, `the walk asks ${method.toUpperCase()} ${t}`);
                for (const c of cells) {
                    assert.strictEqual(c.outcome, 'answered', `${c.method} ${c.path}: ${c.outcome}`);
                    assert.ok(c.status && c.status !== 404, `${c.method} ${c.path} reaches the router behind its gate (${c.status})`);
                }
            }
        }
        console.log(`  ✓ the walk asks the ${Object.values(OPAQUE).flat().length} addresses behind the share and agent gates, and each reaches its router`);

        const forgot = await crawlRoutes(walkable(h.app), { identities: { anonymous: null }, fixtures: { params: (name) => (name === 'slug' ? undefined : params(name)) }, writes: false });
        assert.strictEqual(forgot.ok, false, 'a route with no fixture fails the walk');
        assert.ok(forgot.missed.some((c) => c.route === '/w/:space/:slug.md'), 'and the walk names it');
        assert.throws(() => forgot.assert(), /no fixture for :slug/);
        console.log('  ✓ a fixture the site forgot fails the walk');
    } finally {
        await h.stop();
    }
    console.log('\nsecurity-walk: all checks passed');
    process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
