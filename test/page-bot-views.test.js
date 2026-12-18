'use strict';
/**
 * Wiki crawler views (views plan): a crawler fetching a published public wiki page queues one Media bot event
 * (ref wiki:page:<id>, how 'bot', agent, 0 s) with Wiki's service token; one per agent, page and hour; a person's
 * browser and drafts queue none; a failed send never changes the page.
 */
const assert = require('assert');
const H = require('./helpers');

const GOOGLE = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Googlebot/2.1; +http://www.google.com/bot.html) Chrome/156.0.0.0 Safari/537.36';
const BING = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm) Chrome/116.0.1938.76 Safari/537.36';
const BROWSER = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36';
const tick = () => new Promise((r) => setImmediate(r));
const waitFor = async (fn, ms = 1000) => {
    const end = Date.now() + ms;
    while (!fn()) {
        if (Date.now() > end) throw new Error('timed out waiting for the bot view request');
        await new Promise((r) => setTimeout(r, 5));
    }
};

(async () => {
    const pvModule = require('../server/page-views');
    const { createPageViews, crawlerAgent } = pvModule;

    assert.deepStrictEqual(
        [GOOGLE, BING, 'GPTBot/1.0', 'ClaudeBot/1.0', 'Discordbot/2.0', 'Twitterbot/1.0', 'facebookexternalhit/1.1', 'Slackbot-LinkExpanding 1.0', 'TelegramBot (like TwitterBot)', 'SomeNewBot/1.0']
            .map(crawlerAgent),
        ['Googlebot', 'bingbot', 'GPTBot', 'ClaudeBot', 'Discordbot', 'Twitterbot', 'facebookexternalhit', 'Slackbot', 'TelegramBot', 'SomeNewBot'],
    );
    assert.strictEqual(crawlerAgent(BROWSER), null, 'a person\'s browser is never a bot');
    assert.strictEqual(crawlerAgent(''), null);

    // noteBotView: fire-and-forget, once per agent and page an hour, failures swallowed.
    {
        const pv = createPageViews({ config: { mediaInternalUrl: 'http://media.test' }, fetchImpl: async () => ({ ok: true }), tokens: { authHeaders: async () => ({ Authorization: 'Bearer stub-token' }) } });
        const sent = [];
        let clock = 1_700_000_000_000;
        const req = (ua) => ({ method: 'GET', headers: { 'user-agent': ua } });
        const send = async (...args) => { sent.push(args); };
        assert.strictEqual(pv.noteBotView(req(GOOGLE), { id: 'pg_1' }, { send, now: () => clock }), true);
        await tick();
        assert.deepStrictEqual(sent, [['pg_1', 'Googlebot']]);
        assert.strictEqual(pv.noteBotView(req(GOOGLE), { id: 'pg_1' }, { send, now: () => clock }), false, 'second fetch in the hour is skipped');
        await tick();
        assert.strictEqual(sent.length, 1);
        assert.strictEqual(pv.noteBotView(req(BROWSER), { id: 'pg_1' }, { send, now: () => clock }), false, 'a browser sends nothing');
        assert.strictEqual(pv.noteBotView(({ method: 'POST', headers: { 'user-agent': GOOGLE } }), { id: 'pg_1' }, { send, now: () => clock }), false, 'only page reads');
        assert.strictEqual(pv.noteBotView(req(GOOGLE), { id: 'pg_2' }, { send, now: () => clock }), true, 'another page');
        await tick();
        assert.strictEqual(sent.length, 2);
        assert.strictEqual(pv.noteBotView(req(GOOGLE), { id: 'pg_3' }, { send: async () => { throw new Error('Media down'); }, now: () => clock }), true);
        await tick();
        clock += pvModule.BOT_VIEW_GAP_MS + 1;
        assert.strictEqual(pv.noteBotView(req(GOOGLE), { id: 'pg_1' }, { send, now: () => clock }), true, 'an hour later sends again');
        await tick();
        assert.strictEqual(sent.length, 3);
    }

    const posts = [];
    const fetch = async (url, init = {}) => {
        const u = new URL(String(url));
        if (u.host === 'media.test' && u.pathname === '/api/v1/views' && (init.method || 'GET') === 'POST') {
            posts.push({ url: u.toString(), method: init.method, headers: init.headers || {}, body: JSON.parse(init.body) });
            return new Response(JSON.stringify({ results: [{ accepted: true, public: true, reason: 'bot' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (u.host === 'media.test' && u.pathname === '/api/v1/views/counts') {
            return new Response(JSON.stringify({ counts: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        throw new Error(`unexpected outbound fetch ${url}`);
    };
    const h = await H.boot({ env: { OV_MEDIA_INTERNAL_URL: 'http://media.test' }, fetch });
    const alice = { kind: 'user', subject: H.subject(), staff: false };
    try {
        const space = await h.svc.createSpace({ name: 'Bots', slug: 'bots', visibility: 'public' }, alice);
        const made = await h.svc.createPage(space.id, { title: 'Crawler page', body: `A page crawlers may fetch. ${H.LONG}` }, alice);
        await h.svc.publish(made.page.id, { revision: made.revision.number }, alice);
        const pageId = made.page.id;

        let r = await H.req(h, 'GET', '/w/bots/crawler-page', { headers: { 'user-agent': GOOGLE } });
        assert.strictEqual(r.status, 200, r.text.slice(0, 300));
        await waitFor(() => posts.length === 1);
        assert.strictEqual(posts[0].url, 'http://media.test/api/v1/views');
        assert.strictEqual(posts[0].headers.Authorization, 'Bearer stub-token', 'uses Wiki\'s service token');
        assert.match(posts[0].headers['Content-Type'] || '', /^application\/json/);
        assert.deepStrictEqual(posts[0].body, {
            events: [{ ref: { service: 'wiki', kind: 'page', id: pageId, site: 'wiki' }, how: 'bot', agent: 'Googlebot', seconds: 0 }],
        });

        r = await H.req(h, 'GET', '/w/bots/crawler-page', { headers: { 'user-agent': GOOGLE } });
        assert.strictEqual(r.status, 200);
        await new Promise((resolve) => setTimeout(resolve, 25));
        assert.strictEqual(posts.length, 1, 'the same crawler and page inside the hour sends nothing new');

        r = await H.req(h, 'GET', '/w/bots/crawler-page', { headers: { 'user-agent': BING } });
        assert.strictEqual(r.status, 200);
        await waitFor(() => posts.length === 2);
        assert.strictEqual(posts[1].body.events[0].agent, 'bingbot');

        r = await H.req(h, 'GET', '/w/bots/crawler-page', { headers: { 'user-agent': BROWSER } });
        assert.strictEqual(r.status, 200);
        await new Promise((resolve) => setTimeout(resolve, 25));
        assert.strictEqual(posts.length, 2, 'a person\'s browser sends no bot view');

        // A draft is not a published public article: no bot view.
        const draft = await h.svc.createPage(space.id, { title: 'Draft crawler page', body: `Draft text. ${H.LONG}` }, alice);
        const ownerCookie = H.cookieFor(H.userToken({ subject: alice.subject, username: 'alice' }));
        r = await H.req(h, 'GET', `/w/bots/${draft.page.slug}`, { headers: { 'user-agent': GOOGLE }, cookie: ownerCookie });
        assert.strictEqual(r.status, 200, r.text.slice(0, 200));
        await new Promise((resolve) => setTimeout(resolve, 25));
        assert.strictEqual(posts.length, 2, 'a draft queues no bot view');

        console.log('page bot views: crawler detection, service-token bot event, hourly dedupe and draft exclusion ok');
    } finally {
        await h.stop();
    }
})().catch((err) => { console.error(err); process.exit(1); });
