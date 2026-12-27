'use strict';
const assert = require('assert');
const H = require('./helpers');
const { seed } = require('../server/wiki/seed');
const { createAiEditor, paragraphsOf } = require('../server/wiki/ai-editor');
const data = require('../seeds/openvibe.json');
(async () => {
    let now = Date.parse('2026-12-26T12:00:00Z');
    const h = await H.boot({ now: () => now });
    try {
        await seed(h.svc, data, { log: H.quiet });
        const queue = await h.svc.aiEditorQueue({ limit: 100 });
        const x = queue[0];
        const originalDate = x.page.revision_published_at;
        let mode = 'repair'; const calls = [];
        const ai = { configured: true, run: async (workflow, input) => {
            calls.push({ workflow, input });
            if (workflow === 'publishing.repair_cited') return { id: 'run_repair', synthetic: false, provenance: { model: 'writer-two' },
                output: { paragraphs: [{ text: x.rev.content, citations: [0] }], gaps: [] } };
            return { synthetic: false, output: { decision: mode === 'reject' ? 'rejected' : 'approved', problems: [], gaps: [],
                note: mode === 'reject' ? 'The cited source does not support the claim.' : 'All checks passed.',
                automatic_check: { policy: 'publication-check-1', checked_at: new Date(now).toISOString(), writer_model: 'writer-two', reader_model: 'reader-three', sources: input.sources.map((s) => ({ url: s.url, retrieved_at: new Date(now).toISOString(), sha256: 'a'.repeat(64) })) } } };
        } };
        const editor = createAiEditor({ svc: h.svc, platform: { ai }, log: H.quiet });
        const claim = async (item, id) => {
            assert.ok(await h.svc.claimAiEditorReview(item.page.id, item.page.published_revision, item.previousClaim, id));
            return editor.reviewOne(item, 0, id);
        };
        assert.strictEqual((await H.req(h, 'GET', `/w/${x.space.slug}/${x.page.slug}.json`)).json.indexability.indexable, false, 'legacy imports await an independent check');
        const before = (await H.outbox(h)).length;
        assert.strictEqual(await claim(x, 'repair-one'), 'repaired', 'unknown writer is remade with known provenance');
        const repaired = (await h.svc.aiEditorQueue({ limit: 100 })).find((r) => r.page.id === x.page.id);
        assert.strictEqual(repaired.repairs, 1);
        assert.strictEqual(repaired.rev.meta.authorship.workflow.model, 'writer-two');
        assert.strictEqual(repaired.page.revision_published_at, originalDate);
        assert.ok(!(await H.outbox(h)).slice(before).some((e) => /^wiki\.page\.(published|updated)$/.test(e.event_type)), 'repair does not announce old content');
        mode = 'approve';
        assert.strictEqual(await claim(repaired, 'check-two'), 'approved');
        const page = await H.req(h, 'GET', `/w/${x.space.slug}/${x.page.slug}`);
        assert.ok(page.text.includes('Written with AI, checked automatically on 2026-12-26'));
        assert.ok(!page.text.includes('Reviewed by a person'));
        await require('./automatic-check-browser')(`${h.base}/w/${x.space.slug}/${x.page.slug}`, 'wiki');
        assert.ok(!(await H.outbox(h)).slice(before).some((e) => /^wiki\.page\.(published|updated)$/.test(e.event_type)), 'approval is only an index change');
        const y = (await h.svc.aiEditorQueue({ limit: 100 }))[0];
        assert.strictEqual(await claim(y, 'repair-held'), 'repaired');
        const held = (await h.svc.aiEditorQueue({ limit: 100 })).find((r) => r.page.id === y.page.id);
        mode = 'reject';
        assert.strictEqual(await claim(held, 'hold-two'), 'rejected');
        assert.ok(!(await h.svc.aiEditorQueue({ limit: 100 })).some((r) => r.page.id === y.page.id));
        assert.strictEqual(calls.filter((r) => r.workflow === 'publishing.repair_cited').length, 2, 'one repair per page');
        now += 30 * 86400000 + 1; ai.configured = false;
        assert.strictEqual(await editor.sweep({ limit: 1 }), 1, 'expired holds run first even during an AI outage');
        assert.ok(!(await h.svc.aiEditorQueue({ limit: 100 })).some((r) => r.page.id === y.page.id), 'expired revision is withdrawn');
        const text = '# Heading\n\n| Numbers | 123 |\n\n![caption](picture)';
        assert.strictEqual(paragraphsOf(text).map((p) => p.text).join(''), text, 'no unchecked table or caption');
        console.log('automatic check repairs once, keeps publication date, labels truthfully and expires holds');
    } finally { await h.stop(); }
})().catch((err) => { console.error(err); process.exit(1); });
