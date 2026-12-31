'use strict';
// Both public term-registry readers share the same byte and raw entry ceiling.
// These fixtures are only invented public term metadata and real local Response bodies; no app or network.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Readable } = require('node:stream');
const { createTermsLinker } = require('../server/terms-linker');
const { createTermsClient } = require('../server/wiki/terms');

const MAX_BYTES = 2 * 1024 * 1024; // As the shared registry reader.
const MAX_TERMS = 10_000; // As openvibe-shared/ov-terms.
const TERM_URL = 'https://openvibe.wiki/fixture-orchard';
const TERM = { id: 'fixture-orchard', label: 'Sample Orchard', url: TERM_URL, summary: 'A café in an invented glossary.', site: 'wiki', kind: 'concept' };
const GOOD = { version: 'fixture-a', count: 1, terms: [TERM] };
const HTML = '<p>The Sample Orchard is a place in this sample article.</p>';
const isLinked = (html) => html.includes('href="' + TERM_URL + '"');
const exactBytes = (n) => {
    const raw = Buffer.from(JSON.stringify(GOOD), 'utf8');
    assert.ok(n >= raw.length);
    return Buffer.concat([raw, Buffer.alloc(n - raw.length, 0x20)]);
};
const response = (raw, headers = {}) => new Response(raw, { status: 200, headers: { 'content-type': 'application/json', ...headers } });
const jsonResponse = (body) => response(JSON.stringify(body));
const termCount = (n) => ({ version: 'fixture-count', count: n, terms: [TERM, ...Array(n - 1).fill(null)] });

function readers(fetchImpl, clock = () => 1000000) {
    return {
        linker: createTermsLinker({ baseUrl: 'https://registry.test', fetchImpl, now: clock, log: { warn() {} } }),
        glossary: createTermsClient({ networkUrl: 'https://registry.test', fetchImpl, now: clock, ttlMs: 300000 }),
    };
}

async function checkBoth(createResponse, allowed, label) {
    // Each client receives its own unread response.
    const { linker, glossary } = readers(async () => createResponse());
    const [article, index] = await Promise.allSettled([linker.linkArticleBody(HTML), glossary.list()]);
    assert.equal(article.status, 'fulfilled', label + ': article stays readable');
    assert.deepEqual([isLinked(article.value), index.status === 'fulfilled'], [allowed, allowed], label + ': article link and glossary acceptance');
    if (allowed) assert.deepEqual(index.value.terms.map((t) => t.id), [TERM.id], label + ': glossary');
    else assert.match(index.reason.message, /registry/i, label + ': glossary rejects without a cache');
}

test('both registry readers bound actual UTF-8 bytes before JSON parsing', async () => {
    for (const n of [MAX_BYTES - 1, MAX_BYTES, MAX_BYTES + 1]) {
        await checkBoth(() => response(exactBytes(n)), n <= MAX_BYTES, n + ' bytes');
    }
});

test('both registry readers reject an oversized declared length without reading it', async () => {
    let reads = 0, cancelled = 0;
    const make = () => {
        const body = new ReadableStream({
            pull(controller) { reads++; controller.enqueue(Buffer.from(JSON.stringify(GOOD))); controller.close(); },
            cancel() { cancelled++; },
        }, { highWaterMark: 0 });
        return response(body, { 'content-length': String(MAX_BYTES + 1) });
    };
    await checkBoth(make, false, 'declared size');
    assert.equal(reads, 0, 'no body is read');
    assert.equal(cancelled, 2, 'both refused bodies are released');
});

test('both registry readers bound streamed bytes across chunks and release the refused body', async () => {
    let cancelled = 0;
    const make = () => {
        const raw = exactBytes(MAX_BYTES + 2);
        let i = 0;
        // A deliberately unannounced ordinary metadata response, split at the byte limit.
        const parts = [raw.subarray(0, MAX_BYTES - 1), raw.subarray(MAX_BYTES - 1, MAX_BYTES + 1), raw.subarray(MAX_BYTES + 1)];
        return response(new ReadableStream({
            pull(controller) { if (i < parts.length) controller.enqueue(parts[i++]); else controller.close(); },
            cancel() { cancelled++; },
        }, { highWaterMark: 0 }));
    };
    await checkBoth(make, false, 'streamed size');
    assert.equal(cancelled, 2, 'both refused streams are released');
});

test('both registry readers bound Node-style streams and reject an absent stream', async () => {
    for (const n of [MAX_BYTES, MAX_BYTES + 1]) {
        const raw = exactBytes(n);
        await checkBoth(() => ({ ok: true, status: 200, body: Readable.from([raw.subarray(0, MAX_BYTES - 1), raw.subarray(MAX_BYTES - 1)]) }), n <= MAX_BYTES, n + ' Node stream bytes');
    }
    await checkBoth(() => ({ ok: true, status: 200 }), false, 'no readable stream');
});

test('both registry readers bound raw entry count before filtering or compiling', async () => {
    for (const n of [MAX_TERMS - 1, MAX_TERMS, MAX_TERMS + 1]) {
        await checkBoth(() => jsonResponse(termCount(n)), n <= MAX_TERMS, n + ' raw entries');
    }
});

test('oversized and invalid registries keep last good entries; a valid empty list still replaces them', async () => {
    let now = 1000000, make = () => jsonResponse(GOOD);
    const { linker, glossary } = readers(async () => make(), () => now);
    const good = await glossary.list();
    assert.ok(isLinked(await linker.linkArticleBody(HTML)));
    for (const next of [
        () => response(exactBytes(MAX_BYTES + 1)),
        () => jsonResponse(termCount(MAX_TERMS + 1)),
        () => jsonResponse({ version: 'partial', count: 2, terms: [TERM] }),
    ]) {
        now += 301000; make = next;
        assert.ok(isLinked(await linker.linkArticleBody(HTML)), 'last good article links remain');
        assert.strictEqual(await glossary.list(), good, 'last good glossary entry remains');
    }
    now += 301000; make = () => jsonResponse({ version: 'empty', count: 0, terms: [] });
    assert.equal(isLinked(await linker.linkArticleBody(HTML)), false, 'a real empty registry unlinks');
    assert.deepEqual((await glossary.list()).terms, [], 'a real empty registry empties the glossary');
});
