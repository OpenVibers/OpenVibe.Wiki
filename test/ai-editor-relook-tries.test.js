'use strict';
/**
 * A page the automatic check could not finish: three runs whose answers did not fit the form, an hour apart, each under
 * a new key (OpenVibe.AI keeps a finished run, and so its key, for AI_RUN_RETENTION_DAYS and answers a key it has seen
 * with that same run, a failed one too). Then a dated hold: "could not finish" with its try count kept, out of search,
 * not looked at again (no re-look: the hold waits for its expiry), and withdrawn from publication after thirty days. The
 * stub below is that AI: a key it has seen gets its stored outcome back.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const H = require('./helpers');
const { seed } = require('../server/wiki/seed');
const { createAiEditor } = require('../server/wiki/ai-editor');

const data = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'seeds', 'openvibe.json'), 'utf8'));
const HOUR = 60 * 60 * 1000;
const DAYS = 24 * HOUR;

(async () => {
    let clock = Date.parse('2026-12-24T12:00:00Z');
    const h = await H.boot({ env: { WIKI_GATE_MIN_WORDS: '80' }, now: () => clock });
    try {
        await seed(h.svc, data, { log: H.quiet });
        const first = (await h.svc.aiEditorQueue({ limit: 1 }))[0];
        assert.ok(first, 'an AI import waits for the AI editor');
        const stuck = first.page.id;
        const rev = first.page.published_revision;

        // OpenVibe.AI: a key seen before answers with its stored run; only a new key reaches the model.
        const kept = new Map();
        const asked = [];
        const platform = { ai: { configured: true, run: async (workflow, input, opts) => {
            const key = opts.idempotencyKey;
            if (!kept.has(key)) {
                const mine = key.split(':')[1] === stuck;
                if (mine) asked.push(key);
                kept.set(key, mine ? { code: 'output.invalid' } : { output: H.automaticPass(input) });
            }
            const r = kept.get(key);
            if (r.code) throw Object.assign(new Error(r.code), { code: r.code });
            return { output: r.output, synthetic: false };
        } } };
        const fetchImpl = async (u) => ({ ok: true, text: async () => `The whole README of ${u}.` });
        const svc = { ...h.svc, aiEditorQueue: async (o) => H.withWriter(await h.svc.aiEditorQueue(o)) };
        const tick = () => createAiEditor({ svc, platform, log: H.quiet, fetchImpl }).sweep({ limit: 100 });
        const tries = (keys) => keys.map((k) => (/:r(\d+)$/.exec(k) || [0, '0'])[1]).map(Number);
        const reviewsOf = async () => await h.stores.reviews.history(stuck);   // oldest first
        const latest = async () => (await reviewsOf()).slice(-1)[0];
        const retry = async () => await h.db.prepare('SELECT failures FROM wiki_ai_editor_retries WHERE page_id = ? AND revision = ?').get(stuck, rev);

        // Three failed tries an hour apart, then "could not finish"; the count is kept.
        await tick();
        clock += HOUR + 60_000; await tick();
        clock += HOUR + 60_000; await tick();
        assert.deepStrictEqual(tries(asked), [0, 1, 2]);
        assert.match(String((await latest()).note), /could not finish a review of this page \(3 tries\)/);
        assert.strictEqual((await reviewsOf()).length, 1);
        assert.strictEqual(Number((await retry()).failures), 3, 'the try count is kept with the verdict');
        // A worker whose lease is gone cannot move the count with a late "could not finish".
        assert.strictEqual(await h.svc.recordAiEditorReview(stuck, rev, { claimId: 'expired', failures: 99, decision: 'rejected' }), null);
        assert.strictEqual(Number((await retry()).failures), 3);

        // A dated hold: out of search with its reason, and not asked again (three days on, a month on: no re-look).
        const json = await H.req(h, 'GET', `/w/${first.space.slug}/${first.page.slug}.json`);
        assert.strictEqual(json.json.indexability.indexable, false, 'a page that could not be checked stays out of search');
        const hold = await h.db.prepare('SELECT expires_at FROM wiki_ai_editor_retries WHERE page_id = ? AND revision = ?').get(stuck, rev);
        assert.strictEqual(Number(hold.expires_at), clock + 30 * DAYS, 'the hold is dated thirty days on');
        clock += 3 * DAYS + 60_000;
        assert.ok(!(await h.svc.aiEditorQueue({ limit: 500 })).some((x) => x.page.id === stuck), 'not due again while held');
        await tick();
        assert.deepStrictEqual(tries(asked), [0, 1, 2], 'no re-look of a held page');

        // Thirty days on, the still-failing revision is withdrawn, without asking the model again.
        clock = Number(hold.expires_at) + 1;
        assert.ok(await tick() >= 1);
        assert.deepStrictEqual(tries(asked), [0, 1, 2]);
        assert.strictEqual((await h.svc.pageById(stuck)).state, 'unpublished', 'the expired hold is withdrawn');
        assert.strictEqual((await reviewsOf()).length, 1, 'withdrawal records no verdict');

        console.log('ai-editor-relook-tries: a page that could not be checked gets three keyed tries, a dated hold, then withdrawal');
    } finally { await h.stop(); }
})().catch((err) => { console.error(err); process.exit(1); });
