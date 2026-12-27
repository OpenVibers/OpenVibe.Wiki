'use strict';
const assert = require('node:assert/strict');
const H = require('./helpers');
const { seed } = require('../server/wiki/seed');
const { createAiEditor } = require('../server/wiki/ai-editor');
(async () => {
    let clock = Date.parse('2026-12-24T12:00:00Z');
    const h = await H.boot({ now: () => clock });
    try {
        await seed(h.svc, { space: { slug: 'held-fixture', name: 'Held fixture' }, pages: [{ title: 'Held fixture', body: H.LONG, citations: [{ url: 'https://example.com/source', retrievedAt: '2026-12-24' }] }] }, { log: H.quiet });
        const first = (await h.svc.aiEditorQueue())[0];
        const id = first.page.id;

        const calls = [];
        const editor = createAiEditor({ svc: h.svc, log: H.quiet, platform: { ai: { configured: true, run: async (workflow, input, opts) => {
            calls.push({ workflow, key: opts.idempotencyKey });
            throw Object.assign(new Error('The repair cannot produce supported text'), { code: 'output.invalid' });
        } } } });
        assert.equal(await editor.sweep(), 1);
        assert.equal(calls.length, 1, 'one attempted repair, never a manual quality queue');
        assert.equal(calls[0].workflow, 'publishing.repair_cited');
        const state = await h.db.prepare('SELECT * FROM wiki_ai_editor_retries WHERE page_id = ? AND revision = 1').get(id);
        assert.equal(Number(state.expires_at), clock + 30 * 86400000);
        const latest = (await h.stores.reviews.history(id)).at(-1);
        assert.equal(latest.decision, 'rejected');
        assert.match(latest.note, /Repair failed: output.invalid/);
        assert.equal(await h.svc.recordAiEditorReview(id, 1, { claimId: 'expired-worker', decision: 'approved' }), null, 'a late worker cannot approve the held revision');
        clock += 3 * 86400000;
        assert.equal(await editor.sweep(), 0, 'the obsolete three-day relook cannot retry a failed repair');
        assert.equal(calls.length, 1);
        clock += 27 * 86400000 + 1;
        assert.equal(await editor.sweep(), 1, 'retire the held page after thirty days');
        assert.equal((await h.svc.pageById(id)).state, 'unpublished');
        assert.equal(calls.length, 1, 'expiry needs no AI run');
        console.log('automatic-check-failed-repair-expires: one repair, a reason, no relook, then retirement');
    } finally { await h.stop(); }
})().catch((e) => { console.error(e); process.exit(1); });
