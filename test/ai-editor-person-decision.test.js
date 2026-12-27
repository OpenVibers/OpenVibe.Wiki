'use strict';
/**
 * A person's "needs changes" stands over the automatic check; a person's approval is no automatic evidence. A person can
 * decide while the check's run is still open. After a rejection the late automatic verdict must not become the
 * revision's latest review (the index gate reads the latest), or a page a person rejected is indexed. After an
 * approval the check still decides: a failing one is recorded and keeps the page out of search, a passing one indexes
 * it. All AI calls are stubs.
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
            { person: 'approved', ai: 'rejected', counted: 1, recorded: [['person', 'approved'], ['ai_editor', 'rejected']], indexable: false },
            { person: 'approved', ai: 'approved', counted: 1, recorded: [['person', 'approved'], ['ai_editor', 'approved']], indexable: true },
            { person: 'rejected', ai: 'approved', counted: 0, recorded: [['person', 'rejected']], indexable: false },
        ];
        for (const c of cases) {
            const slug = `person-first-${c.person}-${c.ai}`;
            await seed(h.svc, {
                space: { slug, name: 'Person first' },
                pages: [{
                    title: `Person ${c.person} ${c.ai}`, body: `Revision 1 (${c.person}, ${c.ai}): ${H.LONG}`,
                    citations: [{
                        url: 'https://github.com/OpenVibers/Fixture/blob/01234567/README.md',
                        retrievedAt: '2026-12-15T00:00:00Z', quote: 'A fictional public README for the isolated review test.',
                    }],
                }],
            }, { log: H.quiet });
            const page = (await h.svc.aiEditorQueue({ limit: 100 })).find((x) => x.space.slug === slug).page;
            const svc = { ...h.svc, aiEditorQueue: async () => H.withWriter((await h.svc.aiEditorQueue({ limit: 100 })).filter((x) => x.page.id === page.id)) };
            let asked = 0;
            const run = async (workflow, input) => {
                // The one repair a failing check allows: refused here, so the failure is the verdict.
                if (workflow === 'publishing.repair_cited') throw Object.assign(new Error('stub repair refused'), { code: 'publication.unsupported' });
                asked += 1;
                // The person decides while the AI editor's run is open.
                await h.svc.reviewRevision(slug, page.slug, 1, { decision: c.person }, staff);
                return c.ai === 'approved'
                    ? { synthetic: false, output: H.automaticPass(input) }
                    : { synthetic: false, output: { decision: 'rejected', problems: [{ text: 'A claim the sources do not make.' }] } };
            };
            const editor = createAiEditor({ svc, platform: { ai: { configured: true, run } }, fetchImpl: source, log: H.quiet });
            const label = `${c.person}, then ${c.ai}`;
            assert.equal(await editor.sweep({ limit: 1 }), c.counted, `${label}: a late verdict counts only when no person rejected`);
            assert.equal(asked, 1);
            const history = await h.stores.reviews.history(page.id);
            assert.deepEqual(history.map((r) => [r.reviewerKind, r.decision]), c.recorded, `${label}: what is recorded`);
            const json = await H.req(h, 'GET', `/w/${slug}/${page.slug}.json`);
            assert.equal(json.status, 200, json.text);
            assert.equal(json.json.indexability.indexable, c.indexable, `${label}: a person's rejection or a failed check holds; only a passing check indexes`);
            if (c.counted === 0) assert.ok(!await h.db.prepare('SELECT 1 FROM wiki_ai_editor_retries WHERE page_id = ? AND expires_at IS NOT NULL').get(page.id), `${label}: no automatic expiry over a person's decision`);
            // Nothing is left due: the next sweep asks nothing.
            assert.equal(await editor.sweep({ limit: 1 }), 0);
            assert.equal(asked, 1, `${label}: the AI editor does not ask again`);
        }
        // Over HTTP: the AI editor principal's review route (wiki.review.ai_editor) after a person decided is refused and
        // writes nothing. Neither the person's approval nor a bare verdict over HTTP is automatic evidence: both stay out
        // of search until the automatic check passes.
        const aiToken = H.serviceToken({ client: 'orchestrator', sub: 'svc:orchestrator', cap: ['wiki.review.ai_editor'] });
        for (const c of [{ person: 'approved', ai: 'rejected', indexable: false }, { person: 'rejected', ai: 'approved', indexable: false }]) {
            const slug = `person-first-http-${c.person}`;
            await seed(h.svc, {
                space: { slug, name: 'Person first over HTTP' },
                pages: [{
                    title: `Person over HTTP ${c.person}`, body: `Revision 1 over HTTP (${c.person}): ${H.LONG}`,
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
            assert.equal(json.json.indexability.indexable, c.indexable, `HTTP ${c.person}: no automatic evidence, no index`);
        }
        console.log('ai-editor-person-decision: a person\'s rejection stands over a late automatic verdict; an approval does not replace the check');
    } finally { await h.stop(); }
})().catch((e) => { console.error(e); process.exit(1); });
