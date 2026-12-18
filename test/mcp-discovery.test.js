'use strict';

const assert = require('node:assert/strict');
const { createApp } = require('../server/app');
const descriptor = require('../server/agent-descriptor');
const { load } = require('../server/config');

(async () => {
    // Discoverability does not use wiki page data. Use the real HTTP application and
    // middleware ordering, with no database, real network credentials, or outbound calls.
    const config = load({ NODE_ENV: 'test', BASE_URL: 'https://openvibe.wiki' });
    const app = createApp({
        config, svc: {}, viewers: {},
        platform: { outbox: { counts: () => ({ pending: 0, rejected: 0 }) } },
        keys: {}, db: {}, rateLimits: false,
        fetchImpl: async () => { throw new Error('discovery must not fetch upstream'); },
    });
    const http = app.listen(0, '127.0.0.1');
    try {
        await new Promise((resolve, reject) => http.once('listening', resolve).once('error', reject));
        const request = (path, options) => fetch(`http://127.0.0.1:${http.address().port}${path}`, options);

        const json = await request('/.well-known/mcp.json');
        assert.equal(json.status, 200);
        assert.match(json.headers.get('content-type'), /^application\/json/);
        const card = await json.json();
        assert.equal(card.site, descriptor.site, 'the established JSON card identifies the site');
        assert.equal(card.agentCard, `${config.baseUrl}/.well-known/agent.json`);
        assert.ok(card.servers.some(s => s.url === descriptor.mcp.url && s.transport === descriptor.mcp.transport), 'the established server is advertised');
        assert.equal(json.headers.get('access-control-allow-origin'), '*');

        const alias = await request('/.well-known/mcp');
        assert.equal(alias.status, 200);
        assert.deepEqual(await alias.json(), card, 'the legacy discovery alias has the exact JSON contract');

        const manifest = await request('/.well-known/agent.json');
        assert.equal(manifest.status, 200);
        assert.deepEqual((await manifest.json()).mcp, descriptor.mcp);

        const md = await request('/.well-known/mcp.md');
        assert.equal(md.status, 200);
        assert.match(md.headers.get('content-type'), /^text\/markdown/);
        const body = await md.text();
        assert.ok(body.includes(descriptor.mcp.url) && body.includes(descriptor.mcp.transport), 'Markdown uses the same endpoint and transport');
        assert.ok(body.includes(`${config.baseUrl}/.well-known/mcp.json`) && body.includes('".md"'), 'Markdown links the authoritative card and the public page twins');
        assert.ok(!body.includes('https://connect.openvibe.network/mcp'), 'no competing discovery URL');
        console.log('mcp-discovery: canonical JSON, alias and agent card preserved; Markdown agrees');
    } finally {
        await new Promise(resolve => http.close(resolve));
    }
})().catch(err => { console.error(err); process.exitCode = 1; });
