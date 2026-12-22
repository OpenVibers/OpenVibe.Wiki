'use strict';
/**
 * /feed.atom is linked from every page, so it always answers: with nothing listable it is a valid
 * Atom feed with zero entries (200, never 404). The feed-level <updated> is a real time — the last
 * change to a public space, or the epoch when there is none — never "now" and never the time of a
 * change readers cannot see. Unlisted content (drafts, private pages, unreviewed AI-assisted
 * imports) never appears as an entry.
 */
const assert = require('assert');
const H = require('./helpers');
const { SYSTEM, IMPORTED } = require('../server/wiki/seed');

/** A small well-formedness check: balanced tags, one root, no stray markup characters in text. */
function assertWellFormed(xml) {
    const body = xml.replace(/^<\?xml[^?]*\?>\s*/, '');
    const stack = [];
    let roots = 0;
    let last = 0;
    for (const m of body.matchAll(/<(\/?)([A-Za-z][\w:.-]*)((?:\s+[\w:.-]+="[^"<]*")*)\s*(\/?)>/g)) {
        const text = body.slice(last, m.index);
        assert.ok(!/[<>]|&(?!(amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);)/i.test(text), `stray markup in text: ${text.slice(0, 80)}`);
        last = m.index + m[0].length;
        const [, close, name, , selfClose] = m;
        if (!stack.length && !close) roots++;
        if (close) assert.strictEqual(stack.pop(), name, `</${name}> closes the wrong element`);
        else if (!selfClose) stack.push(name);
    }
    assert.strictEqual(body.slice(last).trim(), '', 'nothing after the root element');
    assert.strictEqual(stack.length, 0, `unclosed: ${stack.join(', ')}`);
    assert.strictEqual(roots, 1, 'exactly one root element');
}

function atom(text) {
    assertWellFormed(text);
    const head = text.split('<entry>')[0];
    const one = (tag, src = head) => { const m = src.match(new RegExp(`<${tag}>([^<]*)</${tag}>`)); return m ? m[1] : null; };
    return {
        root: /<feed xmlns="http:\/\/www\.w3\.org\/2005\/Atom"/.test(text),
        id: one('id'), title: one('title'), updated: one('updated'), subtitle: one('subtitle'),
        self: (head.match(/<link rel="self"(?: type="application\/atom\+xml")? href="([^"]+)"\/>/) || [])[1] || null,
        entries: [...text.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map((m) => ({ id: one('id', m[1]), updated: one('updated', m[1]), href: (m[1].match(/href="([^"]+)"/) || [])[1] })),
    };
}

(async () => {
    const h = await H.boot();
    const owner = { kind: 'user', subject: H.subject(), staff: false };
    try {
        // A new wiki: nothing at all.
        let r = await H.req(h, 'GET', '/feed.atom');
        assert.strictEqual(r.status, 200, 'an empty feed is a feed, not a 404');
        assert.match(r.headers.get('content-type'), /^application\/atom\+xml/);
        assert.strictEqual(r.headers.get('cache-control'), 'public, max-age=300');
        assert.ok(r.headers.get('etag'), 'a feed has an ETag');
        let f = atom(r.text);
        assert.ok(f.root, 'root <feed> in the Atom namespace');
        assert.strictEqual(f.id, 'http://wiki.test/recent');
        assert.strictEqual(f.title, 'OpenVibe.Wiki: recent changes');
        assert.strictEqual(f.subtitle, 'Public wiki pages by the time their current revision was published.', 'atom feed description stays pinned');
        assert.strictEqual(f.self, 'http://wiki.test/feed.atom');
        assert.strictEqual(f.updated, '1970-01-01T00:00:00.000Z', 'no public space: the epoch, never "now"');
        assert.deepStrictEqual(f.entries, []);
        const rss0 = await H.req(h, 'GET', '/feed.xml');
        assert.strictEqual(rss0.status, 200, 'RSS answers too');
        assert.match(rss0.headers.get('content-type'), /^application\/rss\+xml/);
        assert.strictEqual(rss0.headers.get('cache-control'), 'public, max-age=300');
        assert.ok(rss0.headers.get('etag'), 'RSS has an ETag');
        assertWellFormed(rss0.text);
        assert.match(rss0.text, /<rss version="2\.0"/);
        assert.match(rss0.text, /<channel><title>OpenVibe\.Wiki: recent changes<\/title><link>http:\/\/wiki\.test\/recent<\/link><description>/);
        assert.ok(rss0.text.includes('<description>Public wiki pages by the time their current revision was published.</description>'), 'rss feed description stays pinned');
        assert.match(rss0.text, /<lastBuildDate>Thu, 01 Jan 1970 00:00:00 GMT<\/lastBuildDate>/);
        assert.ok(!rss0.text.includes('<item>'));
        const again = await H.req(h, 'GET', '/feed.xml', { headers: { 'if-none-match': rss0.headers.get('etag') } });
        assert.strictEqual(again.status, 304, 'If-None-Match revalidates');
        for (const p of ['/', '/recent']) {
            const page = await H.req(h, 'GET', p);
            assert.ok(page.text.includes('<link rel="alternate" type="application/rss+xml" title="OpenVibe.Wiki: recent changes (RSS)" href="/feed.xml">'), `${p}: RSS head link`);
            assert.ok(page.text.includes('<link rel="alternate" type="application/atom+xml" title="OpenVibe.Wiki: recent changes (Atom)" href="/feed.atom">'), `${p}: Atom head link`);
        }
        assert.ok((await H.req(h, 'GET', '/llms.txt')).text.includes('- [Feeds](http://wiki.test/feed.xml): RSS and Atom (http://wiki.test/feed.atom)'), 'llms.txt has the Feeds line');

        // Published, but nothing listable: a rejected AI-assisted import, a private page, a draft.
        const space = await h.svc.createSpace({ name: 'Notes', slug: 'notes' }, owner);
        const cite = [{ url: 'https://example.org/a', retrievedAt: '2026-09-20T00:00:00Z' }];
        const seeded = (await h.svc.createPage(space.id, { title: 'Imported page', body: H.LONG, citations: cite, authorship: IMPORTED }, SYSTEM)).page;
        await h.svc.publish(seeded.id, {}, SYSTEM);
        await h.svc.recordAiEditorReview(seeded.id, 1, { decision: 'rejected', note: 'Fixture needs a correction' });
        const hidden = (await h.svc.createPage(space.id, { title: 'Private page', body: H.LONG, citations: cite, visibility: 'private' }, owner)).page;
        await h.svc.publish(hidden.id, {}, owner);
        await h.svc.createPage(space.id, { title: 'Draft page', body: H.LONG, citations: cite }, owner);
        const secret = await h.svc.createSpace({ name: 'Secret', slug: 'secret', visibility: 'private' }, owner);
        const inSecret = (await h.svc.createPage(secret.id, { title: 'Hidden plans', body: H.LONG, citations: cite }, owner)).page;
        await h.svc.publish(inSecret.id, {}, owner);
        r = await H.req(h, 'GET', '/feed.atom');
        assert.strictEqual(r.status, 200);
        f = atom(r.text);
        assert.deepStrictEqual(f.entries, []);
        assert.strictEqual(f.updated, new Date((await h.svc.findSpace('notes')).updated_at).toISOString(), 'the last change to a public space');
        assert.ok(!/imported-page|private-page|draft-page|hidden-plans/.test(r.text), 'nothing unlisted leaks into the feed');
        assert.deepStrictEqual((await H.req(h, 'GET', '/feed.json')).json.items, []);

        // A listable page: one entry, and the feed's <updated> is that entry's.
        const open = (await h.svc.createPage(space.id, { title: 'Open page', body: H.LONG, citations: cite }, owner)).page;
        await h.svc.publish(open.id, {}, owner);
        const openFeed = await H.req(h, 'GET', '/feed.atom');
        f = atom(openFeed.text);
        assert.deepStrictEqual(f.entries.map((e) => e.href), ['http://wiki.test/w/notes/open-page']);
        assert.match(openFeed.text, /<author><name>OpenVibe\.Wiki<\/name><\/author>/, 'Atom entries carry the feed author (W3C Atom validator)');
        assert.strictEqual(f.updated, f.entries[0].updated);
        const rss = (await H.req(h, 'GET', '/feed.xml')).text;
        assert.match(rss, /<item><title>Open page<\/title><link>http:\/\/wiki\.test\/w\/notes\/open-page<\/link>/);
        assert.match(rss, /<description>[^<]+<\/description><pubDate>/);

        // One space's feed: only its own listable pages; a private or unknown space has none; the space page links it.
        const other = await h.svc.createSpace({ name: 'Other', slug: 'other' }, owner);
        const elsewhere = (await h.svc.createPage(other.id, { title: 'Elsewhere page', body: H.LONG, citations: cite }, owner)).page;
        await h.svc.publish(elsewhere.id, {}, owner);
        r = await H.req(h, 'GET', '/s/notes/feed.atom');
        assert.strictEqual(r.status, 200);
        assert.match(r.headers.get('content-type'), /^application\/atom\+xml/);
        f = atom(r.text);
        assert.strictEqual(f.id, 'http://wiki.test/s/notes/feed.atom');
        assert.strictEqual(f.title, 'OpenVibe.Wiki: Notes');
        assert.deepStrictEqual(f.entries.map((e) => e.href), ['http://wiki.test/w/notes/open-page'], 'only the Notes space, only listable pages');
        const json = (await H.req(h, 'GET', '/s/other/feed.json')).json;
        assert.deepStrictEqual(json.items.map((i) => i.url), ['http://wiki.test/w/other/elsewhere-page']);
        assert.strictEqual((await H.req(h, 'GET', '/s/secret/feed.atom')).status, 404, 'a private space has no feed');
        assert.strictEqual((await H.req(h, 'GET', '/s/nope/feed.json')).status, 404, 'an unknown space has no feed');
        assert.ok((await H.req(h, 'GET', '/s/notes')).text.includes('href="/s/notes/feed.atom"'), 'the space page links its feed');
        console.log('feeds ok');
    } finally {
        await h.stop();
    }
})().catch((err) => { console.error(err); process.exit(1); });
