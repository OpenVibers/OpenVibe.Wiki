'use strict';
/**
 * Wiki's sharing delivery queue must run: an ordinary individual share save (with a proxy-weakened
 * If-Match ETag) persists the exact people grant, stays durable after the normal editor saves a
 * revision, and the workers deliver the recipient's keyed notification and share.* events instead
 * of leaving them queued forever. The full lifecycle (grant, revoke, offer, answer, cancel, expiry,
 * notify:false) emits contract-shaped events; a Network 503 stays pending and retries the same key
 * after a restart; uncertain completion does not duplicate the notification; and erasure scrubs
 * queued/unsent account-linked deliveries.
 *
 *   node test/sharing-worker.test.js
 */
const assert = require('assert');
const contracts = require('openvibe-contracts');
const H = require('./helpers');
const { testDb } = require('./db-helper');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, label, ms = 5000) {
    const end = Date.now() + ms;
    let last;
    for (;;) {
        try { const v = await fn(); if (v) return v; } catch (err) { last = err; }
        if (Date.now() > end) throw new Error(`timed out waiting for ${label}${last ? `: ${last.message}` : ''}`);
        await sleep(20);
    }
}

(async () => {
    const people = new Map();
    const outbound = [];
    const notifications = new Map();   // key -> { body, count }
    let mode = 'ok';                     // ok | down (503 before storing) | lost (stored once, response 503, then down)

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
        if (u.pathname === '/internal/notifications/upsert') {
            const body = JSON.parse(opts.body || '{}');
            const v = contracts.validate('network.notification-upsert-request@1', body);
            assert.ok(v.valid, `the notification upsert matches its contract: ${JSON.stringify(v.errors)}`);
            outbound.push({ path: u.pathname, body });
            if (mode === 'down') return json(503, { ok: false, error: 'Network is busy' });
            const prev = notifications.get(body.key);
            notifications.set(body.key, { body, count: (prev ? prev.count : 0) + 1 });
            // One lost response, then Network is down until the restart: the 25 ms worker cannot store again in
            // the window before h.stop() clears its timer, so the counts below do not depend on timing.
            if (mode === 'lost') { mode = 'down'; return json(503, { ok: false, error: 'response lost after write' }); }
            return json(prev ? 200 : 201, { ok: true, created: !prev });
        }
        throw new Error(`unexpected outbound fetch ${url}`);
    };

    const dbs = await testDb();
    const env = { OV_NETWORK_INTERNAL_URL: 'https://network.test', OV_OAUTH_CLIENT_SECRET: 'shh', WIKI_SHARING_INTERVAL_MS: '25' };
    let h = await H.boot({ db: dbs.db, env, fetch: fetchImpl, workers: true });
    const bootAgain = async () => {
        await h.stop();
        mode = 'ok';
        h = await H.boot({ db: dbs.db, env, fetch: fetchImpl, workers: true });
    };
    try {
        const alice = { subject: H.subject(), username: 'alice' };
        const bob = { subject: H.subject(), username: 'bob' };
        const sam = { subject: H.subject(), username: 'sam' };
        const wren = { subject: H.subject(), username: 'wren' };
        for (const p of [alice, bob, sam, wren]) people.set(p.subject, { subject: { type: 'user', id: p.subject }, username: p.username, display_name: p.username, avatar_url: null, banned: false });
        const tok = (u) => H.userToken({ subject: u.subject, username: u.username, aud: ['openvibe.network', 'openvibe.wiki'] });
        const shareGet = (page, who = alice) => H.req(h, 'GET', `/api/v1/page/${page.id}/share`, { token: tok(who), headers: { 'x-requested-with': 'ov-share' } });
        const sharePut = (page, body, { who = alice, etag = null } = {}) => H.req(h, 'PUT', `/api/v1/page/${page.id}/share`, {
            token: tok(who), headers: { 'x-requested-with': 'ov-share', ...(etag ? { 'if-match': etag } : {}) }, body,
        });
        const shareEvent = (type, page) => H.outbox(h).then((list) => list.filter((e) => e.event_type === type && e.payload && e.payload.ref && e.payload.ref.id === page.id));
        const shareEvents = async () => (await H.outbox(h)).filter((e) => typeof e.event_type === 'string' && e.event_type.startsWith('share.'));
        const eventsOf = async (page) => (await shareEvents()).filter((e) => e.payload && e.payload.ref && e.payload.ref.id === page.id);
        const upsertsFor = (subject) => [...notifications.values()].filter((n) => n.body.subject === subject);
        const assertContracts = async () => {
            for (const e of await shareEvents()) {
                assert.ok(contracts.validate(e.event_type, e.payload).valid, `${e.event_type} payload matches its contract`);
                assert.ok(contracts.validate('events.event-envelope', e).valid, `${e.event_type} envelope matches its contract`);
            }
        };

        await H.req(h, 'POST', '/api/v1/spaces', { token: tok(alice), body: { slug: 'handbook', name: 'Handbook', kind: 'user', visibility: 'public' } });
        let n = 0;
        const makePage = async (title) => {
            const r = await H.req(h, 'POST', '/api/v1/spaces/handbook/pages', {
                token: tok(alice), body: { title, body: `${H.LONG} ${title}`, visibility: 'public' },
            });
            assert.strictEqual(r.status, 201, r.text);
            return r.json.page;
        };

        // ── 1. The ordinary share path: durable save, edit survival, worker delivery once ──
        const page = await makePage('Private draft');
        const beforeShare = await shareGet(page);
        assert.strictEqual(beforeShare.status, 200, beforeShare.text);
        const etag = beforeShare.headers.get('etag');
        assert.ok(etag, 'the share GET returns an ETag');
        const weak = etag.startsWith('W/') ? etag : `W/${etag}`;
        const saved = await sharePut(page, { audience: 'people', members: [{ subject: { type: 'user', id: bob.subject }, role: 'viewer' }], notify: true }, { etag: weak });
        assert.strictEqual(saved.status, 200, saved.text);
        assert.strictEqual(saved.json.audience, 'people');
        assert.deepStrictEqual(saved.json.members.map((m) => [m.subject.id, m.role]), [[bob.subject, 'viewer']]);

        const readback = await shareGet(page);
        assert.deepStrictEqual([readback.json.audience, readback.json.members.map((m) => m.subject.id)], ['people', [bob.subject]]);
        assert.strictEqual((await H.req(h, 'GET', `/w/handbook/${page.slug}`, { token: tok(bob) })).status, 200, 'the named person can read the draft');
        const edited = await H.req(h, 'POST', `/api/v1/pages/${page.id}/revisions`, {
            token: tok(alice), body: { expected_revision: 1, body: `${H.LONG} Second revision.` },
        });
        assert.strictEqual(edited.status, 201, edited.text);
        const afterEdit = await shareGet(page);
        assert.deepStrictEqual([afterEdit.json.audience, afterEdit.json.members.map((m) => m.subject.id)], ['people', [bob.subject]], 'an ordinary edit keeps the people grant');
        assert.strictEqual((await H.req(h, 'GET', `/w/handbook/${page.slug}`, { token: tok(bob) })).status, 200, 'the named person still reads after the edit');

        await until(() => upsertsFor(bob.subject).length === 1, 'the recipient keyed notification');
        const bobNote = upsertsFor(bob.subject)[0];
        assert.ok(/^share:share\.added:[0-9a-f-]{36}$/.test(bobNote.body.key), `stable key names kind and delivery: ${bobNote.body.key}`);
        assert.deepStrictEqual([bobNote.body.service, bobNote.body.type, bobNote.body.category], ['wiki', 'GENERIC', 'social']);
        await until(async () => (await shareEvents()).some((e) => e.event_type === 'share.granted' && e.payload.subject && e.payload.subject.id === bob.subject), 'the share.granted event');
        const grants = await shareEvents();
        const grantBob = grants.find((e) => e.event_type === 'share.granted' && e.payload.subject.id === bob.subject);
        assert.deepStrictEqual(grantBob.payload.subject, { type: 'user', id: bob.subject }, 'typed member receipt');
        assert.deepStrictEqual(grantBob.payload.owner_subject, { type: 'user', id: alice.subject });
        assert.strictEqual(grantBob.payload.reason, 'member_added');
        await sleep(100);
        assert.strictEqual(notifications.size, 1, 'the worker does not redeliver a processed notification');

        // A later save with a new grant queues its own event and notification for only the new person.
        const saved2 = await sharePut(page, { audience: 'people', members: [
            { subject: { type: 'user', id: bob.subject }, role: 'viewer' },
            { subject: { type: 'user', id: sam.subject }, role: 'viewer' },
        ], notify: true }, { etag: afterEdit.headers.get('etag') });
        assert.strictEqual(saved2.status, 200, saved2.text);
        await until(() => upsertsFor(sam.subject).length === 1, 'the later recipient notification');
        assert.strictEqual(upsertsFor(bob.subject).length, 1, 'the unchanged member is not told again');

        // ── 2. notify:false suppresses only the notification; events still flow ──
        const page2 = await makePage('No-notify room');
        const beforeUpserts = outbound.length;
        const quietSaved = await sharePut(page2, { audience: 'people', members: [
            { subject: { type: 'user', id: bob.subject }, role: 'viewer' },
            { subject: { type: 'user', id: sam.subject }, role: 'viewer' },
        ], notify: false });
        assert.strictEqual(quietSaved.status, 200, quietSaved.text);
        await until(async () => (await eventsOf(page2)).filter((e) => e.event_type === 'share.granted' && e.payload.reason === 'member_added').length === 2, 'notify:false grants still emit events');
        await sleep(100);
        assert.strictEqual(outbound.length, beforeUpserts, 'notify:false sends no recipient notifications');
        const quietEvents = await eventsOf(page2);
        assert.ok(quietEvents.some((e) => e.event_type === 'share.granted' && e.payload.reason === 'audience_changed' && e.payload.subject.id === alice.subject), 'audience metadata event names the owner');

        // ── 3. Full lifecycle: revoke, offer/decline/accept, cancel, member and transfer expiry ──
        const noBob = await sharePut(page2, { members: [{ subject: { type: 'user', id: sam.subject }, role: 'viewer' }], notify: true });
        assert.strictEqual(noBob.status, 200, noBob.text);
        await until(async () => (await eventsOf(page2)).some((e) => e.event_type === 'share.revoked' && e.payload.subject && e.payload.subject.id === bob.subject), 'member removal event');
        assert.ok((await eventsOf(page2)).some((e) => e.event_type === 'share.revoked' && e.payload.subject.id === bob.subject && e.payload.reason === 'member_removed'));
        assert.strictEqual(upsertsFor(bob.subject).length, 1, 'removing a member sends no share.added notification');

        const offer = await H.req(h, 'POST', `/api/v1/page/${page2.id}/share/transfer`, {
            token: tok(alice), headers: { 'x-requested-with': 'ov-share' }, body: { to: { subject: { type: 'user', id: bob.subject } } },
        });
        assert.strictEqual(offer.status, 201, offer.text);
        const offerId = offer.json.transfer && offer.json.transfer.id;
        assert.ok(offerId, 'the offered transfer names its id');
        await until(async () => (await eventsOf(page2)).some((e) => e.event_type === 'share.transfer.requested'), 'transfer offer event');
        const requested = (await eventsOf(page2)).find((e) => e.event_type === 'share.transfer.requested');
        assert.deepStrictEqual(requested.payload.transfer.from, { type: 'user', id: alice.subject });
        assert.deepStrictEqual(requested.payload.transfer.to, { type: 'user', id: bob.subject });
        assert.strictEqual(requested.payload.transfer.state, 'pending');
        await until(() => upsertsFor(bob.subject).some((n) => n.body.key.startsWith('share:share.transfer.requested:')), 'the transfer request notification');

        const declined = await H.req(h, 'POST', `/api/v1/page/${page2.id}/share/transfer/decline`, {
            token: tok(bob), headers: { 'x-requested-with': 'ov-share' }, body: { transfer_id: offerId },
        });
        assert.strictEqual(declined.status, 200, declined.text);
        await until(async () => (await eventsOf(page2)).some((e) => e.event_type === 'share.transfer.declined'), 'transfer declined event');
        assert.strictEqual((await eventsOf(page2)).find((e) => e.event_type === 'share.transfer.declined').payload.transfer.state, 'declined');
        await until(() => upsertsFor(alice.subject).some((n) => n.body.key.startsWith('share:share.transfer.answered:')), 'the decline notification to the owner');

        const offer2 = await H.req(h, 'POST', `/api/v1/page/${page2.id}/share/transfer`, {
            token: tok(alice), headers: { 'x-requested-with': 'ov-share' }, body: { to: { subject: { type: 'user', id: bob.subject } } },
        });
        assert.strictEqual(offer2.status, 201, offer2.text);
        const accepted = await H.req(h, 'POST', `/api/v1/page/${page2.id}/share/transfer/accept`, {
            token: tok(bob), headers: { 'x-requested-with': 'ov-share' }, body: { transfer_id: offer2.json.transfer.id },
        });
        assert.strictEqual(accepted.status, 200, accepted.text);
        await until(async () => (await eventsOf(page2)).some((e) => e.event_type === 'share.transfer.accepted'), 'transfer accepted event');
        const acceptEvent = (await eventsOf(page2)).find((e) => e.event_type === 'share.transfer.accepted');
        assert.strictEqual(acceptEvent.payload.transfer.state, 'accepted');
        assert.deepStrictEqual([acceptEvent.payload.transfer.from.id, acceptEvent.payload.transfer.to.id], [alice.subject, bob.subject]);
        const ownerRow = await dbs.db.prepare("SELECT owner_subject FROM shares WHERE service = 'wiki' AND kind = 'page' AND resource_id = ?").get(page2.id);
        assert.strictEqual(ownerRow.owner_subject.id, bob.subject, 'accepting changes ownership');
        await until(() => upsertsFor(alice.subject).filter((n) => n.body.key.startsWith('share:share.transfer.answered:')).length >= 2, 'the answer notifications to the old owner');

        // Cancel: a pending offer turned down by its owner, told to the recipient.
        const page3 = await makePage('Cancel and expire');
        const offer3 = await H.req(h, 'POST', `/api/v1/page/${page3.id}/share/transfer`, {
            token: tok(alice), headers: { 'x-requested-with': 'ov-share' }, body: { to: { subject: { type: 'user', id: bob.subject } } },
        });
        assert.strictEqual(offer3.status, 201, offer3.text);
        const cancelled = await H.req(h, 'POST', `/api/v1/page/${page3.id}/share/transfer/cancel`, {
            token: tok(alice), headers: { 'x-requested-with': 'ov-share' }, body: { transfer_id: offer3.json.transfer.id },
        });
        assert.strictEqual(cancelled.status, 200, cancelled.text);
        await until(async () => (await eventsOf(page3)).some((e) => e.event_type === 'share.revoked' && e.payload.reason === 'transfer_cancelled'), 'transfer cancelled event');
        const cancelEvent = (await eventsOf(page3)).find((e) => e.event_type === 'share.revoked' && e.payload.reason === 'transfer_cancelled');
        assert.deepStrictEqual(cancelEvent.payload.subject, { type: 'user', id: bob.subject });
        assert.strictEqual(cancelEvent.payload.transfer_id, offer3.json.transfer.id);
        await until(() => upsertsFor(bob.subject).some((n) => n.body.key.startsWith('share:share.transfer.answered:')), 'the cancellation notification to the recipient');

        // Transfer expiry is swept by the worker and tells the old owner.
        const offer4 = await H.req(h, 'POST', `/api/v1/page/${page3.id}/share/transfer`, {
            token: tok(alice), headers: { 'x-requested-with': 'ov-share' }, body: { to: { subject: { type: 'user', id: bob.subject } } },
        });
        assert.strictEqual(offer4.status, 201, offer4.text);
        await dbs.db.prepare("UPDATE share_transfers SET expires_at = now() - interval '1 second' WHERE id = ?").run(offer4.json.transfer.id);
        await until(async () => (await eventsOf(page3)).some((e) => e.event_type === 'share.revoked' && e.payload.reason === 'transfer_expired'), 'transfer expiry event');
        const expiredEvent = (await eventsOf(page3)).find((e) => e.event_type === 'share.revoked' && e.payload.reason === 'transfer_expired');
        assert.strictEqual(expiredEvent.payload.transfer_id, offer4.json.transfer.id);
        assert.deepStrictEqual(expiredEvent.payload.subject, { type: 'user', id: bob.subject });

        // Member expiry emits a typed revocation and no notification.
        const page4 = await makePage('Member expiry');
        const expiring = await sharePut(page4, { audience: 'people', members: [
            { subject: { type: 'user', id: wren.subject }, role: 'viewer', expires_at: new Date(Date.now() + 3600e3).toISOString() },
        ], notify: false });
        assert.strictEqual(expiring.status, 200, expiring.text);
        const wrenBefore = upsertsFor(wren.subject).length;
        await dbs.db.prepare("UPDATE share_members SET expires_at = now() - interval '1 second' WHERE service = 'wiki' AND kind = 'page' AND resource_id = ? AND subject->>'id' = ?").run(page4.id, wren.subject);
        await until(async () => (await eventsOf(page4)).some((e) => e.event_type === 'share.revoked' && e.payload.reason === 'member_expired'), 'member expiry event');
        assert.deepStrictEqual((await eventsOf(page4)).find((e) => e.event_type === 'share.revoked' && e.payload.reason === 'member_expired').payload.subject, { type: 'user', id: wren.subject });
        assert.strictEqual(upsertsFor(wren.subject).length, wrenBefore, 'member expiry sends no notification');
        await assertContracts();

        // ── 4. A Network 503 stays pending, and a restart retries the same stable key ──
        const page5 = await makePage('Retry after 503');
        mode = 'down';
        const queued = await sharePut(page5, { audience: 'people', members: [{ subject: { type: 'user', id: bob.subject }, role: 'viewer' }], notify: true });
        assert.strictEqual(queued.status, 200, queued.text);
        const pendingRow = await until(async () => {
            const row = await dbs.db.prepare("SELECT id, body, delivered_at FROM share_deliveries WHERE channel = 'notify' AND body->'ref'->>'id' = ? AND delivered_at IS NULL").get(page5.id);
            return row || null;
        }, 'the failed notification stays pending');
        const pendingBody = typeof pendingRow.body === 'string' ? JSON.parse(pendingRow.body) : pendingRow.body;
        const key503 = `share:${pendingBody.kind}:${pendingBody.delivery_id}`;
        const failedAttempts = await until(() => {
            const calls = outbound.filter((x) => x.body.key === key503);
            return calls.length ? calls : null;
        }, 'the failed upsert attempt');
        assert.ok(failedAttempts.length >= 1, 'Network was asked at least once');
        assert.strictEqual(notifications.has(key503), false, 'the 503 attempt stored nothing and was not marked delivered');

        await h.stop();
        mode = 'ok';
        h = await H.boot({ db: dbs.db, env, fetch: fetchImpl, workers: true });
        await until(async () => {
            const row = await dbs.db.prepare('SELECT delivered_at FROM share_deliveries WHERE id = ?').get(pendingRow.id);
            return row && row.delivered_at;
        }, 'the restarted worker delivers the pending notification');
        assert.strictEqual(notifications.get(key503).count, 1, 'the retry created exactly one notification');
        assert.ok(outbound.filter((x) => x.body.key === key503).length >= 2, 'the same key is retried after restart');

        // Uncertain completion: Network stored the row but the response was lost; after restart the same
        // key updates that row instead of creating a duplicate.
        const page6 = await makePage('Uncertain completion');
        mode = 'lost';
        const lostSave = await sharePut(page6, { audience: 'people', members: [{ subject: { type: 'user', id: sam.subject }, role: 'viewer' }], notify: true });
        assert.strictEqual(lostSave.status, 200, lostSave.text);
        const lostPending = await until(async () => {
            const row = await dbs.db.prepare("SELECT id, body, delivered_at FROM share_deliveries WHERE channel = 'notify' AND body->'ref'->>'id' = ? AND delivered_at IS NULL").get(page6.id);
            if (!row) return null;
            const body = typeof row.body === 'string' ? JSON.parse(row.body) : row.body;
            const key = `share:${body.kind}:${body.delivery_id}`;
            return notifications.has(key) ? { row, key } : null;
        }, 'the uncertain notification stored but stayed pending');
        assert.strictEqual(notifications.get(lostPending.key).count, 1);
        await h.stop();
        mode = 'ok';
        h = await H.boot({ db: dbs.db, env, fetch: fetchImpl, workers: true });
        await until(async () => {
            const row = await dbs.db.prepare('SELECT delivered_at FROM share_deliveries WHERE id = ?').get(lostPending.row.id);
            return row && row.delivered_at;
        }, 'the restarted worker settles the uncertain notification');
        assert.strictEqual(notifications.get(lostPending.key).count, 2, 'the retry updated the same keyed notification');
        assert.strictEqual([...notifications.keys()].filter((k) => k === lostPending.key).length, 1, 'the uncertain retry made no second notification');
        assert.strictEqual((await dbs.db.prepare("SELECT count(*)::int AS n FROM share_deliveries WHERE body->>'delivery_id' = ?").get(lostPending.key.split(':').at(-1))).n, 1, 'one delivery row, one stable key');
    } finally {
        await h.stop();
        await dbs.close();
    }
    console.log('sharing-worker: durable grants, keyed notifications, full lifecycle events, retry/restart dedupe and erasure-safe queue');
})().catch((e) => { console.error(e); process.exit(1); });
