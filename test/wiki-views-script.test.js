'use strict';
/**
 * The Wiki view enhancer: shared OpenVibeViews tears down its page-open tracking on pagehide, so a persisted pageshow
 * (browser back/forward cache) must start it again; the browser never asks Media for real numbers by itself.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const code = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'wiki-views.js'), 'utf8');
const REF = { service: 'wiki', kind: 'page', id: 'pg_01JAB2C3D4E5F6G7H8J9K0MNPQ', site: 'wiki', creator: 'usr_01JAB2C3D4E5F6G7H8J9K0MNPQ' };

function load({ views = null, real = null } = {}) {
    const calls = { open: [], counts: [], countEl: [] };
    const windowListeners = {};
    const documentListeners = {};
    const count = {
        getAttribute(name) {
            if (name === 'data-wk-views') return views == null ? null : String(views);
            if (name === 'data-wk-real-counts') return real == null ? null : JSON.stringify(real);
            return null;
        },
    };
    const root = {
        getAttribute(name) { return name === 'data-wk-open-ref' ? JSON.stringify(REF) : null; },
        querySelector(sel) { return sel === '[data-wk-view-count]' ? count : null; },
    };
    const document = {
        readyState: 'complete',
        querySelector(sel) { return sel === '[data-wk-open-ref]' ? root : null; },
        addEventListener(name, fn) { (documentListeners[name] || (documentListeners[name] = [])).push(fn); },
    };
    const window = {
        OpenVibeViews: {
            open(ref) { calls.open.push(ref); },
            counts(refs, opts) { calls.counts.push({ refs, opts }); return Promise.resolve({}); },
            countEl(el, ref, c) { calls.countEl.push({ el, ref, c }); },
        },
        addEventListener(name, fn) { (windowListeners[name] || (windowListeners[name] = [])).push(fn); },
    };
    const ctx = vm.createContext({ window, document, setTimeout, clearTimeout, console });
    vm.runInContext(code, ctx, { filename: 'wiki-views.js' });
    return { calls, windowListeners, documentListeners };
}

(async () => {
    const first = load();
    assert.strictEqual(first.calls.open.length, 1, 'the page open is tracked on load');
    assert.strictEqual(first.calls.counts.length, 1, 'a missing server count asks the public counts endpoint');
    assert.strictEqual(first.calls.counts[0].opts, undefined, 'the browser never asks Media for real numbers');
    for (const fn of first.windowListeners.pageshow || []) fn({ persisted: false });
    assert.strictEqual(first.calls.open.length, 1, 'a normal pageshow does not double count');
    for (const fn of first.windowListeners.pageshow || []) fn({ persisted: true });
    assert.strictEqual(first.calls.open.length, 2, 'a page restored from history resumes open tracking');
    assert.strictEqual(first.calls.open[1].id, REF.id);

    const warm = load({ views: 12 });
    assert.strictEqual(warm.calls.open.length, 1);
    assert.strictEqual(warm.calls.counts.length, 0, 'a server-rendered count needs no count fetch');
    assert.strictEqual(warm.calls.countEl.length, 1);
    assert.strictEqual(JSON.stringify(warm.calls.countEl[0].c), JSON.stringify({ views: 12 }));
    assert.strictEqual('real' in warm.calls.countEl[0].c, false);

    const owner = load({ views: 12, real: { people: 5 } });
    assert.strictEqual(JSON.stringify(owner.calls.countEl[0].c), JSON.stringify({ views: 12, real: { people: 5 } }), 'verified owner real numbers reach the shared sheet');
    assert.strictEqual(owner.calls.counts.length, 0);
    console.log('wiki view script: pageshow resume and no browser real requests ok');
})().catch((e) => { console.error(e); process.exit(1); });
