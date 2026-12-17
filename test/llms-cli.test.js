'use strict';
// Task AX: Wiki MCP discovery, command-line recipes run on fixtures, and llms/llms-full agent links.
const assert = require('assert');
const { execFileSync } = require('child_process');
const express = require('express');
const { createMachine } = require('../server/http/machine');
const H = require('./helpers');

const jq = (selector, body) => JSON.parse(execFileSync('jq', ['-c', selector], { input: body, encoding: 'utf8' }).trim());

(async () => {
    const h = await H.boot({ env: { BASE_URL: 'https://openvibe.wiki' } });
    const owner = { kind: 'user', subject: H.subject(), staff: false };
    try {
        const space = await h.svc.createSpace({ name: 'Notes', slug: 'notes' }, owner);
        const cite = [{ url: 'https://example.org/a', retrievedAt: '2026-09-20T00:00:00Z' }];
        const { page } = await h.svc.createPage(space.id, { title: 'Open page', body: H.LONG, citations: cite }, owner);
        await h.svc.publish(page.id, {}, owner);

        const agent = await H.req(h, 'GET', '/.well-known/agent.json');
        assert.strictEqual(agent.status, 200);
        const manifest = agent.json;
        assert.strictEqual(manifest.id, 'wiki');
        assert.strictEqual(manifest.mcp.url, 'https://openvibe.services/mcp');
        assert.strictEqual(manifest.mcp.transport, 'streamable-http');
        const mcp = await H.req(h, 'GET', '/.well-known/mcp.json');
        assert.strictEqual(mcp.status, 200);
        assert.match(mcp.headers.get('content-type') || '', /^application\/json/);
        const card = mcp.json;
        assert.strictEqual(card.site, 'openvibe.wiki');
        assert.ok(card.servers.some((s) => s.url === 'https://openvibe.services/mcp' && s.transport === 'streamable-http'), 'network MCP server listed');
        assert.strictEqual(card.agentCard, 'https://openvibe.wiki/.well-known/agent.json');

        const llmsRes = await H.req(h, 'GET', '/llms.txt');
        assert.strictEqual(llmsRes.status, 200);
        const llms = llmsRes.text;
        assert.strictEqual((llms.match(/## Command line/g) || []).length, 1, 'one Command line section');
        assert.ok(llms.includes('curl -fsS "https://openvibe.wiki/api/v1/spaces" | jq \'.spaces | length\''), 'spaces recipe');
        assert.ok(llms.includes('curl -fsS "https://openvibe.wiki/api/v1/spaces" | jq \'.spaces[0] | {name, slug}\''), 'space recipe');
        assert.ok(llms.includes('curl -fsS "https://openvibe.wiki/api/v1/search?q=Open" | jq'), 'search recipe');
        assert.ok(llms.includes('-H "Accept: text/markdown" "https://openvibe.wiki/" | head -20'), 'Markdown recipe');
        assert.ok(llms.includes('https://openvibe.wiki/.well-known/agent.json'), 'agent descriptor linked');
        assert.ok(llms.includes('https://openvibe.wiki/.well-known/mcp.json'), 'MCP card linked');
        assert.ok(llms.includes('https://openvibe.wiki/openapi.json'), 'OpenAPI linked');
        assert.ok(llms.includes('https://openvibe.network/agents'), 'network front door linked');
        assert.ok(llms.includes('\n## Optional\n') && llms.lastIndexOf('\n## ') === llms.indexOf('\n## Optional\n'), 'Optional remains last');
        assert.ok(!llms.includes('https://openvibe.wiki/auth/'), 'no private auth path');

        const spacesRes = await H.req(h, 'GET', '/api/v1/spaces');
        assert.strictEqual(spacesRes.status, 200);
        const spacesBody = spacesRes.json;
        assert.ok(spacesBody.spaces.some((s) => s.slug === 'notes'));
        assert.strictEqual(jq('.spaces | length', spacesRes.text), spacesBody.spaces.length, 'spaces recipe count matches fixture');

        assert.deepStrictEqual(jq('.spaces[0] | {name, slug}', spacesRes.text), {
            name: spacesBody.spaces[0].name, slug: spacesBody.spaces[0].slug,
        }, 'space recipe selector extracts fixture fields');
        assert.strictEqual(spacesBody.spaces[0].slug, 'notes');

        const searchRes = await H.req(h, 'GET', '/api/v1/search?q=Open');
        assert.strictEqual(searchRes.status, 200);
        const searchBody = searchRes.json;
        assert.ok(searchBody.results.length > 0);
        assert.deepStrictEqual(jq('.results[0] | {title, slug}', searchRes.text), {
            title: searchBody.results[0].title, slug: searchBody.results[0].slug,
        }, 'search recipe selector extracts first fixture result');

        const md = await H.req(h, 'GET', '/', { headers: { accept: 'text/markdown' } });
        assert.strictEqual(md.status, 200);
        assert.match(md.headers.get('content-type') || '', /^text\/markdown/);
        assert.match(md.text, /^---\ntitle: /);
        assert.ok(md.text.includes('# '), 'home Markdown twin answers the documented request');

        const fullRes = await H.req(h, 'GET', '/llms-full.txt');
        assert.strictEqual(fullRes.status, 200);
        assert.ok(fullRes.text.includes('Command line') && fullRes.text.includes('curl -fsS "https://openvibe.wiki/api/v1/spaces" | jq'), 'llms-full includes recipes');
        // A large page list outgrows the 512 KiB cap: keep the recipes first and assert they survive truncation.
        const hugePages = Array.from({ length: 1600 }, (_, i) => ({
            space: { id: 's1', slug: 'notes', name: 'Notes', description: 'A wiki' },
            page: { id: String(i), slug: `page-${i}`, revision_published_at: 1700000000000 },
            rev: { fields: { title: `Page ${i}`, summary: 'x'.repeat(420) }, content: 'body' },
            decision: { indexable: true },
        }));
        const fake = {
            publishedPublic: async () => hugePages,
            listSpaces: async () => [{ id: 's1', slug: 'notes', name: 'Notes', description: 'A wiki', visibility: 'public', updated_at: 1700000000000 }],
            spacePath: (s) => `/s/${s.slug}`,
            pageUrl: (s, p) => `https://openvibe.wiki/w/${s.slug}/${p.slug}`,
        };
        const app = express();
        app.use(createMachine({ svc: fake, config: { baseUrl: 'https://openvibe.wiki' } }));
        const srv = app.listen(0, '127.0.0.1');
        await new Promise((r) => srv.once('listening', r));
        try {
            const res = await fetch(`http://127.0.0.1:${srv.address().port}/llms-full.txt`);
            const full = await res.text();
            assert.strictEqual(res.status, 200);
            assert.ok(Buffer.byteLength(full) <= 512 * 1024, 'llms-full stays within its byte cap');
            assert.ok(full.includes('## Command line') && full.includes('curl -fsS "https://openvibe.wiki/api/v1/spaces" | jq'), 'recipes survive a large page list');
            assert.ok(full.indexOf('## Command line') < full.indexOf('## Wikis'), 'recipes come before the truncated pages');
            assert.ok(full.indexOf('Page 0') < full.length && !full.includes('Page 1599'), 'large page list is truncated after the recipes');
        } finally {
            await new Promise((r) => srv.close(r));
        }
        console.log('llms cli ok');
    } finally {
        await h.stop();
    }
})().catch((err) => { console.error(err); process.exit(1); });
