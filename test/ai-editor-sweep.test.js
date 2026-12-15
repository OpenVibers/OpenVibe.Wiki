'use strict';
/**
 * The AI editor's sweep (server/wiki/ai-editor.js, 12-15: AI-written pages were noindex and nothing reviewed them). On
 * the seeded OpenVibe wiki: the queue holds the AI-imported pages nobody decided on; an approval from
 * publishing.review_cited is recorded as an ai_editor review under svc:wiki.ai-editor and indexes the page with its
 * label; a rejection keeps it noindex; a page whose citations carry no quote is rejected without asking the model; the
 * stub provider's verdict and a page decided once are never recorded again; a policy refusal is final.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const H = require('./helpers');
const { seed } = require('../server/wiki/seed');
const { createAiEditor, paragraphsOf } = require('../server/wiki/ai-editor');

const data = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'seeds', 'openvibe.json'), 'utf8'));

(async () => {
    const h = await H.boot({ env: { WIKI_GATE_MIN_WORDS: '80' } });
    try {
        await seed(h.svc, data, { log: H.quiet });

        // Prose only: headings, the infobox table and pictures are left out, links read as their words.
        assert.deepStrictEqual(paragraphsOf('# Title\n\n| a | b |\n|---|---|\n\nA paragraph about [OpenVibe](https://openvibe.network) that is long enough.\n\n![x](y)'),
            [{ text: 'A paragraph about OpenVibe that is long enough.', citations: [] }]);

        const queue = await h.svc.aiEditorQueue({ limit: 100 });
        assert.ok(queue.length >= 3, `AI-imported pages wait (${queue.length})`);

        const calls = [];
        let verdict = 'approved';
        const platform = { ai: { configured: true, run: async (workflow, input, opts) => {
            calls.push({ workflow, input, opts });
            if (verdict === 'refuse') throw Object.assign(new Error('refused'), { code: 'policy.refused' });
            if (verdict === 'stub') return { output: { decision: 'approved', problems: [] }, synthetic: true };
            return { output: verdict === 'approved' ? { decision: 'approved', problems: [], note: 'Every paragraph says what its sources say.' }
                : { decision: 'rejected', problems: [{ text: 'A claim the sources do not make.', citations: [0] }], note: 'One claim goes beyond its sources.' }, synthetic: false };
        } } };
        const editor = createAiEditor({ svc: h.svc, platform, log: H.quiet });

        // Approved: recorded as the AI editor's review, the page indexed and labelled.
        const first = queue[0];
        assert.strictEqual(await editor.reviewOne(first), 'approved');
        const call = calls[0];
        assert.strictEqual(call.workflow, 'publishing.review_cited');
        assert.deepStrictEqual([call.input.site, call.input.kind], ['OpenVibe.Wiki', 'wiki page']);
        assert.ok(call.input.paragraphs.length && call.input.sources.some((s) => s.content), 'paragraphs and quoted sources go with it');
        assert.strictEqual(call.opts.idempotencyKey, `wiki.ai-editor:${first.page.id}:${first.page.published_revision}`);
        const hist = await h.stores.reviews.history(first.page.id);
        assert.deepStrictEqual([hist[0].reviewerKind, hist[0].reviewer, hist[0].decision], ['ai_editor', 'svc:wiki.ai-editor', 'approved']);
        const html = await H.req(h, 'GET', `/w/${first.space.slug}/${first.page.slug}`);
        assert.ok(html.text.includes('<meta name="robots" content="index, follow">'), 'indexed once approved');
        assert.ok(html.text.includes("Checked by OpenVibe's AI editor"));

        // Rejected: recorded, still noindex.
        verdict = 'rejected';
        assert.strictEqual(await editor.reviewOne(queue[1]), 'rejected');
        assert.ok((await H.req(h, 'GET', `/w/${queue[1].space.slug}/${queue[1].page.slug}`)).text.includes('noindex'));

        // No quoted source: rejected without asking the model.
        const n = calls.length;
        assert.strictEqual(await editor.reviewOne({ ...queue[2], citations: queue[2].citations.map((c) => ({ ...c, quote: null })) }), 'rejected');
        assert.strictEqual(calls.length, n, 'the model was not asked');

        // Decided pages leave the queue; the stub provider's verdict is never recorded; a refusal is final.
        const left = await h.svc.aiEditorQueue({ limit: 100 });
        assert.ok(![queue[0], queue[1], queue[2]].some((x) => left.some((y) => y.page.id === x.page.id)), 'decided pages leave the queue');
        if (left.length) {
            verdict = 'stub';
            assert.strictEqual(await editor.reviewOne(left[0]), null);
            assert.strictEqual((await h.stores.reviews.history(left[0].page.id)).length, 0, 'a stub verdict is not recorded');
            verdict = 'refuse';
            assert.strictEqual(await editor.reviewOne(left[0]), 'rejected', 'a refusal is final');
        }

        // The sweep takes the oldest waiting pages, a few a tick.
        verdict = 'approved';
        const before = calls.length;
        const done = await editor.sweep({ limit: 2 });
        assert.ok(done <= 2 && calls.length - before <= 2, `two at most a tick (${done})`);
        console.log('ai-editor-sweep: approved pages are indexed and labelled, rejected ones stay out, nothing is decided twice');
    } finally { await h.stop(); }
})().catch((err) => { console.error(err); process.exit(1); });
