'use strict';
/**
 * A page's history names who saved each revision (12-10, plan 10.2 / UI note #238: it showed raw usr_ ids).
 *   - server/identity/names.js asks the Network's resolve-batch for the people it does not know yet (a client-credentials
 *     token for identity.subject.resolve), keeps them six hours, waits at most its limit for a slow Network, retries
 *     once on 401, and leaves out anything that is not a person's subject;
 *   - the history's By column: a person's public name (their @handle as the title), "Imported" for an imported
 *     revision, "AI editor" for a service, "someone" for a person whose name is not known, and never a raw id.
 *
 *   node test/history-names.test.js
 */
const assert = require('assert');
const { createNames } = require('../server/identity/names');
const views = require('../server/render/views');
const fs = require('fs');
const path = require('path');
// the app hands the pages their name client (no other test boots server/app.js)
const appSrc = fs.readFileSync(path.join(__dirname, '..', 'server', 'app.js'), 'utf8');
assert.match(appSrc, /const names = createNames\(\{ config, log \}\);\s*const pages = createPages\(\{[^}]*\bnames \}\);/, 'app.js wires the names into the pages');

const A = 'usr_01JAB2C3D4E5F6G7H8J9K0MNA1';
const B = 'usr_01JAB2C3D4E5F6G7H8J9K0MNB2';
const C = 'usr_01JAB2C3D4E5F6G7H8J9K0MNC3';

function fakeNetwork({ people = {}, hang = false, firstUnauthorized = false } = {}) {
    const calls = { token: 0, resolve: [] };
    let refused = firstUnauthorized;
    const fetchImpl = async (url, init = {}) => {
        if (String(url).endsWith('/oauth/token')) {
            calls.token++;
            return new Response(JSON.stringify({ access_token: `tok${calls.token}`, token_type: 'Bearer', expires_in: 600 }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        if (String(url).endsWith('/internal/identity/resolve-batch')) {
            const body = JSON.parse(init.body);
            calls.resolve.push(body.subject_ids);
            if (hang) await new Promise((ok) => setTimeout(ok, 400));
            if (refused) { refused = false; return new Response(JSON.stringify({ error: 'expired' }), { status: 401 }); }
            const results = {};
            for (const id of body.subject_ids) results[id] = people[id] || null;
            return new Response(JSON.stringify({ results }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        return new Response('', { status: 404 });
    };
    return { fetchImpl, calls };
}
const config = { networkInternalUrl: 'http://network.test', oauth: { clientId: 'wiki', clientSecret: 'secret-for-test' } };
const quiet = { warn() {} };

(async () => {
    // names, cached
    {
        let t = 1e12;
        const net = fakeNetwork({ people: { [A]: { username: 'ann', display_name: 'Ann Lee' }, [B]: { username: 'bob', display_name: '' } } });
        const names = createNames({ config, fetchImpl: net.fetchImpl, now: () => t, log: quiet });
        const m = await names.lookup([A, B, C, A, 'svc:wiki', 'nobody', null]);
        assert.deepStrictEqual(m.get(A), { username: 'ann', displayName: 'Ann Lee' });
        assert.deepStrictEqual(m.get(B), { username: 'bob', displayName: 'bob' }, 'no display name: the handle');
        assert.ok(!m.has(C), 'a subject the Network does not know is left out');
        assert.deepStrictEqual(net.calls.resolve, [[A, B, C]], 'one call, people only, each once');
        await names.lookup([A, B]);
        assert.strictEqual(net.calls.resolve.length, 1, 'known names are not asked again');
        t += 7 * 3600e3;
        await names.lookup([A]);
        assert.deepStrictEqual(net.calls.resolve[1], [A], 'after six hours a name is asked again');
    }
    // a slow Network costs the names, not the page; the answer is kept for the next page
    {
        const net = fakeNetwork({ people: { [A]: { username: 'ann', display_name: 'Ann' } }, hang: true });
        const names = createNames({ config, fetchImpl: net.fetchImpl, log: quiet, waitMs: 50 });
        const t0 = Date.now();
        const m = await names.lookup([A]);
        assert.ok(Date.now() - t0 < 300, 'did not wait for the Network');
        assert.strictEqual(m.size, 0);
        await new Promise((ok) => setTimeout(ok, 450));
        assert.strictEqual((await names.lookup([A])).get(A).displayName, 'Ann', 'the late answer is used next time');
    }
    // a token the Network no longer takes: one new token, one retry
    {
        const net = fakeNetwork({ people: { [A]: { username: 'ann', display_name: 'Ann' } }, firstUnauthorized: true });
        const names = createNames({ config, fetchImpl: net.fetchImpl, log: quiet });
        assert.strictEqual((await names.lookup([A])).get(A).displayName, 'Ann');
        assert.strictEqual(net.calls.token, 2, 'a new token after the 401');
    }
    // without credentials (tests, a drill): no calls, no names
    {
        const net = fakeNetwork();
        const names = createNames({ config: { networkInternalUrl: 'http://network.test', oauth: { clientId: 'wiki', clientSecret: '' } }, fetchImpl: net.fetchImpl, log: quiet });
        assert.strictEqual((await names.lookup([A])).size, 0);
        assert.strictEqual(net.calls.resolve.length + net.calls.token, 0);
    }
    // the history's By column
    {
        const space = { id: 1, slug: 'docs', name: 'Docs' };
        const page = { id: 2, slug: 'start', title: 'Start', state: 'published' };
        const rev = (n, author, meta = {}) => ({ number: n, author, kind: 'edit', meta, message: '', citationCount: 0, createdAt: '2026-12-10T08:00:00Z', published: n === 1 });
        const list = [rev(5, A), rev(4, C), rev(3, 'svc:wiki', { authorship: { mode: 'ai' } }), rev(2, null, { authorship: { mode: 'imported' } }), rev(1, B)];
        const who = new Map([[A, { username: 'ann', displayName: 'Ann Lee' }], [B, { username: 'bob', displayName: 'bob' }]]);
        const out = String(views.historyPage({ space, page, list, who, canEdit: false }));
        const by = [...out.matchAll(/data-label="By">([\s\S]*?)<\/td>/g)].map((m) => m[1].replace(/<[^>]+>/g, '').trim());
        assert.deepStrictEqual(by, ['Ann Lee', 'someone', 'OpenVibe.Wiki', 'Imported', 'bob'], 'AI text is credited to the site');
        assert.ok(out.includes('title="@ann"'), 'the handle as the title');
        assert.ok(!/usr_[A-Za-z0-9]{10}/.test(out), 'never a raw id');
        // no names at all (the Network was slow): still no ids
        const bare = String(views.historyPage({ space, page, list, canEdit: false }));
        assert.ok(!/usr_[A-Za-z0-9]{10}/.test(bare), 'never a raw id without names either');
    }
    console.log('history-names: editors by public name, cached, never a raw id: passed');
})().catch((e) => { console.error(e); process.exit(1); });
