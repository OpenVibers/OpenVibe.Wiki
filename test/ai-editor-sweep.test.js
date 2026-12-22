'use strict';
/**
 * The AI editor's sweep: previously undecided AI imports can be indexable before review. An approval records
 * the ai_editor label; a rejection holds the same revision in HTML, API, Search and sitemaps. A page with no quoted
 * evidence is rejected without calling the model, a synthetic verdict is never recorded, and a policy refusal is final.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const H = require('./helpers');
const { seed } = require('../server/wiki/seed');
const { createAiEditor, paragraphsOf, ownFile } = require('../server/wiki/ai-editor');

const data = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'seeds', 'openvibe.json'), 'utf8'));

(async () => {
    let clock = Date.parse('2026-12-15T12:00:00Z');
    const h = await H.boot({ env: { WIKI_GATE_MIN_WORDS: '80' }, now: () => clock });
    try {
        await seed(h.svc, data, { log: H.quiet });

        // Prose only: headings, the infobox table and pictures are left out, links read as their words.
        assert.deepStrictEqual(paragraphsOf('# Title\n\n| a | b |\n|---|---|\n\nA paragraph about [OpenVibe](https://openvibe.network) that is long enough.\n\n![x](y)'),
            [{ text: 'A paragraph about OpenVibe that is long enough.', citations: [] }]);

        const waitingPages = await h.svc.aiEditorQueue({ limit: 100 });
        // Seeded pages share a clock time and sort by their random IDs. Use a known slug-prefix
        // pair so an indexable sibling cannot be mistaken for the rejected URL in the sitemap.
        const approved = waitingPages.find(({ page }) => page.slug === 'openvibe-mediahub');
        const rejected = waitingPages.find(({ page }) => page.slug === 'openvibe-media');
        assert.ok(approved && rejected && waitingPages.length >= 3, 'the seeded prefix pair and other AI imports are queued');
        const queue = [approved, rejected, ...waitingPages.filter((row) => row !== approved && row !== rejected)];

        const calls = [];
        const failFor = new Map();   // page id -> the error code its review runs fail with
        let verdict = 'approved';
        const platform = { ai: { configured: true, run: async (workflow, input, opts) => {
            calls.push({ workflow, input, opts });
            if (verdict === 'refuse') throw Object.assign(new Error('refused'), { code: 'policy.refused' });
            const failing = failFor.get(opts && opts.idempotencyKey && opts.idempotencyKey.split(':')[1]);
            if (failing) throw Object.assign(new Error(failing), { code: failing });
            if (verdict === 'stub') return { output: { decision: 'approved', problems: [] }, synthetic: true };
            return { output: verdict === 'approved' ? { decision: 'approved', problems: [], note: 'Every paragraph says what its sources say.' }
                : { decision: 'rejected', problems: [{ text: 'A claim the sources do not make.', citations: [0] }], note: 'One claim goes beyond its sources.' }, synthetic: false };
        } } };
        // Our own README on GitHub is read whole at its commit (raw.githubusercontent.com), not only the citation's quote.
        const fetched = [];
        const fetchImpl = async (u) => { fetched.push(u); return { ok: true, text: async () => `The whole README of ${u}.` }; };
        assert.strictEqual(await ownFile('https://github.com/OpenVibers/OpenVibe.Wiki/blob/cc7a8fc0/README.md', fetchImpl), 'The whole README of https://raw.githubusercontent.com/OpenVibers/OpenVibe.Wiki/cc7a8fc0/README.md.');
        assert.strictEqual(await ownFile('https://github.com/someone/else/blob/cc7a8fc0/README.md', fetchImpl), null, 'only OpenVibers\' own repositories');
        assert.strictEqual(await ownFile('https://example.com/README.md', fetchImpl), null);
        const editor = createAiEditor({ svc: h.svc, platform, log: H.quiet, fetchImpl });

        // Approved: recorded as the AI editor's review, the page indexed and labelled.
        const first = queue[0];
        assert.strictEqual(await editor.reviewOne(first), 'approved');
        const call = calls[0];
        assert.strictEqual(call.workflow, 'publishing.review_cited');
        assert.deepStrictEqual([call.input.site, call.input.kind], ['OpenVibe.Wiki', 'wiki page']);
        assert.ok(call.input.paragraphs.length && call.input.sources.some((s) => s.content), 'paragraphs and sources with text go with it');
        const gh = call.input.sources.filter((x) => /^https:\/\/github\.com\/OpenVibers\//.test(x.url || ''));
        assert.ok(gh.length && gh.every((x) => /^The whole README of https:\/\/raw\.githubusercontent\.com\/OpenVibers\//.test(x.content)), 'a GitHub README goes whole');
        // The key names the page, its revision and what was checked (a changed README is a new question).
        assert.match(call.opts.idempotencyKey, new RegExp(`^wiki\\.ai-editor:${first.page.id}:${first.page.published_revision}:[0-9a-f]{16}$`));
        const hist = await h.stores.reviews.history(first.page.id);
        assert.deepStrictEqual([hist[0].reviewerKind, hist[0].reviewer, hist[0].decision], ['ai_editor', 'svc:wiki.ai-editor', 'approved']);
        const html = await H.req(h, 'GET', `/w/${first.space.slug}/${first.page.slug}`);
        assert.ok(html.text.includes('<meta name="robots" content="index, follow">'), 'indexed once approved');
        const headHtml = (/<header>[\s\S]*?<\/header>/.exec(html.text) || [''])[0];
        const footHtml = (/<footer class="wk-meta">[\s\S]*?<\/footer>/.exec(html.text) || [''])[0];
        assert.ok(!headHtml.includes('wk-review'), 'page-head review labels are removed');
        assert.ok(footHtml.includes('wk-review-footer') && footHtml.includes("Checked by OpenVibe's AI editor"), 'the footer credits the AI editor review');

        // The absence of a review is not a hold, but a recorded rejection must be.
        const second = queue[1];
        const secondPath = `/w/${second.space.slug}/${second.page.slug}`;
        const secondUrl = h.svc.pageUrl(second.space, second.page);
        const firstUrl = h.svc.pageUrl(first.space, first.page);
        assert.ok(firstUrl !== secondUrl && firstUrl.startsWith(secondUrl), 'a distinct indexable URL has the rejected URL as its prefix');
        const sitemap = async () => {
            const response = await H.req(h, 'GET', '/sitemaps/pages-1.xml');
            assert.strictEqual(response.status, 200);
            return response.text;
        };
        const publicBefore = await H.req(h, 'GET', `${secondPath}.json`);
        assert.strictEqual(publicBefore.json.indexability.indexable, true);
        const beforeSitemap = await sitemap();
        assert.ok(beforeSitemap.includes(`<loc>${secondUrl}</loc>`), 'an undecided import has its own entry');
        assert.ok(beforeSitemap.includes(`<loc>${firstUrl}</loc>`), 'the approved sibling has its own entry');
        verdict = 'rejected';
        assert.strictEqual(await editor.reviewOne(second), 'rejected');
        const held = await H.req(h, 'GET', secondPath);
        assert.strictEqual(held.status, 200);
        assert.match(held.text, /<meta name="robots" content="noindex, nofollow">/);
        const heldJson = await H.req(h, 'GET', `${secondPath}.json`);
        assert.deepStrictEqual(heldJson.json.indexability, { indexable: false, reasons: ['ai_generated_unreviewed'] });
        assert.strictEqual(heldJson.json.authorship.reviews.ai_editor.decision, 'rejected');
        const afterSitemap = await sitemap();
        assert.ok(!afterSitemap.includes(`<loc>${secondUrl}</loc>`), 'rejecting the revision removes its exact sitemap entry');
        assert.ok(afterSitemap.includes(`<loc>${firstUrl}</loc>`), 'the approved sibling remains in the sitemap');
        assert.ok((await H.outbox(h)).some((e) => e.event_type === 'wiki.index_document.deleted' && e.subject.id === second.page.id));

        // No source with text (not our GitHub, no quote): rejected without asking the model.
        const n = calls.length;
        assert.strictEqual(await editor.reviewOne({ ...queue[2], citations: queue[2].citations.map((c) => ({ ...c, url: 'https://example.com/elsewhere', quote: null })) }), 'rejected');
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

        // A rejection is looked at again after three days (unless a person decided); an approval stands.
        assert.ok(!(await h.svc.aiEditorQueue({ limit: 100 })).some((y) => y.page.id === queue[1].page.id), 'not before three days');
        clock += 3 * 24 * 3600 * 1000 + 1000;
        const due = await h.svc.aiEditorQueue({ limit: 500 });
        assert.ok(due.some((y) => y.page.id === queue[1].page.id), 'a rejection is due again after three days');
        assert.ok(!due.some((y) => y.page.id === queue[0].page.id), 'an approval stands');

        // The sweep takes the oldest waiting pages, a few a tick.
        verdict = 'approved';
        const before = calls.length;
        const done = await editor.sweep({ limit: 2 });
        assert.ok(done <= 2 && calls.length - before <= 2, `two at most a tick (${done})`);

        // A review whose run failed for its page (12-15: output.invalid once, then idempotency.conflict 26 times, its key
        // reused with a new input) never holds the others and is never asked again under its own key: an hour later with
        // a new key, then recorded as rejected for a person after three tries.
        const restart = () => createAiEditor({ svc: h.svc, platform, log: H.quiet, fetchImpl });
        const waiting = await h.svc.aiEditorQueue({ limit: 100 });
        assert.ok(waiting.length >= 2, `pages to review (${waiting.length})`);
        const stuck = waiting[0].page.id;
        failFor.set(stuck, 'output.invalid');
        const keysFor = (from) => calls.slice(from).map((c) => c.opts.idempotencyKey);
        let from = calls.length;
        assert.strictEqual(await restart().sweep({ limit: 2 }), 1, 'the next page is reviewed in the same tick');
        assert.strictEqual(keysFor(from).length, 2);
        assert.ok(!/:r\d+$/.test(keysFor(from)[0]) && keysFor(from)[0].includes(`:${stuck}:`));
        from = calls.length;
        await restart().sweep({ limit: 2 });
        assert.ok(!keysFor(from).some((k) => k.includes(`:${stuck}:`)), 'not again within the hour');
        clock += 61 * 60 * 1000;
        // A crashed worker cannot block a page forever, or overwrite its replacement.
        const rev = waiting[0].page.published_revision;
        const dueAgain = (await h.svc.aiEditorQueue({ limit: 100 })).find((x) => x.page.id === stuck);
        const take = (id) => h.svc.claimAiEditorReview(stuck, rev, dueAgain.previousClaim, id);
        assert.strictEqual((await take('crashed')).failures, 1);
        assert.ok(!await take('overlap'));
        assert.ok(!(await h.svc.aiEditorQueue({ limit: 100 })).some((x) => x.page.id === stuck));
        clock += 6 * 60_000;
        failFor.set(stuck, 'idempotency.conflict');
        from = calls.length;
        await restart().sweep({ limit: 2 });
        assert.ok(keysFor(from).some((k) => k.includes(`:${stuck}:`) && /:r1$/.test(k)), 'an hour later, a new key');
        clock += 61 * 60 * 1000;
        from = calls.length;
        await restart().sweep({ limit: 2 });
        assert.ok(keysFor(from).some((k) => k.includes(`:${stuck}:`) && /:r2$/.test(k)), 'the third try');
        assert.strictEqual(await h.svc.recordAiEditorReview(stuck, rev, { claimId: 'crashed', decision: 'approved' }), null);
        assert.ok(!await take('stale-queue'));
        const last = (await h.stores.reviews.history(stuck))[0];
        assert.deepStrictEqual([last.reviewer, last.decision], ['svc:wiki.ai-editor', 'rejected']);
        assert.match(String(last.note || last.comment || JSON.stringify(last)), /could not finish a review of this page \(3 tries\)/);
        assert.ok(!(await h.svc.aiEditorQueue({ limit: 500 })).some((y) => y.page.id === stuck), 'decided: it leaves the queue');
        failFor.clear();

        console.log('ai-editor-sweep: approved pages are indexed and labelled, rejected ones stay out, nothing is decided twice');
    } finally { await h.stop(); }
})().catch((err) => { console.error(err); process.exit(1); });
