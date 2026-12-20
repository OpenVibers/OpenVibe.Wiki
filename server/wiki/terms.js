'use strict';
/**
 * The network term registry read for Wiki's /glossary page (plan-link-graph-1218 piece 7):
 * Network owns the registry (GET /api/v1/terms, versioned and cached there); Wiki renders
 * the index. One in-process cache: a fresh entry serves without a fetch, a failed refresh
 * serves the last good entry rather than blanking a public page, and with no entry at all
 * the failure propagates so the route answers honestly instead of inventing terms.
 * Entries without a label or an https target URL are dropped here, never rendered.
 */
const HTTPS = /^https:\/\//;

function cleanTerm(t) {
    if (!t || typeof t !== 'object') return null;
    const label = typeof t.label === 'string' ? t.label.trim() : '';
    const url = typeof t.url === 'string' ? t.url.trim() : '';
    if (!label || !HTTPS.test(url)) return null;
    return {
        id: typeof t.id === 'string' ? t.id : '',
        label,
        url,
        summary: typeof t.summary === 'string' ? t.summary.trim() : '',
        site: typeof t.site === 'string' ? t.site.trim() : '',
        kind: typeof t.kind === 'string' && t.kind.trim() ? t.kind.trim() : 'concept',
        aliases: Array.isArray(t.aliases) ? t.aliases.filter((a) => typeof a === 'string' && a.trim()).map((a) => a.trim()) : [],
    };
}

function createTermsClient({ networkUrl, fetchImpl = null, ttlMs = 10 * 60 * 1000, timeoutMs = 5000, now = Date.now } = {}) {
    let cache = null; // { at, version, terms }
    async function list() {
        if (cache && now() - cache.at < ttlMs) return cache;
        const fetchFn = fetchImpl || globalThis.fetch;
        try {
            const res = await fetchFn(`${networkUrl}/api/v1/terms`, {
                headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs),
            });
            if (!res || !res.ok) throw new Error(`terms registry answered ${res && res.status}`);
            const data = await res.json();
            if (!data || !Array.isArray(data.terms)) throw new Error('terms registry answered without a terms list');
            cache = { at: now(), version: typeof data.version === 'string' ? data.version : '',
                terms: data.terms.map(cleanTerm).filter(Boolean) };
            return cache;
        } catch (err) {
            if (cache) return cache;
            throw err;
        }
    }
    const detailCache = new Map(); // id -> { at, value }
    async function detail(id) {
        const hit = detailCache.get(id);
        if (hit && now() - hit.at < ttlMs) return hit.value;
        const fetchFn = fetchImpl || globalThis.fetch;
        const res = await fetchFn(`${networkUrl}/api/v1/terms/${encodeURIComponent(id)}`, {
            headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res || !res.ok) throw new Error(`terms registry answered ${res && res.status}`);
        const data = await res.json();
        const term = cleanTerm(data && data.term);
        const backlinks = (data && Array.isArray(data.backlinks) ? data.backlinks : []).map(cleanBacklink).filter(Boolean);
        const value = { term, backlinks };
        detailCache.set(id, { at: now(), value });
        return value;
    }
    // The "Mentioned across OpenVibe" strip data for one canonical page URL: the registry term
    // whose target this page is, plus who links to that term. Best-effort by contract — any
    // registry failure answers null so an article never breaks over the strip.
    async function backlinksForUrl(url) {
        try {
            const { terms } = await list();
            const norm = (u) => String(u || '').trim().replace(/\/+$/, '').toLowerCase();
            const term = terms.find((t) => norm(t.url) === norm(url));
            if (!term) return null;
            const found = await detail(term.id);
            if (!found.backlinks.length) return null;
            return { term: found.term || term, backlinks: found.backlinks };
        } catch { return null; }
    }
    return { list, detail, backlinksForUrl };
}

function cleanBacklink(b) {
    if (!b || typeof b !== 'object') return null;
    const url = typeof b.url === 'string' ? b.url.trim() : '';
    if (!HTTPS.test(url)) return null;
    return {
        url,
        title: typeof b.title === 'string' ? b.title.trim().slice(0, 200) : '',
        site: typeof b.site === 'string' ? b.site.trim().slice(0, 80) : '',
    };
}

module.exports = { createTermsClient, cleanTerm, cleanBacklink };
