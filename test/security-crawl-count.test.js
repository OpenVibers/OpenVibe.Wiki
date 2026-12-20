'use strict';
/**
 * The crawler behind the security suite counts the requests it made and the ones that never reached the app, and
 * the test that uses it says every path was asked as every person and every request got an answer that could be
 * read. This file proves the second half on its own: a request that never reached the app is not coverage, so a
 * dead socket cannot pass the security suite as if the app had answered.
 *
 *   node test/security-crawl-count.test.js
 */
const assert = require('assert');
const { crawl } = require('./security-crawl');

const ORIGIN = 'https://openvibe.example';

(async () => {
    const dead = async () => { throw new Error('the socket died before the answer'); };
    const alive = async () => ({ status: 200, text: 'ok', headers: {} });

    const asked = await crawl({}, dead, ['/api/v1/page'], { anonymous: null }, () => ({}));
    assert.equal(asked.asked, 1, 'the request was asked');
    assert.equal(asked.answered, 0, 'nothing came back');
    assert.equal(asked.missed.length, 1, 'it is listed as missed');

    const answered = await crawl({}, alive, ['/api/v1/page'], { anonymous: null }, () => ({}));
    assert.equal(answered.answered, 1, 'the request that got an answer is coverage');
    assert.deepStrictEqual(answered.missed, [], 'none of them is missed');

    console.log('security-crawl-count: 2 checks passed');
})().catch((e) => { console.error(e); process.exit(1); });