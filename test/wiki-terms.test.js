'use strict';
/**
 * Registry terms in wiki article bodies (plan-link-graph-1218 piece 5, the Wiki consumer): a published
 * article links the registry terms it names through the shared linker, a quoted mention does not link,
 * and the page still reads as it was written around the links.
 *
 * Round 2 (the review's finding): only a page that is effectively public links its terms. A page in a
 * restricted space, a restricted page, a page somebody was given access to, an older revision and a
 * draft all read exactly as they were written, for the person who may read them: the registry names
 * are not published by rewording a page the public cannot see.
 */
const assert = require('assert');
const http = require('http');
const H = require('./helpers');
const { createTermsLinker } = require('../server/terms-linker');

const TERM_URL = 'https://openvibe.wiki/europa-clipper';

/** One section per rule, so a rule that stops working shows up as a second link. */
const BODY = [
    '# The flight',
    '',
    'The Europa Clipper left the pad on Tuesday morning.',
    '',
    '# Europa Clipper',
    '',
    'The heading names the term and nothing else does.',
    '',
    '# Quoted',
    '',
    '> The Europa Clipper is quoted here.',
    '',
    '# Coded',
    '',
    '```',
    'The Europa Clipper in code.',
    '```',
    '',
    '# Linked',
    '',
    '[Europa Clipper](https://example.org/) is a link already.',
    '',
].join('\n');

/** The registry the linker reads. */
async function startTerms() {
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
};

const linksTo = (text, url) => text.split(`href="${url}"`).length - 1;

/** The body of one block of the rendered page, or a failure: a missing block is not a pass. */
const block = (text, re, what) => {
    const m = re.exec(text);
    assert.ok(m, `${what} is rendered`);
    return m[1];
};

(async () => {
    const stub = await startTerms();
    const people = new Map();
    /** Network's identity routes, for the share that gives somebody access to one page. */
    const fetchImpl = async (url, opts = {}) => {
        const u = new URL(String(url));
        const json = (status, body) => ({ ok: status < 400, status, json: async () => body });
        if (u.pathname === '/oauth/token') return json(200, { access_token: 'stub-token', token_type: 'Bearer', expires_in: 300 });
        if (u.pathname === '/internal/identity/resolve-batch') {
            const b = JSON.parse(opts.body || '{}');
            const results = {};
            for (const id of b.subject_ids || []) results[id] = people.get(id) || null;
            return json(200, { results });
        }
        if (u.pathname === '/internal/identity/resolve') {
            const name = (u.searchParams.get('username') || '').toLowerCase();
            for (const p of people.values()) if (p.username.toLowerCase() === name) return json(200, p);
            return json(404, { error: 'no such person' });
        }
        if (u.pathname === '/internal/notifications/push') return json(202, { queued: true });
        throw new Error(`unexpected outbound fetch ${url}`);
    };
    const h = await H.boot({ env: { WIKI_TERMS_URL: stub.url, OV_NETWORK_INTERNAL_URL: 'https://network.test', OV_OAUTH_CLIENT_SECRET: 'shh' }, fetch: fetchImpl });
    const owner = { kind: 'user', subject: H.subject(), username: 'owner' };
    const reader = { kind: 'user', subject: H.subject(), username: 'reader' };
    for (const p of [owner, reader]) people.set(p.subject, { subject: { type: 'user', id: p.subject }, username: p.username, display_name: p.username, avatar_url: null, banned: false });
    const tok = (p) => H.userToken({ subject: p.subject, username: p.username, aud: ['openvibe.network', 'openvibe.wiki'] });
    const cite = [{ url: 'https://example.org/', title: 'Example', retrievedAt: '2026-10-01' }];
    try {
        const make = async (slug, { spaceVisibility = 'public', pageVisibility = null, body = BODY, publish = true, actor = owner } = {}) => {
            const space = await h.svc.createSpace({ name: slug, slug, visibility: spaceVisibility }, actor);
            const { page } = await h.svc.createPage(space.id, { title: 'Europa Clipper', body, summary: 'A probe on its way to Jupiter.', citations: cite, visibility: pageVisibility }, actor);
            if (publish) await h.svc.publish(page.id, {}, actor);
            return { space, page };
        };
        const read = (space, page, who = null) => H.req(h, 'GET', `/w/${space.slug}/${page.slug}`, who ? { token: tok(who) } : {});

        // 1. A page the public can see links the terms it names.
        const open = await make('terms');
        let r = await read(open.space, open.page);
        assert.strictEqual(r.status, 200, r.text.slice(0, 200));
        assert.strictEqual(linksTo(r.text, TERM_URL), 1, `the term links once, got ${linksTo(r.text, TERM_URL)}`);
        assert.ok(r.text.includes('left the pad on Tuesday morning'), 'the sentence around the link still reads as written');
        assert.ok(!block(r.text, /<blockquote>([\s\S]*?)<\/blockquote>/, 'the quote').includes(TERM_URL), 'a quoted mention does not link');
        assert.ok(!block(r.text, /<pre><code[^>]*>([\s\S]*?)<\/code><\/pre>/, 'the code').includes(TERM_URL), 'a mention in code does not link');
        assert.ok(!block(r.text, /<a href="https:\/\/example\.org\/"[^>]*>([\s\S]*?)<\/a>/, 'the existing link').includes(TERM_URL), 'a mention in an existing link does not link');
        assert.ok(!block(r.text, /<h2[^>]*>([\s\S]*?)<\/h2>/, 'the heading').includes(TERM_URL), 'a heading does not link');

        // 2. The JSON keeps the article's own words.
        const json = await H.req(h, 'GET', `/w/${open.space.slug}/${open.page.slug}.json`);
        assert.strictEqual(json.status, 200, json.text.slice(0, 200));
        assert.ok(json.json.body_markdown.includes('The Europa Clipper left the pad'), 'the JSON keeps the Markdown');
        assert.strictEqual(linksTo(json.text, TERM_URL), 0, 'the JSON is not linked');

        // 3. A page in a members-only space reads as written, for a member.
        const club = await make('club', { spaceVisibility: 'members' });
        r = await read(club.space, club.page, reader);
        assert.strictEqual(r.status, 200, r.text.slice(0, 200));
        assert.strictEqual(linksTo(r.text, TERM_URL), 0, 'a page in a members-only space does not link its terms');

        // 4. A VIP space reads as written.
        const vip = await make('vipclub', { spaceVisibility: 'vip' });
        r = await read(vip.space, vip.page, owner);
        assert.strictEqual(r.status, 200, r.text.slice(0, 200));
        assert.strictEqual(linksTo(r.text, TERM_URL), 0, 'a VIP space does not link its terms');

        // 5. A private page reads as written.
        const priv = await make('open', { pageVisibility: 'private' });
        r = await read(priv.space, priv.page, owner);
        assert.strictEqual(r.status, 200, r.text.slice(0, 200));
        assert.strictEqual(linksTo(r.text, TERM_URL), 0, 'a private page does not link its terms');

        // 6. A private space reads as written.
        const hidden = await make('secret', { spaceVisibility: 'private' });
        r = await read(hidden.space, hidden.page, owner);
        assert.strictEqual(r.status, 200, r.text.slice(0, 200));
        assert.strictEqual(linksTo(r.text, TERM_URL), 0, 'a private space does not link its terms');

        // 7. A page somebody was given access to reads as written.
        const shared = await make('shared', { pageVisibility: 'private' });
        const put = await H.req(h, 'PUT', `/api/v1/page/${shared.page.id}/share`, { headers: { 'x-requested-with': 'ov-share' }, token: tok(owner), body: { audience: 'people', members: [{ subject: { type: 'user', id: reader.subject }, role: 'viewer' }] } });
        assert.strictEqual(put.status, 200, put.text);
        r = await read(shared.space, shared.page, reader);
        assert.strictEqual(r.status, 200, r.text.slice(0, 200));
        assert.strictEqual(linksTo(r.text, TERM_URL), 0, 'a shared page does not link its terms');

        // 8. An older revision reads as written.
        await h.svc.editPage(open.page.id, { expectedRevision: 1, title: 'Europa Clipper', body: BODY + '\nA second revision names the Europa Clipper again.\n', citations: cite }, owner);
        await h.svc.publish(open.page.id, {}, owner);
        r = await H.req(h, 'GET', `/w/${open.space.slug}/${open.page.slug}?rev=1`);
        assert.strictEqual(r.status, 200, r.text.slice(0, 200));
        assert.strictEqual(linksTo(r.text, TERM_URL), 0, 'an older revision does not link its terms');

        // 9. A draft reads as written.
        const draft = await make('draft', { publish: false });
        r = await read(draft.space, draft.page, owner);
        assert.strictEqual(r.status, 200, r.text.slice(0, 200));
        assert.strictEqual(linksTo(r.text, TERM_URL), 0, 'a draft does not link its terms');

        // 10. The opt-out: a marker in the rendered body keeps the term plain.
        const linker = createTermsLinker({ baseUrl: stub.url, log: { warn() {} } });
        const opted = await linker.linkArticleBody('<p data-ov-noterms>The Europa Clipper left the pad.</p>');
        assert.ok(!opted.includes(TERM_URL), 'an opt-out keeps the term plain');
        const plain = await linker.linkArticleBody('<p>The Europa Clipper left the pad.</p>');
        assert.ok(plain.includes(TERM_URL), 'the same sentence without the opt-out links');

        console.log('wiki terms ok');
    } finally {
        await h.stop();
        stub.close();
    }
})().catch((e) => { console.error(e); process.exit(1); });
