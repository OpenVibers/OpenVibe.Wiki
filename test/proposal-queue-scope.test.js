'use strict';
/**
 * Plan 235: the AI proposal queue says what it is. The wiki's "proposals wait" notice and /s/:space/proposals tell an
 * editor that the list belongs to this wiki, that only its editors see it, that it is separate from Network Review, and
 * that nothing publishes until a person approves it. Readers and viewers see neither the notice nor the list, and a
 * pending proposal stays unpublished. A draft shared with a person or by its link opens for them below any AI
 * proposal nobody approved: they read what its author shared, never the queue's text.
 */
const assert = require('assert');
const H = require('./helpers');

const text = (s) => s.replace(/&#39;|&#x27;|&apos;/g, "'").replace(/\s+/g, ' ');

(async () => {
    const people = new Map();
    /** Network's identity lookup for the Share sheet's people list, without a socket. */
    const fetchImpl = async (url, opts = {}) => {
        const u = new URL(String(url));
        const json = (status, body) => ({ ok: status < 400, status, json: async () => body });
        if (u.pathname === '/oauth/token') return json(200, { access_token: 'stub-token', token_type: 'Bearer', expires_in: 300 });
        if (u.pathname === '/internal/identity/resolve-batch') {
            const results = {};
            for (const id of JSON.parse(opts.body || '{}').subject_ids || []) results[id] = people.get(id) || null;
            return json(200, { results });
        }
        if (u.pathname === '/internal/notifications/push') return json(202, { queued: true });
        throw new Error(`unexpected outbound fetch ${url}`);
    };
    const h = await H.boot({ env: { OV_NETWORK_INTERNAL_URL: 'https://network.test', OV_OAUTH_CLIENT_SECRET: 'shh' }, fetch: fetchImpl });
    const owner = H.subject(), editor = H.subject(), viewer = H.subject(), friend = H.subject();
    for (const [sub, username] of [[owner, 'owner'], [friend, 'friend']]) people.set(sub, { subject: { type: 'user', id: sub }, username, display_name: username, avatar_url: null, banned: false });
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

        // A draft shared with a friend (no role in the wiki) or by its link: the AI proposal filed on top of it stays
        // in the editors' queue. The reader opens the author's revision, not the proposal; ?rev, history and diff agree.
        for (const audience of ['people', 'link']) {
            r = await H.req(h, 'POST', '/api/v1/spaces/garden/pages', { token: tok(owner), body: { title: `Shared ${audience}`, body: `${H.LONG} Written by its author.`, visibility: 'public' } });
            assert.strictEqual(r.status, 201, r.text);
            const draft = r.json.page;
            const share = audience === 'people' ? { audience, members: [{ subject: { type: 'user', id: friend }, role: 'viewer' }] } : { audience };
            r = await H.req(h, 'PUT', `/api/v1/page/${draft.id}/share`, { token: tok(owner), headers: { 'x-requested-with': 'ov-share' }, body: share });
            assert.strictEqual(r.status, 200, r.text);
            const reader = audience === 'people' ? { token: tok(friend) } : {};
            const url = `/w/garden/${draft.slug}`;
            assert.ok((await H.req(h, 'GET', url, reader)).text.includes('Written by its author.'), `${audience}: the shared draft opens`);

            const filed = async (marker) => {
                const out = await H.req(h, 'POST', '/api/v1/proposals', { token: ai, body: { space: 'garden', page_id: draft.id, body: `${H.LONG} ${marker}`, workflow: { id: 'wiki.generate_page', run_id: `run_${marker}`, version: 1 } } });
                assert.strictEqual(out.status, 201, out.text);
                return out.json;
            };
            const pending = await filed('PENDING-AI-TEXT');
            const n = pending.revision.number;

            const shown = await H.req(h, 'GET', url, reader);
            assert.strictEqual(shown.status, 200, `${audience}: the draft still opens while a proposal waits`);
            assert.ok(shown.text.includes('Written by its author.'), `${audience}: the author's revision`);
            assert.ok(!shown.text.includes('PENDING-AI-TEXT'), `${audience}: never the pending proposal`);
            const api = await H.req(h, 'GET', `/api/v1/pages/${draft.id}`, reader);
            assert.ok(!api.text.includes('PENDING-AI-TEXT'), `${audience}: nor through the API (${api.status})`);
            if (api.status === 200) assert.strictEqual(api.json.revision.number, n - 1, `${audience}: the API answers the author's revision`);
            assert.strictEqual((await H.req(h, 'GET', `${url}?rev=${n}`, reader)).status, 404, `${audience}: ?rev of the proposal`);
            assert.notStrictEqual((await H.req(h, 'GET', `/api/v1/pages/${draft.id}/revisions/${n}`, reader)).status, 200, `${audience}: the proposal revision by number`);
            assert.strictEqual((await H.req(h, 'GET', `${url}/diff/${n - 1}/${n}`, reader)).status, 404, `${audience}: the diff to the proposal`);
            const hist = await H.req(h, 'GET', `${url}/history`, reader);
            assert.ok(!new RegExp(`\\?rev=${n}\\b`).test(hist.text), `${audience}: the history does not list the proposal`);

            // An editor still opens the head, the proposal, to decide it.
            assert.ok((await H.req(h, 'GET', url, { cookie: H.cookieFor(tok(editor)) })).text.includes('PENDING-AI-TEXT'), 'the editor sees the proposal');

            // Rejected: still hidden. Approved (without publishing the draft): the reader now opens it.
            const rejected = await filed('REJECTED-AI-TEXT');
            assert.strictEqual((await H.req(h, 'POST', `/api/v1/proposals/${rejected.proposal.id}/review`, { token: tok(editor), body: { decision: 'rejected' } })).status, 200);
            assert.ok(!(await H.req(h, 'GET', url, reader)).text.includes('REJECTED-AI-TEXT'), `${audience}: a rejected proposal stays hidden`);
            assert.strictEqual((await H.req(h, 'POST', `/api/v1/proposals/${pending.proposal.id}/review`, { token: tok(editor), body: { decision: 'approved', publish: false } })).status, 200);
            assert.ok((await H.req(h, 'GET', url, reader)).text.includes('PENDING-AI-TEXT'), `${audience}: once approved, the reader opens it`);
            assert.strictEqual((await H.req(h, 'GET', `${url}?rev=${n}`, reader)).status, 200, `${audience}: and ?rev of it`);
        }
        console.log('proposal queue scope ok');
    } finally {
        await h.stop();
    }
})().catch((err) => { console.error(err); process.exit(1); });
