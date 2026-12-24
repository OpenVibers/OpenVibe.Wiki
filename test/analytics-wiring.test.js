'use strict';
/**
 * Wiki is wired to openvibe-sdk's analytics.forService (the SDK keeps the long test of the collector itself): with the
 * ingest configured, a request under the /api/v1 mount is counted as its full template for site wiki.test, sent with a
 * Network service token scoped network.analytics.ingest when the lifecycle stops (the last close step), and carries no
 * raw address, slug or query. In a restore drill (WIKI_DRILL=1) nothing is mounted and nothing is sent.
 */
const assert = require('assert');
const crypto = require('crypto');
const H = require('./helpers');

const NETWORK = 'https://network.test';
const INGEST = `${NETWORK}/api/v1/analytics/ingest`;
const env = (extra = {}) => ({
    ANALYTICS_INGEST_URL: INGEST, ANALYTICS_VISITOR_KEY: crypto.randomBytes(32).toString('base64url'),
    OV_OAUTH_CLIENT_SECRET: 'wiki-secret', OV_NETWORK_INTERNAL_URL: NETWORK, ...extra,
});

function stubNetwork() {
    const seen = { tokens: [], batches: [] };
    const fetch = async (url, init = {}) => {
        const u = String(url);
        if (u === `${NETWORK}/oauth/token`) {
            seen.tokens.push(String(init.body || ''));
            return new Response(JSON.stringify({ access_token: 'ingest-token', token_type: 'Bearer', expires_in: 300 }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (u === INGEST) {
            seen.batches.push({ auth: new Headers(init.headers).get('authorization'), body: String(init.body) });
            return new Response(JSON.stringify({ accepted: 1 }), { status: 202, headers: { 'Content-Type': 'application/json' } });
        }
        throw new Error(`unexpected outbound fetch ${u}`);
    };
    return { seen, fetch };
}

(async () => {
    {
        const net = stubNetwork();
        const h = await H.boot({ env: env(), fetch: net.fetch });
        let stopped = false;
        try {
            assert.strictEqual(typeof h.app.locals.traffic, 'function', 'the collector is mounted');
            const r = await H.req(h, 'GET', '/api/v1/spaces/hidden-slug-7?q=private-words', { headers: { 'X-Forwarded-For': '203.0.113.77' } });
            assert.strictEqual(r.status, 404);
            await h.stop();
            stopped = true;
            assert.strictEqual(net.seen.batches.length, 1, 'the stop delivers the counted request');
            const [batch] = net.seen.batches;
            assert.strictEqual(batch.auth, 'Bearer ingest-token');
            assert.match(net.seen.tokens[0], /network\.analytics\.ingest/);
            const events = JSON.parse(batch.body).events.filter((e) => e.route === '/api/v1/spaces/:space');
            assert.strictEqual(events.length, 1, `counted as /api/v1/spaces/:space (got ${batch.body})`);
            assert.strictEqual(events[0].site, 'wiki.test');
            assert.strictEqual(events[0].status, 404);
            assert.ok(events[0].visitor, 'a trusted proxied address gives a visitor hash');
            for (const raw of ['203.0.113.77', 'hidden-slug-7', 'private-words']) assert.ok(!batch.body.includes(raw), `no ${raw} in the batch`);
        } finally {
            if (!stopped) await h.stop();
        }
    }
    {
        const net = stubNetwork();
        const h = await H.boot({ env: env({ WIKI_DRILL: '1' }), fetch: net.fetch });
        try {
            assert.strictEqual(h.app.locals.traffic, null, 'a restore drill mounts nothing');
            assert.strictEqual((await H.req(h, 'GET', '/api/v1/spaces')).status, 200);
        } finally {
            await h.stop();
        }
        assert.deepStrictEqual(net.seen, { tokens: [], batches: [] }, 'a drill sends nothing');
    }
    console.log('analytics wiring ok');
})().catch((err) => { console.error(err); process.exit(1); });
