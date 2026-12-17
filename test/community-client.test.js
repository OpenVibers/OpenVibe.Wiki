'use strict';
/**
 * Wiki's discussion reads and posts through openvibe-sdk/community (plan 10r step 2, 12-17): against a
 * stand-in Community and Network, getThread reads with Reviews' service token (as the member when signed
 * in, the visitor's address forwarded), addComment posts as the person, and failures keep their
 * IntegrationError status, code and words.
 *
 *   node test/community-client.test.js
 */
const assert = require('assert');
const http = require('http');
const { createPlatform, IntegrationError } = require('../server/integrations/platform');

const seen = [];
const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
        seen.push({ method: req.method, url: req.url, auth: req.headers.authorization || null, subject: req.headers['x-ov-subject'] || null, forwardedFor: req.headers['x-forwarded-for'] || null, body });
        const json = (status, o) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
        if (req.url === '/oauth/token') return json(200, { access_token: 'tokc1', token_type: 'Bearer', expires_in: 3600 });
        if (req.method === 'GET' && req.url === '/api/v1/comments/threads/cth_X?limit=50') return json(200, { thread: { id: 'cth_X' }, comments: [{ id: 1, message: 'hi' }], next_cursor: null });
        if (req.method === 'GET' && req.url.startsWith('/api/v1/comments/threads/cth_GONE')) return json(404, { code: 'not_found', detail: 'no such thread' });
        if (req.method === 'GET' && req.url.startsWith('/api/v1/comments/threads/cth_ERR')) return json(500, { code: ' exploded '.trim(), detail: 'boom' });
        if (req.method === 'POST' && req.url === '/api/v1/comments/threads/cth_X/comments') {
            const parsed = JSON.parse(body);
            if (parsed.message === 'spam') return json(422, { code: 'comments.refused', detail: 'That looks like spam' });
            return json(201, { comment: { id: 2, message: parsed.message } });
        }
        json(404, { code: 'not_found' });
    });
});

(async () => {
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${server.address().port}`;
    const db = { query: async () => ({ rows: [] }), tx: async (fn) => fn(db) };
    const config = { oauth: { clientId: 'wiki', clientSecret: 'secret' }, networkInternalUrl: url, communityInternalUrl: url, vip: { internalUrl: url } };
    const platform = createPlatform({ config, db, log: { warn() {} } });
    const subject = 'usr_01M9PEV4SRA6K394AM27781Q4X';
    try {
        assert.strictEqual(platform.community.configured, true);
        const page = await platform.community.getThread('cth_X', { subject, ip: '203.0.113.9' });
        assert.strictEqual(page.comments[0].message, 'hi');
        const read = seen.find((r) => r.method === 'GET' && r.url.includes('cth_X'));
        assert.strictEqual(read.auth, 'Bearer tokc1', 'Wiki’s service token');
        assert.strictEqual(read.subject, subject, 'as the member');
        assert.strictEqual(read.forwardedFor, '203.0.113.9', 'the visitor’s address is forwarded');
        await assert.rejects(platform.community.getThread('cth_GONE'), (e) => e instanceof IntegrationError && e.status === 404 && e.code === 'thread.not_found');
        await assert.rejects(platform.community.getThread('cth_ERR'), (e) => e.status === 503 && e.code === 'discussion.unavailable' && e.message === 'Community answered 500');

        const out = await platform.community.addComment('cth_X', { subject, message: 'x'.repeat(6000), ip: '203.0.113.9' });
        assert.strictEqual(out.comment.message.length, 5000, 'the 5000-char cap still applies before sending');
        const post = seen.find((r) => r.method === 'POST' && r.url.endsWith('/comments'));
        assert.strictEqual(post.subject, subject);
        assert.strictEqual(post.forwardedFor, '203.0.113.9');
        const before = seen.length;
        await assert.rejects(platform.community.addComment('cth_X', { subject: 'not-a-person', message: 'hi' }),
            (e) => e.status === 403 && e.code === 'wiki.person_required');
        assert.strictEqual(seen.length, before, 'no call is made for a missing person');
        await assert.rejects(platform.community.addComment('cth_X', { subject, message: 'spam' }),
            (e) => e.status === 422 && e.code === 'comments.refused' && /spam/.test(e.message), 'a refusal keeps its status, code and words');

        const dead = createPlatform({ config: { ...config, communityInternalUrl: 'http://127.0.0.1:1' }, db, log: { warn() {} } });
        await assert.rejects(dead.community.addComment('cth_X', { subject, message: 'hi' }),
            (e) => e.status === 503 && e.code === 'discussion.unavailable' && e.message === 'Community did not answer', 'unreachable is the discussion 503');
        await assert.rejects(dead.community.getThread('cth_X'),
            (e) => e.status === 503 && e.code === 'upstream.unavailable', 'an unreachable read keeps its upstream wording');
        console.log('community-client: a member read with the service token, a capped comment with the address forwarded, refusals kept');
    } finally { server.close(); }
})().catch((e) => { console.error(e); process.exit(1); });
