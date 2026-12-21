'use strict';
/**
 * Registry terms in wiki article bodies (plan-link-graph-1218 piece 5, the Wiki consumer): a published
 * article links the registry terms it names through the shared linker, a quoted mention does not link,
 * and the page still reads as it was written around the links.
 */
const assert = require('assert');
const http = require('http');
const H = require('./helpers');

const TERM_URL = 'https://openvibe.wiki/europa-clipper';

function startTerms() {
    const server = http.createServer((req, res) => {
        if (req.url.startsWith('/api/v1/terms')) {
            res.writeHead(200, { 'content-type': 'application/json', etag: '"t1"' });
            return res.end(JSON.stringify({
                version: 't1', count: 1,
                terms: [{ id: 'europa-clipper', label: 'Europa Clipper', aliases: ['Europa Clipper'], url: TERM_URL, kind: 'concept', site: 'wiki', summary: 'A probe on its way to Jupiter.' }],
            }));
        }
        res.writeHead(404).end();
    });
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() })));
}

(async () => {
    const stub = await startTerms();
    const h = await H.boot({ env: { WIKI_TERMS_URL: stub.url } });
    const me = { kind: 'user', subject: H.subject() };
    try {
        const space = await h.svc.createSpace({ name: 'Terms', slug: 'terms' }, me);
        const { page } = await h.svc.createPage(space.id, {
            title: 'Europa Clipper',
            body: 'The Europa Clipper left the pad on Tuesday morning.\n\n> The Europa Clipper is quoted here.',
            summary: 'A probe on its way to Jupiter.',
            citations: [{ url: 'https://example.org/', title: 'Example', retrievedAt: '2026-10-01' }],
        }, me);
        await h.svc.publish(page.id, {}, me);

        const r = await H.req(h, 'GET', `/w/terms/${page.slug}`);
        assert.strictEqual(r.status, 200, r.text.slice(0, 200));
        const links = r.text.split(`href="${TERM_URL}"`).length - 1;
        assert.strictEqual(links, 1, `the term links once, got ${links}`);
        assert.ok(r.text.includes('left the pad on Tuesday morning'), 'the sentence around the link still reads as written');
        const quoted = /<blockquote>([\s\S]*?)<\/blockquote>/.exec(r.text);
        assert.ok(quoted, 'the quote is rendered');
        assert.ok(!quoted[1].includes(TERM_URL), 'a quoted mention does not link');
        console.log('wiki terms ok');
    } finally {
        await h.stop();
        stub.close();
    }
})().catch((e) => { console.error(e); process.exit(1); });
