'use strict';
/**
 * OpenVibe.Wiki page views: public counts from Media's view store (cached 60 s), real numbers only for the wiki owner,
 * shared browser client open tracking and the server count element on published public articles.
 */
const assert = require('assert');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const H = require('./helpers');

const REPLY = {
    counts: {
        crew: { views: 17, real: { people: 5, watched: 12, engaged: 3, completed: 1, watch_seconds: 60, avg_watch_seconds: 12, click_through: 0.5, bot_share: 0, by_site: [{ site: 'wiki', views: 17, watched: 12 }] } },
    },
};

(async () => {
    // Reproduce an expired timer while the clock still looks in-budget: never start the owner auth
    // or real Media fetch once the public timeout has fired (independent of wall clock granularity).
    {
        const timers = new Set();
        const isolated = { exports: {} };
        runInNewContext(readFileSync(require.resolve('../server/page-views'), 'utf8'), {
            module: isolated, require, AbortController,
            Date: { now: () => 10_000 }, performance: { now: () => 1_000 },
            setTimeout(run) { const timer = { run }; timers.add(timer); return timer; },
            clearTimeout(timer) { timers.delete(timer); },
        });
        let authCalls = 0, realCalls = 0, publicSignal;
        const viewCounts = isolated.exports.createPageViews({
            config: { mediaInternalUrl: 'http://media.test', viewsReal: true },
            tokens: { authHeaders: async () => { authCalls++; return { Authorization: 'Bearer stub-token' }; } },
            fetchImpl: async (url, { signal }) => {
                if (new URL(url).searchParams.has('real')) {
                    realCalls++;
                    return { ok: true, json: async () => ({ counts: { real: { people: 7 } } }) };
                }
                publicSignal = signal;
                return await new Promise(() => {});
            },
        });
        const awaiting = viewCounts.decorate({ id: 'pg_budget' }, { owner: 'test-owner' }, 'test-owner');
        assert.strictEqual(timers.size, 1, 'exactly the public read is pending');
        const timer = timers.values().next().value;
        timers.delete(timer);
        timer.run();
        const result = await awaiting;
        assert.ok(publicSignal.aborted, 'the timed-out public request is aborted');
        assert.strictEqual(authCalls, 0, 'the public timeout spent the owner authentication budget');
        assert.strictEqual(realCalls, 0, 'a public timeout must not start a second Media read');
        assert.strictEqual(result.views, null);
        assert.strictEqual(result.real, null);
        assert.strictEqual(result.owner, true);
    }

    const calls = [];
    let mediaUp = true;
    let pageId = null;
    const stallIds = new Set();
    const fetch = async (url, init = {}) => {
        const u = new URL(String(url));
        calls.push({ url: u.toString(), headers: init.headers || {} });
        if (u.host === 'media.test' && u.pathname === '/api/v1/views/counts') {
            if (!mediaUp) throw new Error('media down');
            const asked = u.searchParams.get('refs') ? JSON.parse(u.searchParams.get('refs')).map((r) => r.id) : [u.searchParams.get('id')];
            if (asked.some((id) => stallIds.has(id))) return await new Promise(() => { /* stalls until the renderer's budget aborts */ });
            if (u.searchParams.get('real') === '1') {
                assert.strictEqual(String((init.headers || {}).Authorization || ''), 'Bearer stub-token', 'real reads use Wiki service auth');
                return new Response(JSON.stringify({ counts: { views: 17, real: REPLY.counts.crew.real } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
            }
            const refs = JSON.parse(u.searchParams.get('refs') || '[]');
            const counts = {};
            for (const ref of refs) if (ref.id === pageId) counts[`${ref.service}:${ref.kind}:${ref.id}`] = { views: 17, peak_concurrent: 2 };
            return new Response(JSON.stringify({ counts }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        throw new Error(`unexpected outbound fetch ${url}`);
    };
    const h = await H.boot({ env: { OV_MEDIA_INTERNAL_URL: 'http://media.test', WIKI_VIEWS_REAL: '1' }, fetch });
    const alice = { kind: 'user', subject: H.subject(), staff: false };
    const bob = { kind: 'user', subject: H.subject(), staff: false };
    try {
        const space = await h.svc.createSpace({ name: 'Views', slug: 'views', visibility: 'public' }, alice);
        const made = await h.svc.createPage(space.id, { title: 'Viewed page', body: `This page is read by people. ${H.LONG}` }, alice);
        pageId = made.page.id;
        await h.svc.publish(made.page.id, { revision: made.revision.number }, alice);
        await h.svc.publish(made.page.id, { revision: made.revision.number }, alice).catch(() => {});

        // Anonymous reader: public cached count, open ref, scripts, and Media count fetch (no real=1).
        calls.length = 0;
        let r = await H.req(h, 'GET', '/w/views/viewed-page');
        assert.strictEqual(r.status, 200, r.text.slice(0, 300));
        assert.ok(r.text.includes(`<main id="main" class="wk-main" data-ov-view-open="wiki:page:${pageId}">`), 'the article\'s main names its one open ref, with no creator attribution');
        assert.ok(r.text.includes(`data-ov-view-count="wiki:page:${pageId}" data-ov-views="17"`), 'the server renders the public count in the shared place');
        assert.ok(r.text.includes('>17 views<'), 'the count reads plainly without JavaScript');
        assert.ok(/<script src="\/shared\/ov-views\.js\?v=[0-9a-f]+" defer><\/script>/.test(r.text), 'the shared view client is loaded');
        assert.ok(!r.text.includes('wiki-views.js') && !r.text.includes('OpenVibeViews.open'), 'no script of the wiki\'s own opens the page: shared does it from <main>');
        assert.match(r.headers.get('cache-control') || '', /^public, max-age=60/, 'anonymous public articles keep their public cache');
        const pubCall = calls.find((c) => c.url.includes('/api/v1/views/counts'));
        assert.ok(pubCall && pubCall.url.includes(encodeURIComponent('[{"service":"wiki","kind":"page","id":"' + pageId + '"}]')), 'public counts read the page ref');
        assert.ok(!pubCall.url.includes('real=1'));
        assert.strictEqual(pubCall.headers.Authorization, undefined, 'public count reads send no service token');
        assert.ok(!calls.some((c) => c.url.includes('real=1')));

        // The owner gets the real numbers (and a private response) through Wiki's service token.
        calls.length = 0;
        const ownerCookie = H.cookieFor(H.userToken({ subject: alice.subject, username: 'alice' }));
        r = await H.req(h, 'GET', '/w/views/viewed-page', { cookie: ownerCookie });
        assert.strictEqual(r.status, 200, r.text.slice(0, 300));
        assert.match(r.headers.get('cache-control') || '', /private, no-store/, 'an owner view with real numbers is never publicly cached');
        assert.ok(r.text.includes('data-wk-real-counts=\'') && r.text.includes('"people":5'), 'real numbers are embedded for the owner sheet');
        assert.ok(/<script src="\/js\/wiki-views\.js\?v=[0-9a-z]+" defer><\/script>/.test(r.text), 'the owner\'s real-numbers sheet is wired');
        const realCall = calls.find((c) => c.url.includes('real=1'));
        assert.ok(realCall && realCall.url.includes(`service=wiki&kind=page&id=${encodeURIComponent(pageId)}&real=1`), 'real counts are read for the owner page');
        assert.strictEqual(realCall.headers.Authorization, 'Bearer stub-token');

        // Another signed-in person gets only the public count, with no real request.
        calls.length = 0;
        const bobCookie = H.cookieFor(H.userToken({ subject: bob.subject, username: 'bob' }));
        r = await H.req(h, 'GET', '/w/views/viewed-page', { cookie: bobCookie });
        assert.strictEqual(r.status, 200);
        assert.match(r.headers.get('cache-control') || '', /private, no-store/);
        assert.ok(r.text.includes('data-ov-views="17"'));
        assert.ok(!r.text.includes('data-wk-real-counts') && !r.text.includes('wiki-views.js'), 'no real numbers are rendered for a non-owner');
        assert.ok(!calls.some((c) => c.url.includes('real=1')), 'real numbers are never fetched for a non-owner');

        // A Media outage hides the server count but keeps the page, its open ref and script working.
        const outageMade = await h.svc.createPage(space.id, { title: 'Outage page', body: `Outage page text. ${H.LONG}` }, alice);
        await h.svc.publish(outageMade.page.id, { revision: outageMade.revision.number }, alice);
        mediaUp = false;
        calls.length = 0;
        r = await H.req(h, 'GET', `/w/views/${outageMade.page.slug}`);
        assert.strictEqual(r.status, 200);
        assert.ok(r.text.includes(`data-ov-view-open="wiki:page:${outageMade.page.id}"`) && r.text.includes(`data-ov-view-count="wiki:page:${outageMade.page.id}"`));
        assert.ok(!r.text.includes('data-ov-views='), 'no invented count when Media is unreachable');
        mediaUp = true;

        // A stalled Media read is bounded by one short total budget for both public and owner reads.
        {
            const stallMade = await h.svc.createPage(space.id, { title: 'Stall page', body: `Stalled view read. ${H.LONG}` }, alice);
            await h.svc.publish(stallMade.page.id, { revision: stallMade.revision.number }, alice);
            stallIds.add(stallMade.page.id);
            calls.length = 0;
            const started = Date.now();
            r = await H.req(h, 'GET', `/w/views/${stallMade.page.slug}`, { cookie: ownerCookie });
            const elapsed = Date.now() - started;
            assert.strictEqual(r.status, 200, 'the article renders while Media stalls');
            assert.ok(elapsed < 900, `the optional stats block stays within its short budget (${elapsed} ms)`);
            assert.ok(!r.text.includes('data-ov-views=') && !r.text.includes('data-wk-real-counts'), 'no stalled stats are invented');
            const statsCalls = calls.filter((c) => c.url.includes('/api/v1/views/counts'));
            assert.strictEqual(statsCalls.length, 1, 'an exhausted budget skips the owner real read instead of starting a second wait');
        }

        // Token acquisition shares the owner stats budget: a slow token cannot overrun the cold render or read Media.
        {
            const originalAuth = h.platform.tokenClient.authHeaders.bind(h.platform.tokenClient);
            let slowAuth;
            h.platform.tokenClient.authHeaders = async () => {
                await new Promise((resolve) => { slowAuth = setTimeout(resolve, 450); });
                return { Authorization: 'Bearer stub-token' };
            };
            calls.length = 0;
            try {
                const started = Date.now();
                r = await H.req(h, 'GET', '/w/views/viewed-page', { cookie: ownerCookie });
                const elapsed = Date.now() - started;
                assert.strictEqual(r.status, 200);
                assert.ok(elapsed < 1200, `slow token retrieval is bounded with the Media read (${elapsed} ms)`);
                assert.ok(!r.text.includes('data-wk-real-counts'), 'no stalled real numbers are rendered');
                assert.ok(!calls.some((c) => c.url.includes('real=1')), 'an expired token budget makes no Media real request');
            } finally {
                if (slowAuth) clearTimeout(slowAuth);
                h.platform.tokenClient.authHeaders = originalAuth;
            }
        }

        // A draft page is not a public article: no view ref, count or tracking scripts.
        const draft = await h.svc.createPage(space.id, { title: 'Draft page', body: `Draft text. ${H.LONG}` }, alice);
        r = await H.req(h, 'GET', `/w/views/${draft.page.slug}`, { cookie: ownerCookie });
        assert.strictEqual(r.status, 200);
        assert.ok(!r.text.includes('data-ov-view-open=') && !r.text.includes('data-ov-view-count') && !r.text.includes('data-ov-view='));
        assert.ok(!r.text.includes('data-wk-owner='));
        assert.ok(!r.text.includes('ov-views.js') && !r.text.includes('wiki-views.js'));

        // Real numbers stay off until WIKI_VIEWS_REAL=1 (Media's svc:wiki gate deployed); no real request is made.
        {
            let disabledCalls = 0;
            const disabled = require('../server/page-views').createPageViews({
                config: { mediaInternalUrl: 'http://media.test', viewsReal: false },
                fetchImpl: async () => { disabledCalls++; return { ok: true, json: async () => ({ counts: { 'wiki:page:pg_disabled': { views: 5 } } }) }; },
                tokens: { authHeaders: async () => ({ Authorization: 'Bearer stub-token' }) },
            });
            const out = await disabled.decorate({ id: 'pg_disabled' }, { owner: alice.subject }, alice.subject);
            assert.strictEqual(out.views, 5);
            assert.strictEqual(out.real, null);
            assert.strictEqual(disabledCalls, 1, 'real counts stay disabled by default without a Media real request');
        }

        console.log('page-views: public counts, owner real numbers, cached reads, outage fallback and draft exclusion ok');
    } finally {
        await h.stop();
    }
})().catch((err) => { console.error(err); process.exit(1); });
