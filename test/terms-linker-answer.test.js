'use strict';
/**
 * The terms linker trusts only a real registry answer (server/terms-linker.js): a 200 maintenance or
 * status body, or a list shorter than its own count, keeps the last good links and waits like an outage;
 * a valid empty list does unlink; a good answer afterwards brings the links back.
 */
const assert = require('assert');
const { createTermsLinker, registryTerms } = require('../server/terms-linker');

const TERM_URL = 'https://openvibe.wiki/europa-clipper';
const BODY = 'The Europa Clipper left the pad on Tuesday morning.';
const TERM = { id: 'europa-clipper', label: 'Europa Clipper', url: TERM_URL, kind: 'concept', site: 'wiki' };
const GOOD = { version: 't1', count: 1, terms: [TERM] };

/** A registry whose next 200 answer the test sets by hand; it counts what it was asked. */
function registry(body) {
    const state = { asks: 0, body };
    state.fetch = async () => {
        state.asks += 1;
        const answer = state.body;
        return new Response(JSON.stringify(answer), { status: 200 });
    };
    return state;
}

function setup(body) {
    const c = { at: 1000000 };
    const reg = registry(body);
    const l = createTermsLinker({ baseUrl: 'https://registry.test', fetchImpl: reg.fetch, now: () => c.at, log: { warn: () => {} } });
    return { c, reg, l, linked: async () => (await l.linkArticleBody(BODY)).includes('href="' + TERM_URL + '"') };
}

(async () => {
    // The validator: a terms list (with a matching count when one is given), nothing else.
    assert.deepStrictEqual(registryTerms(GOOD), [TERM]);
    assert.deepStrictEqual(registryTerms({ version: 't2', count: 0, terms: [] }), [], 'a valid empty list is an answer');
    assert.deepStrictEqual(registryTerms({ terms: [TERM] }), [TERM], 'count is optional');
    for (const bad of [null, 'maintenance', [], { status: 'maintenance' }, { version: 't1', terms: 'none' }, { version: 't1', count: 3, terms: [TERM] }]) {
        assert.strictEqual(registryTerms(bad), null, 'not a registry answer: ' + JSON.stringify(bad));
    }

    // Maintenance and partial bodies keep the last good links and back off like an outage.
    for (const bad of [{ status: 'maintenance' }, { version: 't9', count: 2, terms: [TERM] }]) {
        const { c, reg, linked } = setup(GOOD);
        assert.ok(await linked(), 'the term links while the registry answers');
        reg.body = bad;
        c.at += 6 * 60 * 1000;
        assert.ok(await linked(), 'the last good links stay after ' + JSON.stringify(bad));
        const asked = reg.asks;
        c.at += 10 * 1000;
        await linked();
        assert.strictEqual(reg.asks, asked, 'the registry is not asked again before its wait is over');
    }

    // A registry that only ever answered a status body leaves the page unlinked, never broken.
    {
        const { linked } = setup({ status: 'maintenance' });
        assert.ok(!(await linked()), 'no links without a real answer');
    }

    // A valid empty list unlinks; a good answer afterwards brings the links back.
    {
        const { c, reg, linked } = setup(GOOD);
        assert.ok(await linked());
        reg.body = { version: 't2', count: 0, terms: [] };
        c.at += 6 * 60 * 1000;
        assert.ok(!(await linked()), 'a valid empty registry unlinks the page');
        reg.body = GOOD;
        c.at += 6 * 60 * 1000;
        assert.ok(await linked(), 'the links come back with the next good answer');
    }

    console.log('terms linker: only a real registry answer replaces the links');
})().catch((err) => { console.error(err); process.exit(1); });
