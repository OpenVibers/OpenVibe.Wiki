'use strict';
/**
 * The Wiki view enhancer only hands the shared sheet the owner's real numbers: shared ov-views.js opens the page from
 * <main data-ov-view-open> and draws the public number, so this script never opens a page or asks Media anything.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const code = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'wiki-views.js'), 'utf8');
const REF = { service: 'wiki', kind: 'page', id: 'pg_01JAB2C3D4E5F6G7H8J9K0MNPQ', site: 'wiki' };

function load({ views = null, real = null } = {}) {
    const calls = { open: [], counts: [], countEl: [] };
    const documentListeners = {};
    const count = {
        getAttribute(name) {
            if (name === 'data-ov-views') return views == null ? null : String(views);
            if (name === 'data-wk-real-counts') return real == null ? null : JSON.stringify(real);
            if (name === 'data-wk-ref') return real == null ? null : JSON.stringify(REF);
            return null;
        },
    };
    const document = {
        readyState: 'complete',
        querySelector(sel) { return sel === '[data-wk-real-counts]' && real != null ? count : null; },
        addEventListener(name, fn) { (documentListeners[name] || (documentListeners[name] = [])).push(fn); },
    };
    const window = {
        OpenVibeViews: {
            open(ref) { calls.open.push(ref); },
            counts(refs, opts) { calls.counts.push({ refs, opts }); return Promise.resolve({}); },
            countEl(el, ref, c) { calls.countEl.push({ el, ref, c }); },
        },
        addEventListener() {},
    };
    const ctx = vm.createContext({ window, document, setTimeout, clearTimeout, console });
    vm.runInContext(code, ctx, { filename: 'wiki-views.js' });
    return { calls, documentListeners };
}

const plain = load({ views: 12 });
assert.strictEqual(plain.calls.open.length, 0, 'the wiki never opens a page itself: shared does it from <main>');
assert.strictEqual(plain.calls.counts.length + plain.calls.countEl.length, 0, 'a reader who is not the owner is left to shared');

const owner = load({ views: 12, real: { people: 5 } });
assert.strictEqual(owner.calls.open.length, 0);
assert.strictEqual(owner.calls.counts.length, 0, 'the browser never asks Media for real numbers');
assert.strictEqual(JSON.stringify(owner.calls.countEl[0].c), JSON.stringify({ views: 12, real: { people: 5 } }), 'verified owner real numbers reach the shared sheet');
for (const fn of owner.documentListeners['ov:boost:load'] || []) fn();
assert.strictEqual(owner.calls.open.length, 0, 'a Boost move opens nothing here either');
assert.strictEqual(owner.calls.countEl.length, 2, 'a Boost move to an owner page draws its sheet again');

const unknown = load({ views: null, real: { people: 5 } });
assert.strictEqual(unknown.calls.countEl.length, 0, 'no public number read: nothing drawn, never a 0');
assert.ok(!/\.open\s*\(/.test(code), 'the script holds no call of OpenVibeViews.open');
console.log('wiki view script: owner sheet only, no own opens ok');
