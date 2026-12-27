'use strict';
/**
 * GET /api/v1/review-queue: published pages held for an actual editorial review reason,
 * staff only, oldest first, with the gate's reason in words and the review path that clears it.
 * Approving a page through its own review route removes it from the queue.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const H = require('./helpers');
const { seed, SYSTEM } = require('../server/wiki/seed');

const data = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'seeds', 'openvibe.json'), 'utf8'));

(async () => {
    const h = await H.boot({ env: { WIKI_GATE_MIN_WORDS: '80' } });
    const staff = H.subject(), person = H.subject();
    const tok = (sub, role = 'user') => H.userToken({ subject: sub, role });
    try {
        await seed(h.svc, data, { log: H.quiet });
        const space = await h.svc.findSpace('openvibe');
        const page = await h.svc.findPage(space.id, 'openvibe-search');

        let r = await H.req(h, 'GET', '/api/v1/review-queue', { token: tok(staff, 'admin') });
        assert.strictEqual(r.status, 200, r.text);
        assert.ok(!r.json.items.some((i) => i.id === page.id), 'unreviewed eligible text is not an approval task');
        await h.svc.recordAiEditorReview(page.id, page.published_revision, { decision: 'rejected', note: 'Needs a correction' });
        r = await H.req(h, 'GET', '/api/v1/review-queue', { token: tok(staff, 'admin') });
        assert.deepStrictEqual(r.json.items, [], 'failed automatic checks never wait for a person');

        r = await H.req(h, 'GET', '/api/v1/review-queue', { token: tok(person) });
        assert.strictEqual(r.status, 403);
        assert.strictEqual(r.json.code, 'review.forbidden');
        assert.strictEqual((await H.req(h, 'GET', '/api/v1/review-queue')).status, 403);

        const approve = await H.req(h, 'POST', `/api/v1/pages/${page.id}/revisions/${page.published_revision}/review`, { token: tok(staff, 'admin'), body: { decision: 'approved', note: 'Checked against the README' } });
        assert.strictEqual(approve.status, 201, approve.text);
        r = await H.req(h, 'GET', '/api/v1/review-queue', { token: tok(staff, 'admin') });
        assert.ok(!r.json.items.some((i) => i.id === page.id), 'a reviewed page leaves the queue');
        assert.strictEqual((await h.stores.reviews.history(page.id)).length, 2, 'the service review log is the audit');
    } finally {
        await h.stop();
    }
    console.log('review-queue.test.js: ok');
})().catch((e) => { console.error(e); process.exit(1); });
