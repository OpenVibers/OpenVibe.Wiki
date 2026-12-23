'use strict';
/**
 * A person's decision stands over the AI editor's. The sweep and a person's review queue both take the oldest held
 * pages first, so a person can approve or reject a page while the AI editor's run on it is still open; its late
 * verdict must not become the revision's latest review (the index gate reads the latest), or a person's approval is
 * held again and a person's rejection is indexed. All source and AI calls are stubs.
 *
 *   node test/ai-editor-person-decision.test.js
 */
const assert = require('node:assert/strict');
const H = require('./helpers');
const { seed } = require('../server/wiki/seed');
const { createAiEditor } = require('../server/wiki/ai-editor');

(async () => {
    const h = await H.boot();
    try {
        const staff = { kind: 'user', subject: H.subject(), staff: true };
        const source = async () => ({ ok: true, text: async () => 'Fictional README text.' });
        const cases = [
            { person: 'approved', ai: 'rejected', indexable: true },
            { person: 'rejected', ai: 'approved', indexable: false },
        ];
        for (const c of cases) {
            const slug = `person-first-${c.person}`;
            await seed(h.svc, {
                space: { slug, name: 'Person first' },
                pages: [{
                    title: `Person ${c.person}`, body: `Revision 1: ${H.LONG}`,
                    citations: [{
                        url: 'https://github.com/OpenVibers/Fixture/blob/01234567/README.md',
                        retrievedAt: '2026-12-15T00:00:00Z', quote: 'A fictional public README for the isolated review test.',
                    }],
                }],
            }, { log: H.quiet });
            const page = (await h.svc.aiEditorQueue({ limit: 100 })).find((x) => x.space.slug === slug).page;
            const svc = { ...h.svc, aiEditorQueue: async () => (await h.svc.aiEditorQueue({ limit: 100 })).filter((x) => x.page.id === page.id) };
            let asked = 0;
            const run = async () => {
                asked += 1;
                // The person decides while the AI editor's run is open.
                await h.svc.reviewRevision(slug, page.slug, 1, { decision: c.person }, staff);
                return c.ai === 'approved'
                    ? { synthetic: false, output: { decision: 'approved', problems: [] } }
                    : { synthetic: false, output: { decision: 'rejected', problems: [{ text: 'A claim the sources do not make.' }] } };
            };
            const editor = createAiEditor({ svc, platform: { ai: { configured: true, run } }, fetchImpl: source, log: H.quiet });
            assert.equal(await editor.sweep({ limit: 1 }), 0, `${c.person}: the late verdict is not counted`);
            assert.equal(asked, 1);
            const history = await h.stores.reviews.history(page.id);
            assert.deepEqual(history.map((r) => [r.reviewerKind, r.decision]), [['person', c.person]], `${c.person}: only the person's review is recorded`);
            const json = await H.req(h, 'GET', `/w/${slug}/${page.slug}.json`);
            assert.equal(json.status, 200, json.text);
            assert.equal(json.json.indexability.indexable, c.indexable, `${c.person}: the person's decision decides the index`);
            // Nothing is left due: the next sweep asks nothing.
            assert.equal(await editor.sweep({ limit: 1 }), 0);
            assert.equal(asked, 1, `${c.person}: the AI editor does not ask again`);
        }
        // The same over HTTP: the AI editor principal's review route (wiki.review.ai_editor) after a person decided is
        // refused and writes nothing, so the person's decision still decides the index.
        const aiToken = H.serviceToken({ client: 'orchestrator', sub: 'svc:orchestrator', cap: ['wiki.review.ai_editor'] });
        for (const c of cases) {
            const slug = `person-first-http-${c.person}`;
            await seed(h.svc, {
                space: { slug, name: 'Person first over HTTP' },
                pages: [{
                    title: `Person over HTTP ${c.person}`, body: `Revision 1: ${H.LONG}`,
                    citations: [{
                        url: 'https://github.com/OpenVibers/Fixture/blob/01234567/README.md',
                        retrievedAt: '2026-12-15T00:00:00Z', quote: 'A fictional public README for the isolated review test.',
                    }],
                }],
            }, { log: H.quiet });
            const page = (await h.svc.aiEditorQueue({ limit: 100 })).find((x) => x.space.slug === slug).page;
            await h.svc.reviewRevision(slug, page.slug, 1, { decision: c.person }, staff);
            const r = await H.req(h, 'POST', `/api/v1/pages/${page.id}/revisions/1/review`, { token: aiToken, body: { decision: c.ai } });
            assert.equal(r.status, 409, r.text);
            assert.equal(r.json.code, 'review.person_decided');
            const history = await h.stores.reviews.history(page.id);
            assert.deepEqual(history.map((x) => [x.reviewerKind, x.decision]), [['person', c.person]], `HTTP ${c.person}: only the person's review is recorded`);
            const json = await H.req(h, 'GET', `/w/${slug}/${page.slug}.json`);
            assert.equal(json.json.indexability.indexable, c.indexable, `HTTP ${c.person}: the person's decision decides the index`);
        }
        console.log('ai-editor-person-decision: a person\'s decision stands over a late AI editor verdict');
    } finally { await h.stop(); }
})().catch((e) => { console.error(e); process.exit(1); });
