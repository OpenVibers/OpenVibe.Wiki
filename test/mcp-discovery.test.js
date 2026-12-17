'use strict';
const assert=require('assert'); const H=require('./helpers');
(async()=>{const h=await H.boot(); try{
 const j=await H.req(h,'GET','/.well-known/mcp.json');
 assert.strictEqual(j.status,200); assert.match(j.headers.get('content-type')||'',/^application\/json/);
 const body=JSON.parse(j.text); assert.strictEqual(body.name,'OpenVibe.Wiki'); assert.strictEqual(body.mcpServers.openvibe.url,'https://connect.openvibe.network/mcp'); assert.strictEqual(body.mcpServers.openvibe.transport,'streamable-http');
 const m=await H.req(h,'GET','/.well-known/mcp.md');
 assert.strictEqual(m.status,200); assert.match(m.headers.get('content-type')||'',/^text\/markdown/);
 assert.ok(m.text.includes('https://connect.openvibe.network/mcp')); assert.ok(m.text.includes('".md"'));
 console.log('mcp-discovery ok');
} finally { await h.stop(); }})().catch(e=>{console.error(e);process.exit(1)});
