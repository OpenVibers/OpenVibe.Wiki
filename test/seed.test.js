'use strict';
/**
 * The official "OpenVibe" seed: idempotent, every page published, cited (GitHub permalinks at a
 * pinned commit, with a retrieval time), internally linked without red links, labelled with its real
 * authorship (imported, written with AI assistance), free of pricing copy, and — being generated
 * text — eligible for sitemaps, feeds and Search without requiring a separate review; the gate
 * reason left is that review (the production word and source policy passes).
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const H = require('./helpers');
const { seed } = require('../server/wiki/seed');
const content = require('../server/wiki/content');

const data = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'seeds', 'openvibe.json'), 'utf8'));

(async () => {
    // Static checks on the seed file itself.
    assert.strictEqual(data.space.slug, 'openvibe');
    assert.strictEqual(data.space.kind, 'official');
    assert.ok(data.pages.length >= 5);
    const titles = new Set(data.pages.map((p) => p.title));
    for (const p of data.pages) {
        const text = [p.title, p.summary || '', p.body, JSON.stringify(p.infobox || [])].join('\n');
        assert.ok(!/\bfree\b|\$0|no cost|pricing/i.test(text), `${p.title}: no pricing copy`);
        assert.ok(p.citations && p.citations.length, `${p.title}: cited`);
        for (const c of p.citations) {
            // README and STATUS for a product; a repository's docs/ for what lives in its guides (the design language, 2026-10-28).
            assert.ok(/^https:\/\/github\.com\/OpenVibers\/[A-Za-z.]+\/blob\/[0-9a-f]{40}\/(README\.md|STATUS\.json|docs\/[a-z0-9-]+\.md)$/.test(c.url), `${p.title}: permalink ${c.url}`);
            assert.ok(!Number.isNaN(Date.parse(c.retrievedAt)), `${p.title}: retrieval time`);
        }
        for (const l of content.extractLinks(p.body, 'openvibe')) assert.ok([...titles].some((t) => content.pageSlug(t) === l.slug), `${p.title}: [[${l.title}]] has a page`);
        content.normalizeInfobox(p.infobox);
    }

    const h = await H.boot({ env: { WIKI_GATE_MIN_WORDS: '80' } });
    try {
        const first = await seed(h.svc, data, { log: H.quiet });
        assert.strictEqual(first.created.length, data.pages.length);
        const again = await seed(h.svc, data, { log: H.quiet });
        assert.strictEqual(again.created.length, 0, 'idempotent');
        assert.strictEqual(again.skipped.length, data.pages.length);
        const space = await h.svc.findSpace('openvibe');
        assert.strictEqual(space.kind, 'official');

        const published = await h.svc.publishedPublic();
        assert.strictEqual(published.length, data.pages.length);
        // Sourced, substantive AI-assisted imports are published and readable, and stay out of search, sitemaps and feeds
        // until an independent automatic check of their revision passes.
        for (const { page, decision } of published) {
            assert.strictEqual(page.state, 'published');
            assert.strictEqual(decision.indexable, false, page.title);
            assert.strictEqual(decision.listable, false, page.title);
            assert.deepStrictEqual(decision.codes, ['ai_generated_unreviewed'], page.title);
            assert.strictEqual((await h.stores.revisions.get(page.id, page.published_revision)).meta.authorship.importedFrom.aiAssisted, true);
        }
        for (const p of data.pages) {
            const r = await H.req(h, 'GET', `/w/openvibe/${content.pageSlug(p.title)}`);
            assert.strictEqual(r.status, 200, p.title);
            assert.ok(!r.text.includes('ov-redlink'), `${p.title}: no red links`);
            assert.ok(r.text.includes('summarised with AI assistance'), `${p.title}: authorship disclosed`);
            assert.ok(r.text.includes('Written with AI; automatic check pending'), `${p.title}: check state disclosed`);
            assert.ok(r.text.includes('<meta name="robots" content="noindex, nofollow">'), `${p.title}: out of search until checked`);
        }
        // The home's shelf: the official space's pages under its root page, each a card with its first sentence, and the
        // space's own description and page count as the section's lede. No "Official spaces" list repeats it.
        const homePage = await H.req(h, 'GET', '/');
        assert.strictEqual(homePage.status, 200);
        const shelf = (/<section class="sc-sec wk-h-shelf" id="inside-openvibe"[\s\S]*?<\/section>/.exec(homePage.text) || [''])[0];
        assert.ok(shelf.includes('The OpenVibe wiki'), 'the section names the wiki');
        assert.match(shelf, new RegExp(`${data.pages.length} pages, updated \\d{4}-\\d{2}-\\d{2}\\.`), 'its page count and date');
        const roots = data.pages.filter((p) => !p.parent);
        const shelfCards = (shelf.match(/class="sc-card /g) || []).length;
        assert.strictEqual(shelfCards, data.pages.length - roots.length, 'one card for each page under the root');
        assert.ok(shelf.includes('href="/w/openvibe/openvibe-live"'), 'cards link the pages');
        assert.ok(!/<small>[^<]{241,}<\/small>/.test(shelf), 'a card carries one short sentence');
        assert.ok(!homePage.text.includes('>Official wikis<'), 'a shelved space is not listed again');
        assert.ok(!homePage.text.includes('>Community wikis<'), 'no community wikis: no empty section');
        assert.ok(homePage.text.includes('Start a wiki of your own'), 'the home says how to start one');
        assert.ok(shelf.includes('Start with OpenVibe'), 'the root page is the place to start');
        // Until checked: in no sitemap, feed or Search.
        assert.strictEqual(((await H.req(h, 'GET', '/sitemaps/pages-1.xml')).text.match(/<loc>/g) || []).length, 0);
        const atomFeed = await H.req(h, 'GET', '/feed.atom');
        assert.strictEqual(atomFeed.status, 200);
        assert.doesNotMatch(atomFeed.text, /<entry>/);
        assert.strictEqual((await H.req(h, 'GET', '/feed.json')).json.items.length, 0);
        assert.strictEqual((await H.outbox(h)).filter((e) => e.event_type === 'wiki.index_document.upserted').length, 0, 'unchecked AI text does not reach Search');
        assert.strictEqual((await H.outbox(h)).filter((e) => e.event_type === 'wiki.index_document.deleted').length, data.pages.length);
        // The official space is not editable by an ordinary signed-in person, but is by staff.
        const person = { kind: 'user', subject: H.subject(), staff: false };
        const staff = { kind: 'user', subject: H.subject(), staff: true };
        await assert.rejects(async () => await h.svc.createPage(space.id, { title: 'Spam', body: 'x' }, person), (e) => e.status === 403);
        assert.ok((await h.svc.createPage(space.id, { title: 'Staff note', body: 'x' }, staff)).page);
        // A person's approval is no automatic evidence: still out of Search. A passing automatic check indexes the
        // page, and its index document records the import.
        const first1 = published[0].page;
        await h.svc.reviewRevision('openvibe', first1.slug, first1.published_revision, { decision: 'approved' }, staff);
        assert.ok(!(await H.outbox(h)).some((e) => e.event_type === 'wiki.index_document.upserted' && e.subject.id === first1.id), 'a person\'s approval does not index AI text');
        await h.svc.recordAiEditorReview(first1.id, first1.published_revision, { decision: 'approved', note: 'Independent check fixture',
            automaticCheck: { policy: 'publication-check-1', writer_model: 'writer', reader_model: 'reader', checked_at: new Date().toISOString(), sources: [] } });
        const doc = (await H.outbox(h)).find((e) => e.event_type === 'wiki.index_document.upserted' && e.subject.id === first1.id).payload;
        assert.strictEqual(doc.id, first1.id);
        assert.strictEqual(doc.authorship, 'imported');
        assert.strictEqual(doc.indexability.decision, 'index');
        console.log('seed ok');
    } finally {
        await h.stop();
    }
})().catch((err) => { console.error(err); process.exit(1); });
