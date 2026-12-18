'use strict';
/**
 * OpenVibe.Wiki page views (views plan step 5, sweeping the network): every published public page is a ref in
 * OpenVibe.Media's one view store (`wiki:page:<id>`, site `wiki`). The shared browser client posts opens without any
 * creator attribution (Media's direct real reads must not trust client-supplied ownership); the server reads public
 * counts with a 60 s cache and, for the owner's own page, the real numbers from Media's internal API using Wiki's
 * service principal after verifying ownership against the database.
 */
const SERVICE = 'wiki';
const KIND = 'page';
const REFS_PER_CALL = 50;
const TTL_MS = 60_000;
const TIMEOUT_MS = 2000;
const STATS_BUDGET_MS = 250;   // one total budget per cold render; a stalled Media never delays the page


const pageRef = (page) => ({ service: SERVICE, kind: KIND, id: String(page.id) });
const refKey = (ref) => `${ref.service}:${ref.kind}:${ref.id}`;
// The browser ref carries no `creator`: real Wiki numbers are restricted to the trusted Wiki service token until
// Media can verify ownership itself; ownership here is always checked server-side against the database.
const openRef = (page) => ({ ...pageRef(page), site: SERVICE });

function createPageViews({ config, fetchImpl = globalThis.fetch, tokens = null, now = () => Date.now(), ttlMs = TTL_MS } = {}) {
    // Server-side reads use the internal address only; without it the shared browser client still reads public counts.
    const base = String(config.mediaInternalUrl || '').replace(/\/+$/, '');
    const realEnabled = config.viewsReal === true;
    const cache = new Map(); // key -> { at, views }

    /** Resolve a fetch/json promise within `ms`, aborting the request and returning null when the budget is spent. */
    function budgeted(promise, ms, ctrl) {
        return new Promise((resolve) => {
            let done = false;
            const timer = setTimeout(() => {
                if (done) return;
                done = true;
                try { ctrl.abort(); } catch { /* */ }
                resolve(null);
            }, Math.max(1, ms));
            if (timer.unref) timer.unref();
            Promise.resolve(promise).then((value) => {
                if (done) return;
                done = true; clearTimeout(timer); resolve(value);
            }, () => {
                if (done) return;
                done = true; clearTimeout(timer); resolve(null);
            });
        });
    }

    async function requestJson(url, headers = {}, deadline = null) {
        if (!base || typeof fetchImpl !== 'function') return null;
        const ms = deadline == null ? TIMEOUT_MS : Math.min(TIMEOUT_MS, deadline - Date.now());
        if (!(ms > 0)) return null;
        const ctrl = new AbortController();
        const work = (async () => {
            const res = await fetchImpl(url, { headers: { Accept: 'application/json', ...headers }, signal: ctrl.signal });
            if (!res || !res.ok) return null;
            return await res.json().catch(() => null);
        })();
        return await budgeted(work, ms, ctrl);
    }

    /** Public views for these refs (Map key → number), cached per ref for 60 s. */
    async function publicViews(refs, { deadline = null } = {}) {
        const out = new Map();
        if (!base) return out;
        const nowMs = now();
        const missing = [];
        const seen = new Set();
        for (const raw of refs || []) {
            const ref = pageRef({ id: raw && raw.id });
            if (!ref.id) continue;
            const key = refKey(ref);
            const kept = cache.get(key);
            if (kept && nowMs - kept.at < ttlMs) {
                if (kept.views != null) out.set(key, kept.views);
            } else if (!seen.has(key)) {
                seen.add(key);
                missing.push(ref);
            }
        }
        for (let i = 0; i < missing.length; i += REFS_PER_CALL) {
            const chunk = missing.slice(i, i + REFS_PER_CALL);
            if (deadline != null && deadline <= Date.now()) break;
            const url = `${base}/api/v1/views/counts?refs=${encodeURIComponent(JSON.stringify(chunk))}`;
            const body = await requestJson(url, {}, deadline);
            if (!body || !body.counts || typeof body.counts !== 'object') continue;
            for (const ref of chunk) {
                const key = refKey(ref);
                const entry = body.counts[key];
                const views = entry && entry.views != null && Number.isFinite(Number(entry.views)) ? Math.max(0, Number(entry.views)) : null;
                cache.set(key, { at: nowMs, views });
                if (views != null) out.set(key, views);
            }
        }
        if (cache.size > 5000) for (const [k, v] of cache) if (nowMs - v.at >= ttlMs) cache.delete(k);
        return out;
    }

    /** Real numbers for one page: Media gates direct and mixed-service real Wiki reads to the trusted `svc:wiki`
     * service (paired Media #696), and this server asks only after verifying the signed-in viewer is the wiki owner
     * from the database. Deploy Media's gate before this real-count path is enabled publicly. */
    async function realView(ref, deadline = null) {
        if (!realEnabled || !base || !tokens || typeof tokens.authHeaders !== 'function') return null;
        const ms = deadline == null ? TIMEOUT_MS : Math.min(TIMEOUT_MS, deadline - Date.now());
        if (!(ms > 0)) return null;
        // Token acquisition and the Media read share the one deadline: a slow token can never overrun the render budget.
        const auth = await budgeted(Promise.resolve().then(() => tokens.authHeaders({ audience: 'openvibe.media' })), ms, new AbortController());
        if (!auth) return null;
        if (deadline != null && deadline <= Date.now()) return null;
        const q = `service=${encodeURIComponent(ref.service)}&kind=${encodeURIComponent(ref.kind)}&id=${encodeURIComponent(ref.id)}&real=1`;
        const body = await requestJson(`${base}/api/v1/views/counts?${q}`, auth, deadline);
        const real = body && body.counts && body.counts.real && typeof body.counts.real === 'object' ? body.counts.real : null;
        return real;
    }

    /**
     * Decorate a published public page with its view ref and numbers. Public views come from Media's cached counts;
     * the real numbers are fetched only when the signed-in viewer is the wiki owner. Media being down is silent.
     */
    async function decorate(page, space, viewerSubject) {
        const ref = pageRef(page);
        // Server-side ownership check: only the wiki's recorded owner (whose subject comes from the database, never the
        // browser's ref) may trigger a real-numbers read; Wiki uses its service token so Media authorizes the service.
        const owner = !!(viewerSubject && space && typeof space.owner === 'string' && viewerSubject === space.owner);
        const deadline = Date.now() + STATS_BUDGET_MS;
        let views = null;
        try {
            const map = await publicViews([ref], { deadline });
            if (map.has(refKey(ref))) views = map.get(refKey(ref));
        } catch { /* counts are optional */ }
        let real = null;
        if (owner && realEnabled && Date.now() < deadline) { try { real = await realView(ref, deadline); } catch { /* real numbers are optional */ } }
        return { ref: openRef(page), views, real, owner };
    }

    return { publicViews, realView, decorate };
}

module.exports = { createPageViews, pageRef, openRef, refKey, STATS_BUDGET_MS };
