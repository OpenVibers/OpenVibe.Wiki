'use strict';
/**
 * A repair run that ended failed for a reason not the page's (OpenVibe.AI restarted under it: run.interrupted) spent
 * its key: OpenVibe.AI keeps the run under that key and answers the key with the same failure until it prunes it (30
 * days). The next try is asked an hour on under a new key, and such runs are no tries of the page's, so they never
 * add up to "could not finish". A run that did not answer (OpenVibe.AI unreachable) keeps its key: it may still exist.
 * The platform's real AI client runs against a stub OpenVibe.AI that answers a key it has seen with its stored run.
 *
 *   ov test test/automatic-repair-renews-spent-keys-and-records-run.test.js
 */
const assert = require('node:assert/strict');
const H = require('./helpers');
const { seed } = require('../server/wiki/seed');
const { createAiEditor } = require('../server/wiki/ai-editor');

const AI = 'http://ai.test';
const HOUR = 60 * 60 * 1000;
const TICK = 10 * 60 * 1000;

(async () => {
    let clock = Date.parse('2026-12-24T12:00:00Z');
    const tokens = { getToken: async () => 'stub-token', authHeaders: async () => ({ Authorization: 'Bearer stub-token' }), invalidate() {} };
    const json = (status, body) => ({ status, ok: status < 300, headers: new Headers(), json: async () => body });
    const kept = new Map();   // OpenVibe.AI's runs by key
    const posts = [];
    let next = 'unreachable';  // what OpenVibe.AI does with a key it has not seen
    const fetch = async (url, init = {}) => {
        if (!(String(url).startsWith(`${AI}/api/v1/runs`) && init.method === 'POST')) throw new Error(`unexpected outbound fetch ${url}`);
        const key = init.headers['Idempotency-Key'];
        const body = JSON.parse(init.body);
        posts.push(key);
        if (!kept.has(key)) {
            if (next === 'unreachable') throw new TypeError('fetch failed');
            kept.set(key, next === 'interrupted'
                ? { id: `run_${kept.size}`, status: 'failed', error: { code: 'run.interrupted', detail: 'the service restarted while this run was in progress' } }
                : { id: `run_${kept.size}`, status: 'succeeded', provenance: { model: 'fixture-writer' }, output: body.workflow === 'publishing.repair_cited' ? { paragraphs: body.input.paragraphs, gaps: [] } : H.automaticPass(body.input) });
        }
        return json(201, { run: kept.get(key) });
    };
    const h = await H.boot({ env: { OV_AI_INTERNAL_URL: AI }, now: () => clock, tokens, fetch });
    try {
        await seed(h.svc, {
            space: { slug: 'spent-keys', name: 'Spent keys' },
            pages: [{ title: 'Spent keys', body: H.LONG, citations: [{ url: 'https://github.com/OpenVibers/Fixture/blob/01234567/README.md', retrievedAt: '2026-12-24T00:00:00Z', quote: 'A fictional public README.' }] }],
        }, { log: H.quiet });
        const page = (await h.svc.aiEditorQueue({ limit: 100 })).find((x) => x.page.title === 'Spent keys').page;
        const svc = { ...h.svc, aiEditorQueue: async () => (await h.svc.aiEditorQueue({ limit: 100 })).filter((x) => x.page.id === page.id) };
        const source = async () => ({ ok: true, text: async () => 'Fictional README text.' });
        const tick = () => createAiEditor({ svc, platform: h.platform, fetchImpl: source, log: H.quiet }).sweep({ limit: 1 });
        const tries = () => posts.map((k) => Number((/:r(\d+)$/.exec(k) || [0, '0'])[1]));
        const row = async () => await h.db.prepare('SELECT failures, spent FROM wiki_ai_editor_retries WHERE page_id = ? AND revision = ?').get(page.id, page.published_revision);

        // Unreachable: no run is known, so the next tick asks under the same key.
        await tick();
        clock += TICK; next = 'interrupted'; await tick();
        assert.deepEqual(tries(), [0, 0], 'a call with no answer keeps its key');

        // Interrupted runs four times in a row: each spends its key; none is a try of the page's.
        clock += TICK; await tick();
        assert.deepEqual(tries(), [0, 0], 'an hour before the next try');
        for (let i = 0; i < 3; i++) { clock += HOUR + 60_000; await tick(); }
        assert.deepEqual(tries(), [0, 0, 1, 2, 3], 'each try after an interrupted run has a new key');
        assert.deepEqual((await h.stores.reviews.history(page.id)).length, 0, 'runs that ended for a reason not the page\'s never make "could not finish"');
        assert.deepEqual([Number((await row()).failures), Number((await row()).spent)], [0, 4]);

        // OpenVibe.AI is back: the next try reaches the model and its verdict is recorded.
        next = 'answer';
        clock += HOUR + 60_000; await tick();
        assert.deepEqual(tries(), [0, 0, 1, 2, 3, 4]);
        assert.equal((await h.svc.pageById(page.id)).published_revision, 2, 'the interrupted repair eventually creates one revision');
        const repaired = (await svc.aiEditorQueue())[0];
        assert.equal(repaired.rev.meta.authorship.workflow.runId, 'run_4', 'the real client runId is retained in repair provenance');
        await tick();
        const verdicts = await h.stores.reviews.history(page.id);
        assert.deepEqual(verdicts.map((r) => [r.reviewer, r.decision]), [['svc:wiki.ai-editor', 'approved']]);
        clock += HOUR + 60_000; await tick();
        assert.equal(posts.length, 7, 'an approval stands');

        console.log('automatic-repair-renews-spent-keys-and-records-run: interrupted repairs renew keys and retain real-client provenance');
    } finally { await h.stop(); }
})().catch((e) => { console.error(e); process.exit(1); });
