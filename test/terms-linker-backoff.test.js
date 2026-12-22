'use strict';
/**
 * The terms linker's registry refresh (server/terms-linker.js): a registry that is down is not asked again
 * before its wait is over, the wait grows while the outage lasts, a fresh answer resets it, and the page
 * reads the same either way - the stale copy while the registry is away, unlinked while there is none.
 */
const assert = require('assert');
const { createTermsLinker } = require('../server/terms-linker');

const TERM_URL = 'https://openvibe.wiki/europa-clipper';
const BODY = 'The Europa Clipper left the pad on Tuesday morning.';

/** A clock the test moves by hand. */
function clock(at = 1000000) {
    const c = { at };
    c.now = () => c.at;
    c.advance = (ms) => { c.at += ms; };
    return c;
}

/** The registry: it answers with one term, or it is away; it counts what it was asked. */
function registry({ away = false } = {}) {
    const state = { asks: 0, away };
    state.fetch = async () => {
        state.asks += 1;
        if (state.away) throw new Error('the registry is away');
        return {
            ok: true,
            status: 200,
            json: async () => ({
                version: 't1',
                count: 1,
                terms: [{ id: 'europa-clipper', label: 'Europa Clipper', aliases: ['Europa Clipper'], url: TERM_URL, kind: 'concept', site: 'wiki', summary: 'A probe on its way to Jupiter.' }],
            }),
        };
    };
    return state;
}

/** The linker over a registry and a clock, with the warnings out of the way. */
function linker(reg, c) {
    return createTermsLinker({ baseUrl: 'https://registry.test', fetchImpl: reg.fetch, now: c.now, log: { warn: () => {} } });
}

(async () => {
    // A registry that is down is not asked again before its wait is over.
    {
        const c = clock();
        const reg = registry({ away: true });
        const l = linker(reg, c);
        for (let i = 0; i < 5; i++) await l.linkArticleBody(BODY);
        assert.strictEqual(reg.asks, 1, 'the registry is asked once while it is down');
    }

    // The wait grows while the outage lasts: half a minute, then a minute.
    {
        const c = clock();
        const reg = registry({ away: true });
        const l = linker(reg, c);
        await l.linkArticleBody(BODY);
        c.advance(29000);
        await l.linkArticleBody(BODY);
        assert.strictEqual(reg.asks, 1, 'the first wait is 30 seconds');
        c.advance(2000);
        await l.linkArticleBody(BODY);
        assert.strictEqual(reg.asks, 2, 'the registry is asked again after the first wait');
        c.advance(30000);
        await l.linkArticleBody(BODY);
        assert.strictEqual(reg.asks, 2, 'the second wait is longer than the first');
        c.advance(31000);
        await l.linkArticleBody(BODY);
        assert.strictEqual(reg.asks, 3, 'the registry is asked again after the longer wait');
    }

    // A fresh answer resets the wait: the next refresh is the normal one.
    {
        const c = clock();
        const reg = registry({ away: true });
        const l = linker(reg, c);
        await l.linkArticleBody(BODY);
        c.advance(31000);
        reg.away = false;
        await l.linkArticleBody(BODY);
        const asked = reg.asks;
        c.advance(60000);
        await l.linkArticleBody(BODY);
        assert.strictEqual(reg.asks, asked, 'a fresh answer waits for the normal refresh');
        c.advance(4 * 60 * 1000);
        await l.linkArticleBody(BODY);
        assert.strictEqual(reg.asks, asked + 1, 'the registry is refreshed after the normal interval');
    }

    // The page reads the same while the registry is away: the stale copy, and unlinked while there is none.
    {
        const c = clock();
        const reg = registry();
        const l = linker(reg, c);
        const linked = await l.linkArticleBody(BODY);
        assert.ok(linked.includes('href="' + TERM_URL + '"'), 'the term links while the registry answers');
        reg.away = true;
        c.advance(6 * 60 * 1000);
        const stale = await l.linkArticleBody(BODY);
        assert.ok(stale.includes('href="' + TERM_URL + '"'), 'the stale copy is served while the registry is away');
        const never = linker(registry({ away: true }), clock());
        const empty = await never.linkArticleBody(BODY);
        assert.ok(!empty.includes('href='), 'a registry that never answered leaves the page unlinked');
    }

    console.log('terms linker: the registry refresh backs off while it is down');
})().catch((err) => { console.error(err); process.exit(1); });
