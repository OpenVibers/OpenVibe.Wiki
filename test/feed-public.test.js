'use strict';
/**
 * The site's own feed list (plan §10c feed coverage v2): GET /api/v1/feed/public serves the newest
 * published public pages through openvibe-shared/feed-source, so Network's one reader picks Wiki up
 * with no change there. Drafts never appear; the list is public, ETag-cached.
 */
const assert = require('assert');
const H = require('./helpers');

(async () => {
    const h = await H.boot();
    const me = { kind: 'user', subject: H.subject() };
    try {
        const space = await h.svc.createSpace({ name: 'Feed Wiki', slug: 'feed-wiki' }, me);
        const cite = [{ url: 'https://example.org/', title: 'Example', retrievedAt: '2026-10-01' }];
        const { page } = await h.svc.createPage(space.id, {
            title: 'Feedlag', body: `Feedlag body. ${H.LONG}`, summary: 'A feed lagging behind.', citations: cite,
        }, me);
        await h.svc.publish(page.id, {}, me);
        await h.svc.createPage(space.id, {
            title: 'Draft Only', body: `Unpublished. ${H.LONG}`, summary: 'Never published.', citations: cite,
        }, me);

        const r = await H.req(h, 'GET', '/api/v1/feed/public');
        assert.strictEqual(r.status, 200, r.text.slice(0, 300));
        assert.strictEqual(r.headers.get('access-control-allow-origin'), '*');
        assert.strictEqual(r.json.site, 'wiki');
        assert.strictEqual(r.json.items.length, 1, JSON.stringify(r.json.items.map((i) => i.id)));
        const [item] = r.json.items;
        assert.strictEqual(item.id, page.id);
        assert.strictEqual(item.type, 'wiki');
        assert.strictEqual(item.kind, 'wiki');
        assert.strictEqual(item.title, 'Feedlag');
        assert.strictEqual(item.url, `https://openvibe.wiki/w/feed-wiki/${page.slug}`);
        assert.ok(Number.isFinite(Date.parse(item.at)), item.at);
        assert.ok(!r.text.includes('Draft Only'), 'drafts are not feed items');

        const etag = r.headers.get('etag');
        assert.ok(etag, 'an ETag rides the list (Network re-reads it every pass)');
        const again = await H.req(h, 'GET', '/api/v1/feed/public', { headers: { 'if-none-match': etag } });
        assert.strictEqual(again.status, 304);
        console.log('feed-public: newest published Wiki page listed anonymously; draft absent; ETag answers 304');
    } finally {
        await h.stop();
    }
})().catch((e) => { console.error(e); process.exit(1); });
