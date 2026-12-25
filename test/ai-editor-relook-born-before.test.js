'use strict';
/**
 * A page the release before this one could not finish: that release kept its "could not finish" verdict with a try
 * count of 0 (it set the count back), and OpenVibe.AI still keeps the three failed runs under r0, r1 and r2. Its
 * re-look goes on at r3 like any other: starting at r0 would replay the three stored failures, never ask the model,
 * and record "could not finish" again. A page the model itself rejected is looked at again from r0 (the same text,
 * the same answer).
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
                kept.set(key, mine ? { code: 'output.invalid' } : { output: { decision: 'approved', problems: [], note: 'Every paragraph says what its sources say.' } });
            }
            const r = kept.get(key);
            if (r.code) throw Object.assign(new Error(r.code), { code: r.code });
            return { output: r.output, synthetic: false };
        } } };
        const fetchImpl = async (u) => ({ ok: true, text: async () => `The whole README of ${u}.` });
        const tick = () => createAiEditor({ svc: h.svc, platform, log: H.quiet, fetchImpl }).sweep({ limit: 100 });
        const tries = (keys) => keys.map((k) => (/:r(\d+)$/.exec(k) || [0, '0'])[1]).map(Number);
        const reviewsOf = async () => await h.stores.reviews.history(stuck);

        await tick();
        clock += HOUR + 60_000; await tick();
        clock += HOUR + 60_000; await tick();
        assert.deepStrictEqual(tries(asked), [0, 1, 2]);
        assert.match(String((await reviewsOf()).slice(-1)[0].note), /could not finish a review of this page \(3 tries\)/);
        // What the release that runs now leaves behind: the same verdict with its try count set back to 0.
        await h.db.prepare('UPDATE wiki_ai_editor_retries SET failures = 0 WHERE page_id = ? AND revision = ?').run(stuck, rev);

        clock += 3 * DAYS + 60_000;
        await tick();
        assert.deepStrictEqual(tries(asked), [0, 1, 2, 3], 'the re-look of a page given up before this release goes on at r3');
        clock += HOUR + 60_000; await tick();
        clock += HOUR + 60_000; await tick();
        assert.deepStrictEqual(tries(asked), [0, 1, 2, 3, 4, 5]);
        assert.strictEqual((await reviewsOf()).length, 2);
        assert.strictEqual(Number((await h.db.prepare('SELECT failures FROM wiki_ai_editor_retries WHERE page_id = ? AND revision = ?').get(stuck, rev)).failures), 6);

        console.log('ai-editor-relook-born-before: a page given up by the release before goes on at r3');
    } finally { await h.stop(); }
})().catch((err) => { console.error(err); process.exit(1); });
