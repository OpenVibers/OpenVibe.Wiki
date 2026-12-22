'use strict';
/**
 * Wiki's sharing delivery queue must run: an ordinary individual share save (with a proxy-weakened
 * If-Match ETag) persists the exact people grant, stays durable after the normal editor saves a
 * revision, and the workers deliver the recipient's notification and share.added event instead of
 * leaving them queued forever. A later save does not deliver twice.
 *
 *   node test/sharing-worker.test.js
 */
const assert = require('assert');
const H = require('./helpers');

(async () => {
    const people = new Map();
    const pushes = [];
    const fetchImpl = async (url, opts = {}) => {
        const u = new URL(String(url));
        const json = (status, body) => ({ ok: status < 400, status, headers: {}, json: async () => body, text: async () => JSON.stringify(body) });
        if (u.pathname === '/oauth/token') return json(200, { access_token: 'stub-token', token_type: 'Bearer', expires_in: 300 });
        if (u.pathname === '/internal/identity/resolve-batch') {
            const b = JSON.parse(opts.body || '{}');
            const results = {};
            for (const id of b.subject_ids || []) results[id] = people.get(id) || null;
            return json(200, { results });
        }
        if (u.pathname === '/internal/identity/resolve') {
            const name = (u.searchParams.get('username') || '').toLowerCase();
            for (const p of people.values()) if (p.username.toLowerCase() === name) return json(200, p);
            return json(404, { error: 'no such person' });
        }
        if (u.pathname === '/internal/notifications/push') {
            pushes.push(JSON.parse(opts.body || '{}'));
            return json(202, { queued: true });
        }
        throw new Error(`unexpected outbound fetch ${url}`);
    };
    const h = await H.boot({
        env: { OV_NETWORK_INTERNAL_URL: 'https://network.test', OV_OAUTH_CLIENT_SECRET: 'shh', WIKI_SHARING_INTERVAL_MS: '25' },
        fetch: fetchImpl,
        workers: true,
    });
    try {
        const alice = { subject: H.subject(), username: 'alice' };
        const bob = { subject: H.subject(), username: 'bob' };
        const sam = { subject: H.subject(), username: 'sam' };
        for (const p of [alice, bob, sam]) people.set(p.subject, { subject: { type: 'user', id: p.subject }, username: p.username, display_name: p.username, avatar_url: null, banned: false });
        const tok = (u) => H.userToken({ subject: u.subject, username: u.username, aud: ['openvibe.network', 'openvibe.wiki'] });

        await H.req(h, 'POST', '/api/v1/spaces', { token: tok(alice), body: { slug: 'handbook', name: 'Handbook', kind: 'user', visibility: 'public' } });
        const made = await H.req(h, 'POST', '/api/v1/spaces/handbook/pages', {
            token: tok(alice), body: { title: 'Private draft', body: `${H.LONG} First revision.`, visibility: 'public' },
        });
        assert.strictEqual(made.status, 201, made.text);
        const page = made.json.page;

        const getShare = () => H.req(h, 'GET', `/api/v1/page/${page.id}/share`, { token: tok(alice), headers: { 'x-requested-with': 'ov-share' } });
        const beforeShare = await getShare();
        assert.strictEqual(beforeShare.status, 200, beforeShare.text);
        const etag = beforeShare.headers.get('etag');
        assert.ok(etag, 'the share GET returns an ETag');
        // A proxy compression pass weakens the ETag ("7" → W/"7"); the save still names the revision it was shown.
        const weak = etag.startsWith('W/') ? etag : `W/${etag}`;
        const saved = await H.req(h, 'PUT', `/api/v1/page/${page.id}/share`, {
            token: tok(alice), headers: { 'x-requested-with': 'ov-share', 'if-match': weak },
            body: { audience: 'people', members: [{ subject: { type: 'user', id: bob.subject }, role: 'viewer' }], notify: true },
        });
        assert.strictEqual(saved.status, 200, saved.text);
        assert.strictEqual(saved.json.audience, 'people');
        assert.deepStrictEqual(saved.json.members.map((m) => [m.subject.id, m.role]), [[bob.subject, 'viewer']]);

        // The save is durable through the normal readback and editor path.
        const readback = await getShare();
        assert.deepStrictEqual([readback.json.audience, readback.json.members.map((m) => m.subject.id)], ['people', [bob.subject]]);
        assert.strictEqual((await H.req(h, 'GET', `/w/handbook/${page.slug}`, { token: tok(bob) })).status, 200, 'the named person can read the draft');
        const edited = await H.req(h, 'POST', `/api/v1/pages/${page.id}/revisions`, {
            token: tok(alice), body: { expected_revision: 1, body: `${H.LONG} Second revision.` },
        });
        assert.strictEqual(edited.status, 201, edited.text);
        const afterEdit = await getShare();
        assert.deepStrictEqual([afterEdit.json.audience, afterEdit.json.members.map((m) => m.subject.id)], ['people', [bob.subject]], 'an ordinary edit keeps the people grant');
        assert.strictEqual((await H.req(h, 'GET', `/w/handbook/${page.slug}`, { token: tok(bob) })).status, 200, 'the named person still reads after the edit');

        // The sharing worker flushes the queued notification and share.added event once.
        const deadline = Date.now() + 2500;
        while (!pushes.length && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
        assert.strictEqual(pushes.length, 1, 'the sharing worker delivered the recipient notification');
        assert.deepStrictEqual([pushes[0].subject, pushes[0].service, pushes[0].type], [bob.subject, 'wiki', 'GENERIC']);
        assert.match(pushes[0].title, /wiki page was shared with you/i);
        const outbox = await H.outbox(h);
        assert.ok(outbox.some((e) => e.event_type === 'share.granted' && JSON.stringify(e.payload || {}).includes(bob.subject)), 'the share.granted event reached the Events outbox');
        await new Promise((r) => setTimeout(r, 100));
        assert.strictEqual(pushes.length, 1, 'the worker does not redeliver a processed notification');

        // A later save with a new grant queues its own notification, which the worker also delivers.
        const saved2 = await H.req(h, 'PUT', `/api/v1/page/${page.id}/share`, {
            token: tok(alice), headers: { 'x-requested-with': 'ov-share', 'if-match': readback.headers.get('etag') || '' },
            body: { audience: 'people', members: [
                { subject: { type: 'user', id: bob.subject }, role: 'viewer' },
                { subject: { type: 'user', id: sam.subject }, role: 'viewer' },
            ], notify: true },
        });
        assert.strictEqual(saved2.status, 200, saved2.text);
        const deadline2 = Date.now() + 2500;
        while (pushes.length < 2 && Date.now() < deadline2) await new Promise((r) => setTimeout(r, 25));
        assert.strictEqual(pushes.length, 2, 'a later share save is delivered on the next worker tick');
        assert.strictEqual(pushes[1].subject, sam.subject, 'only the newly named person is notified');
    } finally {
        await h.stop();
    }
    console.log('sharing-worker: normal share saves persist, survive edits, and the worker delivers notifications/events once');
})().catch((e) => { console.error(e); process.exit(1); });
