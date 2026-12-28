'use strict';
/**
 * What else OpenVibe has on an article's subject: the rows the public Search Fabric answers for its title, drawn by
 * openvibe-shared/related in the HTML the server sends, so a crawler reads them too.
 *
 * openvibe-shared/related ships with OpenVibe.Shared #1317. A pinned Shared without it must not stop the Wiki from
 * booting: then `available` is false, nothing is searched and the article keeps the place the browser piece
 * (ov-related.js) fills after the page loads, as before.
 *
 * Kept by title (the Search Fabric is asked for the title and Wiki's own site is filtered out, so two pages with one
 * title get the same rows): a fresh entry answers at once; a stale one answers at once and is refreshed behind the
 * answer; a title nobody asked for yet waits at most `waitMs` and otherwise gets the browser's place while the search
 * goes on and fills the entry. Requests for one title share one search. An article answer never waits for a slow
 * Search Fabric longer than `waitMs`. No rows (a Search Fabric that failed or found nothing) is kept only `emptyMs`,
 * so the next search comes soon.
 *
 * Only the article route calls rows(), and only for a published page everyone may read: a private title never goes
 * to a search.
 */
const SITE = 'openvibe.wiki';
const LIMIT = 6;

function loadShared() {
    try {
        return require('openvibe-shared/related');
    } catch (err) {
        if (err && (err.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED' || err.code === 'MODULE_NOT_FOUND')) return null;
        throw err;
    }
}

const clean = (title) => String(title == null ? '' : title).replace(/\s+/g, ' ').trim().slice(0, 200);

/**
 * fetchImpl: what asks the Search Fabric (absent: the process's fetch; the tests pass a stub, never the network).
 * lib: the module that searches and draws (openvibe-shared/related; a test passes its own).
 */
function createRelated({ fetchImpl = null, lib = loadShared(), now = Date.now, freshMs = 10 * 60_000, emptyMs = 60_000, waitMs = 300, max = 1000 } = {}) {
    const entries = new Map();   // title -> { at, items, pending }

    function refresh(key, entry) {
        if (entry.pending) return entry.pending;
        entry.pending = Promise.resolve()
            .then(() => lib.search(key, { site: SITE, limit: LIMIT, ...(typeof fetchImpl === 'function' ? { fetch: fetchImpl } : {}) }))
            .catch(() => [])
            .then((items) => {
                entry.items = Array.isArray(items) ? items : [];
                entry.at = now();
                entry.pending = null;
                return entry.items;
            });
        return entry.pending;
    }

    /** The cards for a title: an array (maybe empty), or null when there is nothing to draw on the server yet. */
    async function rows(title) {
        const key = clean(title);
        if (!lib || !key) return null;
        let entry = entries.get(key);
        if (entry && entry.items) {
            if (now() - entry.at >= (entry.items.length ? freshMs : emptyMs)) refresh(key, entry);
            return entry.items;
        }
        if (!entry) {
            if (entries.size >= max) entries.delete(entries.keys().next().value);
            entry = { at: 0, items: null, pending: null };
            entries.set(key, entry);
        }
        let timer = null;
        const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), waitMs); if (timer.unref) timer.unref(); });
        try { return await Promise.race([refresh(key, entry), late]); } finally { clearTimeout(timer); }
    }

    /** The drawn section for a title's cards ('' when there is nothing to show: the view keeps the browser's place). */
    function render(items, { title, css = '' } = {}) {
        if (!lib || !Array.isArray(items) || !items.length) return '';
        return lib.render({ items, q: clean(title), site: SITE, limit: LIMIT, css });
    }

    return { available: !!lib, rows, render, size: () => entries.size };
}

module.exports = { createRelated, loadShared };
