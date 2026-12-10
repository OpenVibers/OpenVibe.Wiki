'use strict';
/**
 * People's public names for display (12-10, plan 10.2 / UI note #238: a page's history showed its editors as raw usr_
 * ids, because Wiki stores only the Network subject).
 *
 * Names come from the Network's resolve-batch (capability identity.subject.resolve, a client-credentials token as
 * svc:wiki) and are kept in memory for six hours. A name not known yet is fetched before the page, waiting at most
 * 1.5 s: a slow or failing Network costs the names only, and a page never shows an id instead (views say "someone").
 *
 *   POST /internal/identity/resolve-batch  { subject_ids: [...] }  (≤ 500)
 *     → { results: { <id>: { username, display_name, … } | null } }
 */
const { serviceAuth } = require('openvibe-contracts');

const TTL_MS = 6 * 60 * 60 * 1000;
const WAIT_MS = 1500;
const MAX_KEPT = 5000;
const BATCH = 500;
const SUBJECT = /^usr_[A-Za-z0-9]{10,40}$/;

function createNames({ config, fetchImpl = globalThis.fetch, now = () => Date.now(), log = console, waitMs = WAIT_MS } = {}) {
    const base = String((config && (config.networkInternalUrl || config.networkUrl)) || '').replace(/\/+$/, '');
    const oauth = config && config.oauth;
    const tokens = base && oauth && oauth.clientSecret ? serviceAuth.createTokenClient({
        tokenUrl: `${base}/oauth/token`,
        clientId: oauth.clientId,
        clientSecret: oauth.clientSecret,
        audience: 'openvibe.network',
        scope: 'identity.subject.resolve',
        fetchImpl,
    }) : null;
    const kept = new Map();      // subject id -> { at, username, displayName } (null names: a subject with none)
    let inflight = null;

    async function post(ids, retried = false) {
        const res = await fetchImpl(`${base}/internal/identity/resolve-batch`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(await tokens.authHeaders()) },
            body: JSON.stringify({ subject_ids: ids }),
            signal: AbortSignal.timeout(8000),
        });
        if (res.status === 401 && !retried) { tokens.invalidate(); return await post(ids, true); }
        const data = await res.json().catch(() => null);
        if (!res.ok || !data || typeof data.results !== 'object') throw new Error(`resolve-batch ${res.status}`);
        return data.results;
    }

    async function fetchNames(ids) {
        for (let i = 0; i < ids.length; i += BATCH) {
            const chunk = ids.slice(i, i + BATCH);
            const results = await post(chunk);
            const at = now();
            for (const id of chunk) {
                const p = results[id];
                kept.set(id, { at, username: p && p.username ? String(p.username) : null, displayName: p && (p.display_name || p.username) ? String(p.display_name || p.username) : null });
            }
        }
        if (kept.size > MAX_KEPT) {
            const drop = kept.size - MAX_KEPT;
            let n = 0;
            for (const k of kept.keys()) { if (n++ >= drop) break; kept.delete(k); }
        }
    }

    /** Map subject id → { username, displayName } for the people among `ids` (others are left out). */
    async function lookup(ids) {
        const want = [...new Set((ids || []).map((x) => String(x || '')).filter((x) => SUBJECT.test(x)))];
        const stale = want.filter((id) => { const k = kept.get(id); return !k || now() - k.at > TTL_MS; });
        if (stale.length && tokens) {
            const job = (inflight || Promise.resolve()).then(() => fetchNames(stale)).catch((err) => { log.warn('[Names] resolve-batch:', err.message); });
            inflight = job;
            await Promise.race([job, new Promise((ok) => setTimeout(ok, waitMs))]);
        }
        const out = new Map();
        for (const id of want) {
            const k = kept.get(id);
            if (k && (k.displayName || k.username)) out.set(id, { username: k.username, displayName: k.displayName || k.username });
        }
        return out;
    }

    return { lookup };
}

module.exports = { createNames };
