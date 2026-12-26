'use strict';
/**
 * OpenVibe.Wiki page views (views plan step 5, sweeping the network): every published public page is a ref in
 * OpenVibe.Media's one view store (`wiki:page:<id>`, site `wiki`). The shared browser client posts opens without any
 * creator attribution (Media's direct real reads must not trust client-supplied ownership); the server reads public
 * counts with a 60 s cache and, for the owner's own page, the real numbers from Media's internal API using Wiki's
 * service principal after verifying ownership against the database. A crawler fetching a published public page
 * is reported to the same store as one bot view (how: 'bot') with Wiki's service token, once per agent, page and hour.
 */
const seo = require('openvibe-shared/seo');

const SERVICE = 'wiki';
const KIND = 'page';
const REFS_PER_CALL = 50;
const TTL_MS = 60_000;
const TIMEOUT_MS = 2000;
const STATS_BUDGET_MS = 250;   // one total budget per cold render; a stalled Media never delays the page
const BOT_VIEW_GAP_MS = 60 * 60 * 1000;
const BOT_MAX_KEYS = 5000;
const BOT_CLEAN_BATCH = 64;

const pageRef = (page) => ({ service: SERVICE, kind: KIND, id: String(page.id) });
const refKey = (ref) => `${ref.service}:${ref.kind}:${ref.id}`;
// The browser ref carries no `creator`: real Wiki numbers are restricted to the trusted Wiki service token until
// Media can verify ownership itself; ownership here is always checked server-side against the database.
const openRef = (page) => ({ ...pageRef(page), site: SERVICE });
/** The ref as the shared markup names it: data-ov-view="wiki:page:<id>". */
const viewKey = (page) => refKey(pageRef(page));

const aiCrawlerNames = [...new Set(seo.AI_AND_SEARCH_BOTS || [])].sort((a, b) => b.length - a.length);
const AI_CRAWLER_RE = aiCrawlerNames.length
    ? new RegExp(`(?:^|[^A-Za-z0-9_.-])(${aiCrawlerNames.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?=$|[^A-Za-z0-9_.-])`, 'i')
    : null;

/** The crawler's short name from a user agent (Googlebot, GPTBot, ChatGPT-User, …), or null for a person's browser. */
function crawlerAgent(ua) {
    const s = String(ua || '');
    if (!s || !seo.isCrawler(s)) return null;
    const ai = AI_CRAWLER_RE && AI_CRAWLER_RE.exec(s);
    if (ai) return ai[1].slice(0, 40);
    const m = /([A-Za-z][A-Za-z0-9._-]{1,30}(?:bot|crawler|spider|preview|externalhit|slurp|archiver))/i.exec(s);
    if (m) return m[1].slice(0, 40);
    if (/facebookexternalhit/i.test(s)) return 'facebookexternalhit';
    const named = /(whatsapp|telegram|discord|slack|twitter|linkedin|pinterest|reddit|embedly)/i.exec(s);
    if (named) return named[1].slice(0, 40);
    return 'bot';
}

function createPageViews({ config, fetchImpl = globalThis.fetch, tokens = null, now = () => Date.now(), ttlMs = TTL_MS, botMaxKeys = BOT_MAX_KEYS } = {}) {
    // Server-side reads use the internal address only; without it the shared browser client still reads public counts.
    const base = String(config.mediaInternalUrl || '').replace(/\/+$/, '');
    const realEnabled = config.viewsReal === true;
    const cache = new Map(); // key -> { at, views }

    const remaining = (budget) => budget == null ? TIMEOUT_MS
        : budget.exhausted ? 0 : Math.min(TIMEOUT_MS, budget.deadline - performance.now());

    /** Resolve a fetch/json promise within `ms`, aborting the request and returning null when the budget is spent. */
    function budgeted(promise, ms, ctrl, budget) {
        return new Promise((resolve) => {
            let done = false;
            const timer = setTimeout(() => {
                if (done) return;
                done = true;
                // Once the timer fires, a slightly early clock sample must not restart optional work.
                if (budget) budget.exhausted = true;
                try { ctrl.abort(); } catch { /* */ }
                resolve(null);
            }, Math.max(1, Math.ceil(ms)));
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

    async function requestJson(url, headers = {}, budget = null) {
        if (!base || typeof fetchImpl !== 'function') return null;
        const ms = remaining(budget);
        if (!(ms > 0)) return null;
        const ctrl = new AbortController();
        const work = (async () => {
            const res = await fetchImpl(url, { headers: { Accept: 'application/json', ...headers }, signal: ctrl.signal });
            if (!res || !res.ok) return null;
            return await res.json().catch(() => null);
        })();
        return await budgeted(work, ms, ctrl, budget);
    }

    /** Public views for these refs (Map key → number), cached per ref for 60 s. */
    async function publicViews(refs, { budget = null } = {}) {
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
            if (!(remaining(budget) > 0)) break;
            const url = `${base}/api/v1/views/counts?refs=${encodeURIComponent(JSON.stringify(chunk))}`;
            const body = await requestJson(url, {}, budget);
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
    async function realView(ref, budget = null) {
        if (!realEnabled || !base || !tokens || typeof tokens.authHeaders !== 'function') return null;
        const ms = remaining(budget);
        if (!(ms > 0)) return null;
        // Token acquisition and the Media read share the one deadline: a slow token can never overrun the render budget.
        const auth = await budgeted(Promise.resolve().then(() => tokens.authHeaders({ audience: 'openvibe.media' })), ms, new AbortController(), budget);
        if (!auth || !(remaining(budget) > 0)) return null;
        const q = `service=${encodeURIComponent(ref.service)}&kind=${encodeURIComponent(ref.kind)}&id=${encodeURIComponent(ref.id)}&real=1`;
        const body = await requestJson(`${base}/api/v1/views/counts?${q}`, auth, budget);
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
        const budget = { deadline: performance.now() + STATS_BUDGET_MS, exhausted: false };
        let views = null;
        try {
            const map = await publicViews([ref], { budget });
            if (map.has(refKey(ref))) views = map.get(refKey(ref));
        } catch { /* counts are optional */ }
        let real = null;
        if (owner && realEnabled && remaining(budget) > 0) { try { real = await realView(ref, budget); } catch { /* real numbers are optional */ } }
        return { ref: openRef(page), views, real, owner };
    }

    /**
     * Public views for a list's pages (Map page id → number), within one 250 ms budget per render. The caller passes only
     * the pages wiki/access.js countable() lets through: no other page is ever asked about.
     */
    async function listViews(pages) {
        pages = (pages || []).filter((p) => p && p.id != null);
        const out = new Map();
        if (!pages.length) return out;
        const budget = { deadline: performance.now() + STATS_BUDGET_MS, exhausted: false };
        let map;
        try { map = await publicViews(pages.map((p) => ({ id: p.id })), { budget }); } catch { return out; }
        for (const p of pages) if (map.has(viewKey(p))) out.set(String(p.id), map.get(viewKey(p)));
        return out;
    }

    // Crawler page reads (views plan): a crawler fetching a published public wiki page is one bot view
    // in Media's store, posted by the Wiki server with its own service token (how: 'bot', agent, 0 s).
    // Media adds it to the public views only, never to real people. One accepted request per agent,
    // page and hour is kept here too; in-flight sends coalesce; a failure is silent and never delays
    // or changes the page.
    const maxBotKeys = Math.max(1, Number(botMaxKeys) || BOT_MAX_KEYS);
    const botSeen = new Map(); // `${agent}|${pageId}` → accepted-at ms; bounded, insertion order oldest first
    const botInflight = new Map(); // same key → Promise<boolean>

    async function recordBotView(pageId, agent) {
        if (!base || !tokens || typeof tokens.authHeaders !== 'function' || typeof fetchImpl !== 'function') return false;
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
        if (timer.unref) timer.unref();
        try {
            const auth = await tokens.authHeaders({ audience: 'openvibe.media' });
            const res = await fetchImpl(`${base}/api/v1/views`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...auth },
                body: JSON.stringify({ events: [{ ref: { ...pageRef({ id: pageId }), site: SERVICE }, how: 'bot', agent, seconds: 0 }] }),
                signal: ctrl.signal,
            });
            if (!res || !res.ok) return false;
            const body = await res.json().catch(() => null);
            const result = body && Array.isArray(body.results) ? body.results[0] : null;
            // Media answers accepted:true with reason 'error' when its own store write fails; that attempt did not record the view.
            return !!(result && result.accepted === true && result.reason !== 'error');
        } catch { return false; } finally { clearTimeout(timer); }
    }

    // Amortized cleanup: drop at most a small batch of expired keys from the front of the insertion-
    // ordered map per call; a fresh key at the front stops the scan at once.
    function pruneBotSeen(at) {
        let checked = 0;
        for (const [key, seenAt] of botSeen) {
            if (checked >= BOT_CLEAN_BATCH || at - seenAt < BOT_VIEW_GAP_MS) break;
            checked++;
            botSeen.delete(key);
        }
    }

    function markBotSeen(key, at) {
        botSeen.delete(key);
        botSeen.set(key, at);
        while (botSeen.size > maxBotKeys) {
            const oldest = botSeen.keys().next().value;
            if (oldest === undefined) break;
            botSeen.delete(oldest);
        }
    }

    function noteBotView(req, page, { now = Date.now, send = recordBotView } = {}) {
        try {
            if (!req || (req.method && req.method !== 'GET' && req.method !== 'HEAD')) return false;
            const id = String(page && page.id != null ? page.id : '');
            if (!id || id.length > 100) return false;
            const agent = crawlerAgent(req.headers && req.headers['user-agent']);
            if (!agent) return false;
            const at = typeof now === 'function' ? now() : Date.now();
            pruneBotSeen(at);
            const key = `${agent}|${id}`;
            const seenAt = botSeen.get(key);
            if (seenAt != null && at - seenAt < BOT_VIEW_GAP_MS) return false;
            if (botInflight.has(key) || botInflight.size >= maxBotKeys) return false;
            const work = Promise.resolve().then(() => send(id, agent))
                .then((accepted) => {
                    if (accepted === true) markBotSeen(key, typeof now === 'function' ? now() : Date.now());
                    return accepted === true;
                }, () => false)
                .finally(() => { if (botInflight.get(key) === work) botInflight.delete(key); });
            botInflight.set(key, work);
            work.catch(() => {});
            return true;
        } catch { return false; }
    }

    return { publicViews, realView, decorate, listViews, noteBotView };
}

module.exports = { createPageViews, pageRef, openRef, refKey, viewKey, crawlerAgent, STATS_BUDGET_MS, BOT_VIEW_GAP_MS, BOT_MAX_KEYS };
