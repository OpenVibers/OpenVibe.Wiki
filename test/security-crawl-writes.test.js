'use strict';
// The write half of the crawler, on its own: a write request that never reached the app is not coverage, and
// every write request carries the app's own Origin and the same-site marker a browser sends it with - as
// every person, with a broken body and with a well-formed one - so the routes that answer a browser
// differently are really reached. The four outcomes are told apart: an answer that could be read, one that
// was refused, one that ran out of time, and one that arrived with a body nobody could read.
const assert = require('assert');
const http = require('http');
const H = require('./helpers');
const { crawlWrites, HIDDEN, BROKEN } = require('./security-crawl');

/** The app's own origin: the write half sends it, or the crawl refuses to run. */
const ORIGIN = 'https://openvibe.wiki';
/** A body the parser refuses, and one the route itself has to answer. */
const WELL_FORMED = JSON.stringify({ title: 'x', body: 'x', visibility: 'public' });
/** The people the matrix is asked as. */
const PEOPLE = { anonymous: null, author: 'A' };

/** An app with one route that has a parameter: the crawler needs its router stack. */
const APP = { _router: { stack: [{ route: { path: '/thing/:id', methods: { get: true, post: true } } }] } };

/** A request function that ends as it is told to, and remembers what it was asked. */
function recorder(outcome) {
    const sent = [];
    const req = async (h, method, path, opts = {}) => {
        sent.push({ method, path, token: opts.token || null, raw: opts.raw, headers: opts.headers || {} });
        if (outcome === 'refused') throw Object.assign(new Error('the socket died before the answer'), { how: 'refused' });
        if (outcome === 'timeout') throw Object.assign(new Error('the request ran out of time'), { how: 'timeout' });
        if (outcome === 'unreadable') throw Object.assign(new Error('the body could not be read'), { how: 'unreadable' });
        return { status: 200, text: 'ok', headers: {}, how: 'read' };
    };
    return { sent, req };
}

// The request function itself tells the outcomes apart: an answer, a refusal, a wait that ran out and an
// answer whose body nobody could read. A crawler that cannot tell them apart counts a dead socket as a
// route that answered.
async function requestOutcomes() {
    const server = http.createServer((req, res) => {
        if (req.url === '/ok') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); return; }
        if (req.url === '/hang') return;                                  // never answers
        if (req.url === '/refuse') { req.socket.destroy(); return; }       // the socket dies
        if (req.url === '/empty') { res.writeHead(200, { 'content-type': 'application/json', 'content-length': '10' }); res.flushHeaders(); res.socket.destroy(); return; }
        res.writeHead(404); res.end();
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const h = { base: 'http://127.0.0.1:' + server.address().port };
    try {
        const read = await H.req(h, 'GET', '/ok');
        assert.equal(read.how, 'read', 'an answer that could be read');
        assert.equal(read.json.ok, true, 'and it really is the answer');
        for (const [path, how] of [['/hang', 'timeout'], ['/refuse', 'refused'], ['/empty', 'unreadable']]) {
            let thrown = null;
            try { await H.req(h, 'GET', path, { timeoutMs: 300 }); } catch (e) { thrown = e; }
            assert.ok(thrown, path + ' did not fail');
            assert.equal(thrown.how, how, path + ' ended as ' + thrown.how);
        }
    } finally {
        server.closeAllConnections();
        server.close();
    }
}

(async () => {
    const bodies = [BROKEN, WELL_FORMED];

    // Every write route and path, as every person, with every body: the matrix is the crawler's own.
    const { sent, req } = recorder('read');
    const r = await crawlWrites({}, req, APP, () => ['x'], PEOPLE, {}, { bodies, origin: ORIGIN });
    assert.equal(r.expected, (1 + HIDDEN.write.length) * Object.keys(PEOPLE).length * bodies.length,
        'the matrix is every write route and path, as every person, with every body');
    assert.equal(r.asked, r.expected, 'every task in the matrix was asked');
    assert.equal(r.answered, r.expected, 'every request got an answer that could be read');
    assert.deepStrictEqual(r.missed, [], 'none of them is missed');
    assert.deepStrictEqual(r.outcomes, { read: r.asked, refused: 0, timeout: 0, unreadable: 0 }, 'every answer was read');
    assert.equal(r.mostInFlight, 1, 'the write half asks one body at a time');

    // Every write request carries the app origin and the marker a browser sends it with.
    assert.equal(sent.length, r.expected, 'every request really went out');
    for (const one of sent) {
        assert.equal(one.headers.origin, ORIGIN, 'the request to ' + one.path + ' carries the app origin');
        assert.equal(one.headers['sec-fetch-site'], 'same-origin', 'the request to ' + one.path + ' carries the same-site marker');
        assert.ok(one.headers['x-forwarded-for'], 'the request to ' + one.path + ' has an address of its own');
        assert.ok(one.method && one.raw !== undefined, 'it is the write it was asked for');
    }
    // ... as every person, with every body.
    assert.equal(sent.filter((s) => s.token === null).length, r.expected / 2, 'the anonymous writes carry no token');
    assert.equal(sent.filter((s) => s.token === 'A').length, r.expected / 2, 'the author writes carry their token');
    for (const body of bodies) {
        assert.equal(sent.filter((s) => s.raw === body).length, (1 + HIDDEN.write.length) * Object.keys(PEOPLE).length,
            'every write was asked with ' + (body === BROKEN ? 'a broken' : 'a well-formed') + ' body');
    }

    // The four outcomes are told apart: an answer that could be read, one that was refused, one that ran
    // out of time and one whose body nobody could read. None of the last three is coverage.
    for (const outcome of ['refused', 'timeout', 'unreadable']) {
        const out = await crawlWrites({}, recorder(outcome).req, APP, () => ['x'], PEOPLE, {}, { bodies, origin: ORIGIN });
        assert.equal(out.answered, 0, 'a ' + outcome + ' write is not coverage');
        assert.equal(out.missed.length, out.asked, 'every ' + outcome + ' write is listed as missed');
        assert.equal(out.outcomes[outcome], out.asked, 'every ' + outcome + ' write is counted as ' + outcome);
        assert.equal(out.outcomes.read, 0, 'and none of them is counted as an answer that could be read');
    }

    // A write crawl without the app origin does not run at all.
    let thrown = null;
    try { await crawlWrites({}, recorder('read').req, APP, () => ['x'], PEOPLE, {}, {}); } catch (e) { thrown = e; }
    assert.ok(thrown, 'the crawl refused to run without the origin');
    assert.ok(/origin/i.test(String(thrown.message)), 'and it says why');

    await requestOutcomes();

    console.log('security-crawl-writes: the write half asks, counts, carries the origin and tells the outcomes apart');
})().catch((e) => { console.error(e); process.exit(1); });