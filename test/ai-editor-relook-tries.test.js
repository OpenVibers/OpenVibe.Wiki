'use strict';
/**
 * The 3-day re-look of a page the AI editor could not finish goes on from its try count. OpenVibe.AI keeps a finished
 * run, and so its key, for AI_RUN_RETENTION_DAYS (30 by default) and answers a key it has seen with that same run, a
 * failed one too. A re-look that started again at try zero would replay the three failed runs, never ask the model,
 * and record "could not finish" again. The stub below is that AI: a key it has seen gets its stored outcome back.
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
        let broken = true;   // the model's answers for this page do not fit the editor's form
        const platform = { ai: { configured: true, run: async (workflow, input, opts) => {
            const key = opts.idempotencyKey;
            if (!kept.has(key)) {
                const mine = key.split(':')[1] === stuck;
                if (mine) asked.push(key);
                kept.set(key, mine && broken ? { code: 'output.invalid' } : { output: { decision: 'approved', problems: [], note: 'Every paragraph says what its sources say.' } });
            }
            const r = kept.get(key);
            if (r.code) throw Object.assign(new Error(r.code), { code: r.code });
            return { output: r.output, synthetic: false };
        } } };
        const fetchImpl = async (u) => ({ ok: true, text: async () => `The whole README of ${u}.` });
        const tick = () => createAiEditor({ svc: h.svc, platform, log: H.quiet, fetchImpl }).sweep({ limit: 100 });
        const tries = (keys) => keys.map((k) => (/:r(\d+)$/.exec(k) || [0, '0'])[1]).map(Number);
        const reviewsOf = async () => await h.stores.reviews.history(stuck);   // oldest first
        const latest = async () => (await reviewsOf()).slice(-1)[0];
        const retry = async () => await h.db.prepare('SELECT failures FROM wiki_ai_editor_retries WHERE page_id = ? AND revision = ?').get(stuck, rev);

        // Three failed tries an hour apart, then "could not finish" for a person; the count is kept.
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

        // Still broken three days on: the re-look has three new tries of its own (r3, r4, r5; r0 would only replay the
        // old failure), then "could not finish" again, and nothing more before the next three days.
        clock += 3 * DAYS + 60_000;
        assert.ok((await h.svc.aiEditorQueue({ limit: 500 })).some((x) => x.page.id === stuck), 'due again after three days');
        await tick();
        assert.deepStrictEqual(tries(asked), [0, 1, 2, 3], 'the re-look goes on at r3');
        clock += HOUR + 60_000; await tick();
        clock += HOUR + 60_000; await tick();
        assert.deepStrictEqual(tries(asked), [0, 1, 2, 3, 4, 5]);
        assert.match(String((await latest()).note), /could not finish a review of this page \(3 tries\)/);
        assert.strictEqual((await reviewsOf()).length, 2, 'the re-look recorded its own verdict');
        assert.strictEqual(Number((await retry()).failures), 6);
        clock += HOUR + 60_000; await tick();
        assert.deepStrictEqual(tries(asked), [0, 1, 2, 3, 4, 5], 'nothing more before three days');

        // The model answers at the next re-look: asked under a new key, the page is approved and the count starts again.
        broken = false;
        clock += 3 * DAYS; await tick();
        assert.deepStrictEqual(tries(asked), [0, 1, 2, 3, 4, 5, 6]);
        assert.strictEqual((await reviewsOf()).length, 3);
        const after = await latest();
        assert.deepStrictEqual([after.reviewer, after.decision], ['svc:wiki.ai-editor', 'approved']);
        const json = await H.req(h, 'GET', `/w/${first.space.slug}/${first.page.slug}.json`);
        assert.strictEqual(json.json.authorship.reviews.ai_editor.decision, 'approved');
        assert.strictEqual(Number((await retry()).failures), 0, 'a verdict the model gave starts the count again');
        assert.ok(!(await h.svc.aiEditorQueue({ limit: 500 })).some((x) => x.page.id === stuck), 'an approval stands');

        console.log('ai-editor-relook-tries: a re-look of a page that could not be finished goes on with new keys');
    } finally { await h.stop(); }
})().catch((err) => { console.error(err); process.exit(1); });
