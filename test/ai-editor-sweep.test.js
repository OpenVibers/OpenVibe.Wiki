'use strict';
// Transient failures and synthetic runs never approve content; a stale worker cannot save a verdict.
const assert = require('assert');
const { createAiEditor, paragraphsOf, ownFile } = require('../server/wiki/ai-editor');
(async () => {
    const markdown = '# Title\n\n| a | 42 |\n\n![caption](picture)';
    assert.strictEqual(paragraphsOf(markdown).map((p) => p.text).join(''), markdown);
    assert.throws(() => paragraphsOf('x'.repeat(240001)), /complete text/);
    assert.strictEqual(await ownFile('https://example.com/file.md', () => { throw new Error('must not fetch'); }), null);
    const x = { page: { id: 'page-one', published_revision: 1 }, rev: { content: 'A complete text.', fields: { title: 'Title' }, meta: { authorship: { workflow: { model: 'writer' } } } }, citations: [{ url: 'https://example.com/source' }], previousClaim: null, repairs: 1 };
    let state = 'stub', current = true, saved = 0, deferred = 0;
    const svc = {
        aiEditorQueue: async () => [x], claimAiEditorReview: async () => ({ spent: 0, failures: 0 }),
        aiEditorReviewIsCurrent: async () => current,
        recordAiEditorReview: async () => { saved++; return current; },
        deferAiEditorReview: async () => { deferred++; },
    };
    const ai = { configured: true, run: async () => {
        if (state === 'down') throw Object.assign(new Error('temporarily down'), { code: 'ai.unavailable' });
        if (state === 'stub') return { synthetic: true, output: { decision: 'approved' } };
        throw new Error('a stale claim must not call the reader');
    } };
    const editor = createAiEditor({ svc, platform: { ai }, log: { warn() {} } });
    assert.strictEqual(await editor.sweep(), 0);
    assert.strictEqual(saved, 0, 'a synthetic approval is not evidence');
    state = 'down';
    assert.strictEqual(await editor.sweep(), 0);
    assert.strictEqual(saved, 0, 'an outage is not a verdict');
    assert.strictEqual(deferred, 2);
    current = false; state = 'stale';
    assert.strictEqual(await editor.reviewOne(x, 0, 'old-worker'), null);
    assert.strictEqual(saved, 0);
    console.log('AI sweep keeps synthetic, unavailable and stale runs out of search');
})().catch((e) => { console.error(e); process.exit(1); });
