'use strict';
/**
 * The site's own feed list (plan §10c feed coverage v2): GET /api/v1/feed/public serves the newest
 * published, public, listable pages through openvibe-shared/feed-source, so Network's one reader
 * picks Wiki up with no change there. Drafts, private pages and held back imports never appear;
 * the list is public, CORS-open, ETag-cached.
 */
const assert = require('assert');
const H = require('./helpers');
const { SYSTEM, IMPORTED } = require('../server/wiki/seed');

(async () => {
    // The feed source only serves https addresses on the site's canonical origin, so name it as production does.
    const h = await H.boot({ env: { BASE_URL: 'https://openvibe.wiki' } });
    const owner = { kind: 'user', subject: H.subject(), staff: false };
    const cite = [{ url: 'https://example.org/a', retrievedAt: '2026-09-20T00:00:00Z' }];
    try {
        const space = await h.svc.createSpace({ name: 'Notes', slug: 'notes' }, owner);
        const open = (await h.svc.createPage(space.id, { title: 'Open page', summary: 'A short summary of the open page.', body: H.LONG, citations: cite }, owner)).page;
        await h.svc.publish(open.id, {}, owner);
        await h.svc.createPage(space.id, { title: 'Draft page', body: H.LONG, citations: cite }, owner);
        const priv = (await h.svc.createPage(space.id, { title: 'Private page', body: H.LONG, citations: cite, visibility: 'private' }, owner)).page;
        await h.svc.publish(priv.id, {}, owner);
        const secret = await h.svc.createSpace({ name: 'Secret', slug: 'secret', visibility: 'private' }, owner);
        const hidden = (await h.svc.createPage(secret.id, { title: 'Hidden plans', body: H.LONG, citations: cite }, owner)).page;
        await h.svc.publish(hidden.id, {}, owner);
        const imported = (await h.svc.createPage(space.id, { title: 'Imported page', body: H.LONG, citations: cite, authorship: IMPORTED }, SYSTEM)).page;
        await h.svc.publish(imported.id, {}, SYSTEM);
        await h.svc.recordAiEditorReview(imported.id, 1, { decision: 'rejected', note: 'Fixture needs a correction' });

        let r = await H.req(h, 'GET', '/api/v1/feed/public');
        assert.strictEqual(r.status, 200, r.text);
        assert.strictEqual(r.headers.get('access-control-allow-origin'), '*');
        assert.match(r.headers.get('cache-control') || '', /public, max-age=60/);
        const body = r.json;
        assert.strictEqual(body.site, 'wiki');
        assert.strictEqual(body.site_name, 'Wiki');
        assert.ok(Number.isFinite(Date.parse(body.generated_at)), body.generated_at);
        assert.strictEqual(body.items.length, 1);
        const live = (await h.svc.publishedPublic()).find((x) => x.page.id === open.id);
        assert.strictEqual(body.items[0].id, open.id);
        assert.strictEqual(body.items[0].type, 'page');
        assert.strictEqual(body.items[0].kind, 'wiki');
        assert.strictEqual(body.items[0].title, 'Open page');
        assert.strictEqual(body.items[0].text, 'A short summary of the open page.');
        assert.strictEqual(body.items[0].url, 'https://openvibe.wiki/w/notes/open-page');
        assert.strictEqual(body.items[0].at, new Date(Number(live.page.revision_published_at || live.page.published_at)).toISOString());
        assert.ok(!/Draft page|Private page|Hidden plans|Imported page/.test(r.text), 'unlisted pages never appear');

        const etag = r.headers.get('etag');
        assert.ok(etag, 'an ETag rides the list (Network re-reads it every pass)');
        const again = await H.req(h, 'GET', '/api/v1/feed/public', { headers: { 'if-none-match': etag } });
        assert.strictEqual(again.status, 304);

        const second = (await h.svc.createPage(space.id, { title: 'Second page', body: H.LONG, citations: cite }, owner)).page;
        await h.svc.publish(second.id, {}, owner);
        r = await H.req(h, 'GET', '/api/v1/feed/public?limit=1');
        assert.strictEqual(r.status, 200, r.text);
        assert.strictEqual(r.json.items.length, 1, 'limit caps the list');
        r = await H.req(h, 'GET', '/api/v1/feed/public');
        assert.strictEqual(r.status, 200, r.text);
        assert.deepStrictEqual(new Set(r.json.items.map((i) => i.id)), new Set([open.id, second.id]));
        console.log('feed-public ok');
    } finally {
        await h.stop();
    }
})().catch((err) => { console.error(err); process.exit(1); });
