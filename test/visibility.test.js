'use strict';
/**
 * A private, members-only or deleted page leaves sitemaps, feeds and the Search index (tombstone
 * event) and is never publicly cacheable; renames answer 301 from every old address, deletions 410.
 * Every event is a valid events.event-envelope@1 and every Search document a valid
 * search.index-document@1 (openvibe-contracts).
 */
const assert = require('assert');

function assertSitemapLastmods(xml, tag = 'url') {
    const entries = [...xml.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g'))];
    for (const [, body] of entries) {
        const match = /<lastmod>(\d{4}-\d{2}-\d{2})<\/lastmod>/.exec(body);
        assert.ok(match, body);
        assert.strictEqual(new Date(match[1]).toISOString().slice(0, 10), match[1]);
    }
    return entries;
}

const contracts = require('openvibe-contracts');
const H = require('./helpers');

async function lastIndexEvent(h, pageId) {
    return (await H.outbox(h)).filter((e) => e.event_type.startsWith('wiki.index_document.') && e.subject.id === pageId).pop();
}

(async () => {
    const h = await H.boot();
    const owner = { kind: 'user', subject: H.subject(), staff: false };
    try {
        const space = await h.svc.createSpace({ name: 'Notes', slug: 'notes' }, owner);
        const cite = [{ url: 'https://example.org/a', retrievedAt: '2026-09-20T00:00:00Z' }];
        const { page } = await h.svc.createPage(space.id, { title: 'Open page', body: H.LONG, citations: cite }, owner);
        const other = (await h.svc.createPage(space.id, { title: 'Second page', body: H.LONG, citations: cite }, owner)).page;
        // Public and published, but no citations: listable, not indexable (the gate's unsourced).
        const unsourced = (await h.svc.createPage(space.id, { title: 'Unsourced page', body: H.LONG }, owner)).page;

        const draftPage = (await h.svc.createPage(space.id, { title: 'Not ready', body: H.LONG, citations: cite }, owner)).page;
        // Draft: not in sitemap, feed or index; direct URL is 404 for anonymous visitors.
        let r = await H.req(h, 'GET', '/sitemaps/pages-1.xml');
        assert.ok(!r.text.includes('/w/notes/open-page'));
        assert.strictEqual((await H.req(h, 'GET', '/w/notes/open-page')).status, 404);
        assert.strictEqual((await lastIndexEvent(h, page.id)), undefined, 'a draft never reaches Search');

        // Published: sitemap, feeds, index upsert, public cache.
        await h.svc.publish(page.id, {}, owner);
        const og0 = await H.req(h, 'GET', '/og/notes/open-page.svg');
        assert.strictEqual(og0.headers.get('cache-control'), 'private, no-store', 'headline SVG is never shared-cached past access');
        let og = og0;
        assert.strictEqual(og.status, 200, 'published page has an OG card');
        assert.match(og.text, />Open page</, 'card uses the persisted published title');
        assert.strictEqual((await H.req(h, 'GET', '/og/notes/does-not-exist.svg')).status, 404, 'missing page OG is 404');
        await h.svc.publish(other.id, {}, owner);
        await h.svc.publish(unsourced.id, {}, owner);
        r = await H.req(h, 'GET', '/sitemaps/pages-1.xml');
        assert.ok(r.text.includes('http://wiki.test/w/notes/open-page'));
        assertSitemapLastmods(r.text);
        const publishedPage = await h.db.prepare('SELECT revision_published_at FROM wiki_pages WHERE id = ?').get(page.id);
        assert.ok(r.text.includes(`<lastmod>${new Date(publishedPage.revision_published_at).toISOString().slice(0, 10)}</lastmod>`));
        assertSitemapLastmods((await H.req(h, 'GET', '/sitemaps/spaces.xml')).text);
        assertSitemapLastmods((await H.req(h, 'GET', '/sitemap.xml')).text, 'sitemap');
        assert.ok(!r.text.includes('/w/notes/unsourced-page'), 'an unsourced page is noindex: not in the sitemap');
        assert.ok((await H.req(h, 'GET', '/feed.atom')).text.includes('http://wiki.test/w/notes/open-page'));
        // /llms-full.txt: the llms.txt header, then exactly the indexable pages — the same gate as the
        // sitemap, so a listable-but-noindex page stays out — each an excerpt, under the byte cap.
        r = await H.req(h, 'GET', '/llms-full.txt');
        assert.strictEqual(r.status, 200);
        assert.match(r.headers.get('content-type'), /^text\/plain/);
        assert.strictEqual(r.headers.get('cache-control'), 'public, max-age=3600, stale-while-revalidate=3600');
        assert.ok(r.text.startsWith('# OpenVibe.Wiki') && r.text.includes('> Wikis of the OpenVibe network'), 'the llms.txt header comes first');
        assert.ok(r.text.includes('http://wiki.test/w/notes/open-page') && r.text.includes('http://wiki.test/w/notes/second-page'));
        assert.ok(!r.text.includes('unsourced-page'), 'only indexable pages, not merely listable ones');
        assert.ok(Buffer.byteLength(r.text) <= 512 * 1024, 'the page stays within maxBytes');
        // The wikis /llms.txt names are listed too, so a wiki whose pages are all still unreviewed
        // answers with what it is and where it is, never with a bare header.
        assert.match(r.text, /\n## Wikis\n/);
        assert.ok(r.text.includes('http://wiki.test/s/notes'), 'each public wiki has its own address');
        assert.ok((await H.req(h, 'GET', '/feed.json')).json.items.some((i) => i.url === 'http://wiki.test/w/notes/open-page'));
        let ev = (await lastIndexEvent(h, page.id));
        assert.strictEqual(ev.event_type, 'wiki.index_document.upserted');
        assert.strictEqual(ev.payload.visibility, 'public');
        assert.strictEqual(ev.payload.indexability.decision, 'index');
        r = await H.req(h, 'GET', '/w/notes/open-page');
        assert.strictEqual(r.status, 200);
        assert.strictEqual(r.headers.get('cache-control'), 'public, max-age=60, stale-while-revalidate=3600');
        assert.ok(r.text.includes('<meta name="robots" content="index, follow">'));
        // A signed-in view is personalised: never publicly cacheable.
        r = await H.req(h, 'GET', '/w/notes/open-page', { cookie: H.cookieFor(H.userToken({ subject: owner.subject })) });
        assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');

        if (h.ctx.sharing) {
            const orig = h.ctx.sharing.shareOf;
            h.ctx.sharing.shareOf = async () => { throw new Error('sharing lookup down'); };
            assert.strictEqual((await H.req(h, 'GET', '/og/notes/open-page.svg')).status, 404, 'share lookup failure fails closed');
            h.ctx.sharing.shareOf = orig;
        }
        if (h.ctx.sharing) {
            await h.ctx.sharing.syncAudience(page.id, 'members');
            assert.strictEqual((await H.req(h, 'GET', '/og/notes/open-page.svg', { cookie: H.cookieFor(H.userToken({ subject: owner.subject })) })).status, 404, 'nonpublic share OG is 404 for a member');
            await h.ctx.sharing.syncAudience(page.id, 'public');
        }
        // Private page: leaves sitemap, feeds and Search (tombstone at a higher revision), 404 + private for anonymous.
        const before = (await lastIndexEvent(h, page.id)).payload.revision;
        await h.svc.setPageVisibility(page.id, { visibility: 'private' }, owner);
        assert.strictEqual((await H.req(h, 'GET', '/og/notes/open-page.svg', { cookie: H.cookieFor(H.userToken({ subject: owner.subject })) })).status, 404, 'member OG on private page is 404');
        ev = (await lastIndexEvent(h, page.id));
        assert.strictEqual(ev.event_type, 'wiki.index_document.deleted');
        assert.ok(ev.payload.revision > before, 'the tombstone outranks the last document');
        assert.ok(!(await H.req(h, 'GET', '/sitemaps/pages-1.xml')).text.includes('open-page'));
        assert.ok(!(await H.req(h, 'GET', '/feed.atom')).text.includes('open-page'));
        assert.ok(!(await H.req(h, 'GET', '/feed.json')).text.includes('open-page'));
        const llms = (await H.req(h, 'GET', '/llms.txt')).text;
        assert.ok(!llms.includes('open-page'));
        // AGT-5: a wiki is linked at its Markdown twin, the feeds keep their URL, ## Optional is last.
        assert.ok(/\]\(https?:\/\/[^)]*\/s\/notes\.md\)/.test(llms), llms.slice(0, 900));
        assert.ok(/\(https?:\/\/[^)]*\/feed\.atom\)/.test(llms));
        assert.ok(llms.includes('\n## Optional\n') && llms.lastIndexOf('\n## ') === llms.indexOf('\n## Optional\n'), 'Optional is last');
        assert.ok(!(await H.req(h, 'GET', '/llms-full.txt')).text.includes('open-page'), 'a private page leaves the AI map too');
        r = await H.req(h, 'GET', '/w/notes/open-page');
        assert.strictEqual(r.status, 404);
        assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
        r = await H.req(h, 'GET', '/w/notes/open-page.json');
        assert.strictEqual(r.status, 404);
        // The owner still reads it, privately.
        r = await H.req(h, 'GET', '/w/notes/open-page', { cookie: H.cookieFor(H.userToken({ subject: owner.subject })) });
        assert.strictEqual(r.status, 200);
        assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
        assert.ok(r.text.includes('noindex'));
        // Search (the wiki's own) does not return it to anonymous callers.
        assert.ok(!(await H.req(h, 'GET', '/api/v1/search?q=Open')).json.results.some((x) => x.id === page.id));
        // The product event for a non-public change is internal.
        const upd = (await H.outbox(h)).filter((e) => e.event_type === 'wiki.page.updated' && e.subject.id === page.id).pop();
        assert.strictEqual(upd.visibility, 'internal');

        // Space goes members-only: its public pages leave the index too.
        await h.svc.updateSpace(space.id, { visibility: 'members' }, owner);
        assert.strictEqual((await lastIndexEvent(h, other.id)).event_type, 'wiki.index_document.deleted');
        assert.strictEqual((await H.req(h, 'GET', '/w/notes/second-page')).status, 404, 'anonymous cannot read a members page');
        r = await H.req(h, 'GET', '/w/notes/second-page', { cookie: H.cookieFor(H.userToken()) });
        assert.strictEqual(r.status, 200, 'any signed-in account reads a members page');
        assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
        assert.ok(!(await H.req(h, 'GET', '/sitemaps/spaces.xml')).text.includes('/s/notes'));
        await h.svc.updateSpace(space.id, { visibility: 'public' }, owner);
        assert.strictEqual((await lastIndexEvent(h, other.id)).event_type, 'wiki.index_document.upserted', 'back in the index when public again');

        // Rename: every old address 301s to the current one (chains collapse).
        await h.svc.movePage(other.id, { slug: 'second' }, owner);
        await h.svc.movePage(other.id, { slug: 'third' }, owner);
        r = await H.req(h, 'GET', '/w/notes/second-page/history');
        assert.strictEqual(r.status, 301);
        assert.strictEqual(r.headers.get('location'), '/w/notes/third/history');
        r = await H.req(h, 'GET', '/w/notes/second');
        assert.strictEqual(r.headers.get('location'), '/w/notes/third');
        ev = (await lastIndexEvent(h, other.id));
        assert.strictEqual(ev.payload.canonical_url, 'http://wiki.test/w/notes/third');
        // A renamed space redirects its pages as well.
        await h.svc.updateSpace(space.id, { slug: 'jottings' }, owner);
        r = await H.req(h, 'GET', '/w/notes/third');
        assert.strictEqual(r.status, 301);
        assert.strictEqual(r.headers.get('location'), '/w/jottings/third');
        assert.strictEqual((await H.req(h, 'GET', '/s/notes')).headers.get('location'), '/s/jottings');

        // Delete: 410 at the current and the old addresses, tombstone, gone from sitemap.
        await h.svc.deletePage(other.id, owner);
        assert.strictEqual((await H.req(h, 'GET', '/w/jottings/third')).status, 410);
        assert.strictEqual((await H.req(h, 'GET', '/w/notes/second-page')).status, 410);
        assert.strictEqual((await lastIndexEvent(h, other.id)).event_type, 'wiki.index_document.deleted');
        assert.ok((await H.outbox(h)).some((e) => e.event_type === 'wiki.page.deleted' && e.subject.id === other.id));
        assert.ok(!(await H.req(h, 'GET', '/sitemaps/pages-1.xml')).text.includes('third'));

        // Contracts: every envelope and every Search document validates.
        const all = await H.outbox(h);
        for (const env of all) {
            const v = contracts.validate('events.event-envelope@1', env);
            assert.ok(v.valid, `${env.event_type}: ${JSON.stringify(v.errors)}`);
            assert.strictEqual(env.source, 'wiki');
            assert.ok(env.event_type.startsWith('wiki.'));
            if (env.event_type === 'wiki.index_document.upserted') {
                const d = contracts.validate('search.index-document@1', env.payload);
                assert.ok(d.valid, JSON.stringify(d.errors));
            }
        }
        const types = new Set(all.map((e) => e.event_type));
        for (const t of ['wiki.space.updated', 'wiki.revision.created', 'wiki.page.published', 'wiki.page.updated', 'wiki.page.deleted', 'wiki.index_document.upserted', 'wiki.index_document.deleted']) assert.ok(types.has(t), `emits ${t}`);
        // Index revisions only grow per page.
        for (const id of [page.id, other.id]) {
            const revs = all.filter((e) => e.event_type.startsWith('wiki.index_document.') && e.subject.id === id).map((e) => e.subject.revision);
            assert.deepStrictEqual(revs, [...revs].sort((a, b) => a - b));
            assert.strictEqual(new Set(revs).size, revs.length);
        }

        // robots.txt names the sitemap and states the automated-consumer policy.
        r = await H.req(h, 'GET', '/robots.txt');
        assert.ok(r.text.includes('Sitemap: http://wiki.test/sitemap.xml'));
        assert.ok(r.text.includes('Disallow: /api/'));

        // /.well-known/security.txt (RFC 9116, SEO-30): the required fields, a future Expires, and a Canonical
        // on this site's own host — from the config (BASE_URL is http://wiki.test here), never a constant.
        r = await H.req(h, 'GET', '/.well-known/security.txt');
        assert.strictEqual(r.status, 200);
        assert.strictEqual(r.headers.get('content-type'), 'text/plain; charset=utf-8');
        assert.strictEqual(r.headers.get('cache-control'), 'public, max-age=86400');
        const secFields = new Map();
        for (const line of r.text.split('\n')) if (line.trim()) {
            const m = line.match(/^([A-Za-z-]+): (.+)$/);
            assert.ok(m, `every security.txt line is "Name: value" (got "${line}")`);
            secFields.set(m[1], m[2]);
        }
        for (const key of ['Contact', 'Expires', 'Preferred-Languages', 'Canonical', 'Policy']) assert.ok(secFields.has(key), `security.txt names ${key}`);
        assert.strictEqual(secFields.get('Contact'), 'mailto:security@openvibe.network');
        assert.ok(Date.parse(secFields.get('Expires')) > Date.now(), 'Expires is in the future');
        const canonical = new URL(secFields.get('Canonical'));
        assert.strictEqual(canonical.host, new URL(h.config.baseUrl).host, 'Canonical is this site\'s own host');
        assert.strictEqual(canonical.pathname, '/.well-known/security.txt');

        // The home carries the site's one-line AI summary: the ai-summary meta and a WebPage JSON-LD.
        r = await H.req(h, 'GET', '/');
        assert.strictEqual(r.status, 200);
        assert.ok(/<meta name="ai-summary" content="[^"]+">/.test(r.text), 'the home has the ai-summary meta');
        assert.ok(r.text.includes('"@type":"WebPage"'), 'and the WebPage JSON-LD');
        console.log('visibility ok');
    } finally {
        await h.stop();
    }
})().catch((err) => { console.error(err); process.exit(1); });
