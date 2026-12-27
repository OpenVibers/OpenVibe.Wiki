'use strict';
// The lease covers only the current, public, published revision. All AI calls are stubs. OpenVibe.AI reads the cited
// sources itself, so Wiki fetches none (there is no source-reading window between the claim and the run any more).
const assert = require('node:assert/strict');
const H = require('./helpers');
const { seed } = require('../server/wiki/seed');
const { createAiEditor } = require('../server/wiki/ai-editor');

(async () => {
    const h = await H.boot();
    try {
        const published = (title, revision) => ({
            space: { slug: 'editor-fixtures', name: 'Editor fixtures' },
            pages: [{
                title, body: `${title}. Revision ${revision}: ${H.LONG}`,   // distinct per page: an exact copy is held as a duplicate
                citations: [{
                    url: 'https://github.com/OpenVibers/Fixture/blob/01234567/README.md',
                    retrievedAt: '2026-12-15T00:00:00Z', quote: 'A fictional public README for the isolated review test.',
                }],
            }],
        });

        for (const phase of ['queued', 'result', 'third failure', 'retry snapshot']) {
            const title = 'Transition ' + phase;
            await seed(h.svc, published(title, 1), { log: H.quiet });
            const page = (await h.svc.aiEditorQueue()).find((x) => x.page.title === title).page;
            const change = async () => {
                await seed(h.svc, published(title, 2), { revise: true, log: H.quiet });
                assert.equal((await h.svc.pageById(page.id)).published_revision, 2);
            };
            const calls = [];
            if (phase === 'third failure' || phase === 'retry snapshot') {
                const claim = await h.svc.claimAiEditorReview(page.id, 1, null, 'fixture-r1');
                assert.equal(claim.failures, 0);
                await h.svc.deferAiEditorReview(page.id, 1, 'fixture-r1', 2, phase === 'retry snapshot' ? 60_000 : 0);
            }
            const inScope = async () => H.withWriter((await h.svc.aiEditorQueue({ limit: 100 })).filter((x) => x.page.id === page.id));
            const svc = { ...h.svc, aiEditorQueue: inScope };
            const run = async (input, opts) => {
                calls.push({ prose: input.paragraphs[0].text, key: opts.idempotencyKey });
                if (phase === 'result' || phase === 'third failure') await change();
                if (phase === 'third failure') throw Object.assign(new Error('stub invalid output'), { code: 'output.invalid' });
                return { synthetic: false, output: H.automaticPass(input) };
            };
            const source = async (url) => { throw new Error(`Wiki must not fetch ${url}: OpenVibe.AI reads the sources`); };
            const editor = (service, ask, fetchImpl = source) => createAiEditor({
                svc: service, platform: { ai: { configured: true, run: (_name, input, opts) => ask(input, opts) } },
                fetchImpl, log: H.quiet,
            });

            if (phase === 'queued') {
                svc.aiEditorQueue = async () => {
                    const rows = await inScope();
                    await change();
                    return rows;
                };
            }
            const first = editor(svc, run);
            if (phase === 'retry snapshot') {
                // Arrange an ordinary publish between reading retry generations and listing pages.
                const prepare = h.db.prepare;
                let crossed = false;
                h.db.prepare = function (query, ...params) {
                    const statement = prepare.call(this, query, ...params);
                    if (!query.includes('SELECT r.* FROM wiki_ai_editor_retries')) return statement;
                    return { ...statement, async all(...args) {
                        const rows = await statement.all(...args);
                        if (!crossed) { crossed = true; await change(); }
                        return rows;
                    } };
                };
                try {
                    assert.equal(await first.sweep({ limit: 1 }), 1, 'the previous revision’s cooldown must not delay the newly published page');
                } finally { h.db.prepare = prepare; }
                assert.equal(crossed, true);
                assert.equal(calls.length, 1);
                assert.match(calls[0].prose, /Revision 2:/);
                assert.doesNotMatch(calls[0].key, /:r\d+$/);
                continue;
            }
            assert.equal(await first.sweep({ limit: 1 }), 0, phase + ': never count a stale verdict');
            assert.equal(calls.length, phase === 'result' || phase === 'third failure' ? 1 : 0, phase + ': only an already-started AI call may finish');
            assert.equal((await h.stores.reviews.history(page.id)).length, 0, phase + ': no historical decision was appended');
            if (phase === 'queued') assert.ok(!await h.db.prepare('SELECT 1 FROM wiki_ai_editor_retries WHERE page_id = ? AND revision = 1').get(page.id));
            const fresh = editor({ ...h.svc, aiEditorQueue: inScope }, async (input, opts) => {
                assert.match(input.paragraphs[0].text, /Revision 2:/);
                assert.doesNotMatch(opts.idempotencyKey, /:r\d+$/, 'revision 2 starts at its own first attempt');
                return { synthetic: false, output: H.automaticPass(input) };
            });
            assert.equal(await fresh.sweep({ limit: 1 }), 1, phase + ': the new revision remains eligible');
            const history = await h.stores.reviews.history(page.id);
            assert.deepEqual(history.map(({ revision, decision }) => [revision, decision]), [[2, 'approved']]);
        }
        console.log('ai-editor-current-revision: publication races never claim, send or record an obsolete revision');
    } finally { await h.stop(); }
})().catch((e) => { console.error(e); process.exit(1); });
