'use strict';
const assert = require('node:assert/strict');
const H = require('./helpers');
const { seed } = require('../server/wiki/seed');
const { createAiEditor } = require('../server/wiki/ai-editor');

(async () => {
    const h = await H.boot();
    try {
        await seed(h.svc, { space: { slug: 'staff-hold', name: 'Staff hold' }, pages: [{ title: 'Staff hold', body: H.LONG,
            citations: [{ url: 'https://example.com/source', retrievedAt: '2026-12-24' }] }] }, { log: H.quiet });
        const queued = (await h.svc.aiEditorQueue())[0];
        const staff = { kind: 'user', subject: H.subject(), staff: true };
        let asked = 0;
        const editor = createAiEditor({ svc: h.svc, log: H.quiet, platform: { ai: { configured: true, run: async (workflow, input) => {
            assert.equal(workflow, 'publishing.repair_cited');
            asked += 1;
            await h.svc.reviewRevision(queued.space.slug, queued.page.slug, 1, { decision: 'rejected' }, staff);
            return { runId: 'run_repair_after_staff_hold', provenance: { model: 'writer-two' }, synthetic: false,
                output: { paragraphs: input.paragraphs, gaps: [] } };
        } } } });
        assert.equal(await editor.sweep(), 0, 'a repair finishing after a staff hold cannot publish a new revision');
        assert.equal((await h.svc.pageById(queued.page.id)).published_revision, 1);
        assert.equal((await H.req(h, 'GET', `/w/${queued.space.slug}/${queued.page.slug}.json`)).json.indexability.indexable, false);
        assert.deepEqual((await h.stores.reviews.history(queued.page.id)).map((r) => [r.reviewerKind, r.decision]), [['person', 'rejected']]);
        assert.equal(await editor.sweep(), 0);
        assert.equal(asked, 1, 'a staff hold does not ask the model again');
        console.log('automatic-repair-preserves-person-hold: a late repair cannot replace a staff-held revision');
    } finally { await h.stop(); }
})().catch((e) => { console.error(e); process.exit(1); });
