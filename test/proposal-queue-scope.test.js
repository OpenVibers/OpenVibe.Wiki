'use strict';
/**
 * Plan 235: the AI proposal queue says what it is. The wiki's "proposals wait" notice and /s/:space/proposals tell an
 * editor that the list belongs to this wiki, that only its editors see it, that it is separate from Network Review, and
 * that nothing publishes until a person approves it. Readers and viewers see neither the notice nor the list, and a
 * pending proposal stays unpublished.
 */
const assert = require('assert');
const H = require('./helpers');

const text = (s) => s.replace(/&#39;|&#x27;|&apos;/g, "'").replace(/\s+/g, ' ');

(async () => {
    const h = await H.boot();
    const owner = H.subject(), editor = H.subject(), viewer = H.subject();
    const tok = (sub) => H.userToken({ subject: sub });
    try {
        let r = await H.req(h, 'POST', '/api/v1/spaces', { token: tok(owner), body: { name: 'Garden', slug: 'garden', visibility: 'public' } });
        assert.strictEqual(r.status, 201, r.text);
        assert.strictEqual((await H.req(h, 'PUT', `/api/v1/spaces/garden/roles/${editor}`, { token: tok(owner), body: { role: 'editor' } })).status, 200);
        assert.strictEqual((await H.req(h, 'PUT', `/api/v1/spaces/garden/roles/${viewer}`, { token: tok(owner), body: { role: 'viewer' } })).status, 200);
        r = await H.req(h, 'POST', '/api/v1/spaces/garden/pages', { token: tok(editor), body: { title: 'Tomatoes', body: H.LONG } });
        assert.strictEqual(r.status, 201, r.text);
        const pageId = r.json.page.id;
        assert.strictEqual((await H.req(h, 'POST', `/api/v1/pages/${pageId}/publish`, { token: tok(editor), body: {} })).status, 200);

        // An editor with nothing waiting sees no notice.
        let page = await H.req(h, 'GET', '/s/garden', { cookie: H.cookieFor(tok(editor)) });
        assert.ok(!page.text.includes('data-proposals-wait'), 'no notice without proposals');

        const ai = H.serviceToken({ client: 'ai', cap: ['wiki.revision.propose', 'wiki.page.read'] });
        r = await H.req(h, 'POST', '/api/v1/proposals', { token: ai, body: { space: 'garden', page_id: pageId, body: `${H.LONG} Proposed by a workflow.`, workflow: { id: 'wiki.generate_page', run_id: 'run_01', version: 1 } } });
        assert.strictEqual(r.status, 201, r.text);

        // The editor's notice: one proposal, local to this wiki, editors only, apart from Network Review, approval first.
        page = await H.req(h, 'GET', '/s/garden', { cookie: H.cookieFor(tok(editor)) });
        assert.strictEqual(page.status, 200);
        const n = (page.text.match(/<p class="wk-notice wk-info" role="status" data-proposals-wait>([\s\S]*?)<\/p>/) || [])[1];
        assert.ok(n, 'the notice is one status paragraph, not a paragraph inside a paragraph');
        const notice = text(n);
        assert.ok(notice.includes('1 AI proposal waits for review.'), notice);
        assert.ok(notice.includes('None is published until a person approves it.'), notice);
        assert.ok(notice.includes("This list belongs to this wiki, and only its editors see it."), notice);
        assert.ok(notice.includes('It is separate from Network Review'), notice);
        assert.ok(/class="ovk-btn[^"]*"[^>]*href="\/s\/garden\/proposals"/.test(n), 'Review them is a kit button (a 44 px target)');

        // The proposals page says the same.
        const list = await H.req(h, 'GET', '/s/garden/proposals', { cookie: H.cookieFor(tok(editor)) });
        assert.strictEqual(list.status, 200);
        const body = text(list.text);
        assert.ok(body.includes('Nothing they write is published until a person approves it here.'), 'approval first');
        assert.ok(/data-proposals-scope>This list belongs to this wiki, and only its editors see it\. It is separate from Network Review/.test(body), 'local and separate');
        assert.ok(body.includes('Approve and publish') && body.includes('Reject'), 'the decision is made here');

        // A viewer and a reader see no notice, and the list is refused to them.
        for (const cookie of [H.cookieFor(tok(viewer)), undefined]) {
            const p = await H.req(h, 'GET', '/s/garden', { cookie });
            assert.strictEqual(p.status, 200);
            assert.ok(!p.text.includes('data-proposals-wait') && !p.text.includes('Network Review'), 'no notice for a non-editor');
            const q = await H.req(h, 'GET', '/s/garden/proposals', { cookie });
            assert.notStrictEqual(q.status, 200, 'the list is for editors only');
            assert.ok(!q.text.includes('Proposed by a workflow'));
        }

        // Still unpublished until someone approves it.
        assert.ok(!(await H.req(h, 'GET', '/w/garden/tomatoes')).text.includes('Proposed by a workflow'));
        console.log('proposal queue scope ok');
    } finally {
        await h.stop();
    }
})().catch((err) => { console.error(err); process.exit(1); });
