'use strict';
/**
 * The AI editor's lease is checked where it matters: after the service token is in hand, right before the run is
 * created at OpenVibe.AI, and when a worker defers. A publish, an unpublish, a privacy change or an expired lease
 * while the token is fetched sends nothing; an expired worker's late failure does not move the retry state.
 * The platform's real AI client runs against a stub fetch and a stub token client; the clock is injected.
 *
 *   node test/ai-editor-dispatch-lease.test.js
 */
const assert = require('node:assert/strict');
const H = require('./helpers');
const { seed, SYSTEM } = require('../server/wiki/seed');
const { createAiEditor } = require('../server/wiki/ai-editor');

const AI = 'http://ai.test';
// The claim covers the independent check and one repair: fifteen minutes. A minute past it, the lease is gone.
const LEASE_GONE = 16 * 60_000;

(async () => {
    let clock = Date.parse('2026-12-15T12:00:00Z');
    let onToken = null;   // runs while the service token is fetched
    let onRun = null;     // answers the run's creation
    const posts = [];
    const tokens = {
        getToken: async () => 'stub-token',
        authHeaders: async () => { if (onToken) { const f = onToken; onToken = null; await f(); } return { Authorization: 'Bearer stub-token' }; },
        invalidate() {},
    };
    const json = (status, body) => ({ status, ok: status < 300, headers: new Headers(), json: async () => body });
    const fetch = async (url, init = {}) => {
        if (String(url).startsWith(`${AI}/api/v1/runs`) && init.method === 'POST') {
            const body = JSON.parse(init.body);
            posts.push({ prose: body.input.paragraphs[0].text, key: init.headers['Idempotency-Key'] });
            return onRun ? onRun() : json(201, { run: { id: 'run_1', status: 'succeeded', output: H.automaticPass(body.input) } });
        }
        throw new Error(`unexpected outbound fetch ${url}`);
    };
    const h = await H.boot({ env: { OV_AI_INTERNAL_URL: AI }, now: () => clock, tokens, fetch });
    try {
        assert.equal(h.platform.ai.configured, true);
        const source = async () => ({ ok: true, text: async () => 'Fictional README text.' });
        const fixture = (slug, title, revision) => ({
            space: { slug, name: 'Lease fixtures' },
            pages: [{
                title, body: `Revision ${revision}: ${title}. ${H.LONG}`,   // distinct per page: an exact copy is held as a duplicate
                citations: [{
                    url: 'https://github.com/OpenVibers/Fixture/blob/01234567/README.md',
                    retrievedAt: '2026-12-15T00:00:00Z', quote: 'A fictional public README for the isolated lease test.',
                }],
            }],
        });
        const retryRow = (id, revision) => h.db.prepare('SELECT failures, not_before, claim_id FROM wiki_ai_editor_retries WHERE page_id = ? AND revision = ?').get(id, revision);

        // 1 and 2: the state changes between the last check and the POST, while the token is fetched.
        const changes = {
            publish: async (page, slug, title) => { await seed(h.svc, fixture(slug, title, 2), { revise: true, log: H.quiet }); assert.equal((await h.svc.pageById(page.id)).published_revision, 2); },
            unpublish: async (page) => { await h.svc.unpublish(page.id, SYSTEM); },
            'private page': async (page) => { await h.svc.setPageVisibility(page.id, { visibility: 'private' }, SYSTEM); },
            'private space': async (page, slug) => { await h.svc.updateSpace(slug, { visibility: 'private' }, SYSTEM); },
            'lease expired': async () => { clock += LEASE_GONE; },
        };
        let k = 0;
        for (const [phase, change] of Object.entries(changes)) {
            k += 1;
            const slug = `lease-fixtures-${k}`;
            const title = `Lease ${phase}`;
            await seed(h.svc, fixture(slug, title, 1), { log: H.quiet });
            const page = (await h.svc.aiEditorQueue({ limit: 100 })).find((x) => x.page.title === title).page;
            const svc = { ...h.svc, aiEditorQueue: async () => H.withWriter((await h.svc.aiEditorQueue({ limit: 100 })).filter((x) => x.page.id === page.id)) };
            const editor = createAiEditor({ svc, platform: h.platform, fetchImpl: source, log: H.quiet });
            posts.length = 0;
            let changed = false;
            onToken = async () => { changed = true; await change(page, slug, title); };
            assert.equal(await editor.sweep({ limit: 1 }), 0, `${phase}: nothing is counted`);
            assert.equal(changed, true, `${phase}: the change landed during token acquisition`);
            assert.deepEqual(posts, [], `${phase}: the obsolete revision is never sent to OpenVibe.AI`);
            assert.equal((await h.stores.reviews.history(page.id)).length, 0, `${phase}: no verdict`);
            const row = await retryRow(page.id, 1);
            assert.equal(row && row.failures, 0, `${phase}: no attempt is used`);
            if (phase === 'publish') {
                const fresh = createAiEditor({ svc, platform: h.platform, fetchImpl: source, log: H.quiet });
                assert.equal(await fresh.sweep({ limit: 1 }), 1, 'the new revision is reviewed');
                assert.equal(posts.length, 1);
                assert.match(posts[0].prose, /^Revision 2:/);
                assert.doesNotMatch(posts[0].key, /:r\d+$/);
                assert.deepEqual((await h.stores.reviews.history(page.id)).map(({ revision, decision }) => [revision, decision]), [[2, 'approved']]);
            }
            if (phase === 'lease expired') {
                // The replacement takes the same revision at its first try once the stale claim is gone.
                const fresh = createAiEditor({ svc, platform: h.platform, fetchImpl: source, log: H.quiet });
                assert.equal(await fresh.sweep({ limit: 1 }), 1, 'a replacement reviews it');
                assert.equal(posts.length, 1);
                assert.match(posts[0].prose, /^Revision 1:/);
                assert.doesNotMatch(posts[0].key, /:r\d+$/);
            }
        }

        // 3: an expired worker cannot advance the retry state before its replacement claims.
        k += 1;
        const slug = `lease-fixtures-${k}`;
        await seed(h.svc, fixture(slug, 'Lease late failure', 1), { log: H.quiet });
        const page = (await h.svc.aiEditorQueue({ limit: 100 })).find((x) => x.page.title === 'Lease late failure').page;
        const claim = await h.svc.claimAiEditorReview(page.id, 1, null, 'expired');
        assert.equal(claim.failures, 0);
        clock += LEASE_GONE;
        const lapsed = await h.svc.deferAiEditorReview(page.id, 1, 'expired', 1, 60 * 60_000);
        let row = await retryRow(page.id, 1);
        assert.deepEqual([row.failures, row.claim_id], [0, 'expired'], 'a lapsed lease counts no attempt');
        assert.ok(Number(row.not_before) <= clock, 'still due now');
        assert.equal(lapsed, false, 'and says it deferred nothing');

        // Through the sweep: the run fails for the page after the lease lapsed; the attempt is not counted.
        const svc = { ...h.svc, aiEditorQueue: async () => H.withWriter((await h.svc.aiEditorQueue({ limit: 100 })).filter((x) => x.page.id === page.id)) };
        posts.length = 0;
        onRun = () => { clock += LEASE_GONE; return json(422, { code: 'output.invalid', detail: 'stub invalid output' }); };
        assert.equal(await createAiEditor({ svc, platform: h.platform, fetchImpl: source, log: H.quiet }).sweep({ limit: 1 }), 0);
        onRun = null;
        assert.equal(posts.length, 1);
        assert.doesNotMatch(posts[0].key, /:r\d+$/);
        row = await retryRow(page.id, 1);
        assert.equal(row.failures, 0, 'the expired worker’s failure is not counted');
        assert.ok(Number(row.not_before) <= clock, 'and puts no hour-long cooldown on the page');
        const replacement = (await svc.aiEditorQueue()).find((x) => x.page.id === page.id);
        assert.ok(replacement, 'the replacement sees it due');
        assert.equal((await h.svc.claimAiEditorReview(page.id, 1, replacement.previousClaim, 'replacement')).failures, 0);
        assert.equal(await h.svc.deferAiEditorReview(page.id, 1, 'replacement', 1, 60 * 60_000), true, 'the live lease defers');
        assert.equal((await retryRow(page.id, 1)).failures, 1);

        console.log('ai-editor-dispatch-lease: the lease is checked at the POST and on defer');
    } finally { await h.stop(); }
})().catch((e) => { console.error(e); process.exit(1); });
