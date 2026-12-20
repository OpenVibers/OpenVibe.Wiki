'use strict';
/**
 * The crawler behind the security suites (roadmap WS-R task 5): lists every route of the booted
 * Wiki app (walking Express's router stack, so a route added later is crawled without anyone
 * listing it), fills route parameters with seeded values, and GETs each path as several people,
 * reporting any response whose body or headers carry a value that person must never see.
 * Not a test itself (no .test.js); used with test/helpers.js's boot() and req().
 */

/** The path an Express 4 layer is mounted at ('' for app-level middleware), or null when it is a pattern. */
function mountPath(layer) {
    if (!layer.regexp || layer.regexp.fast_slash) return '';
    let src = layer.regexp.source.replace(/^\^/, '').replace(/\\\/\?\(\?=\\\/\|\$\)$/i, '').replace(/\/\?\(\?=\/\|\$\)$/i, '');
    let i = 0;
    src = src.replace(/\(\?:\(\[\^\\\/\]\+\?\)\)/g, () => `:${(layer.keys[i++] || {}).name || 'param'}`);
    src = src.replace(/\\\//g, '/').replace(/\\\./g, '.').replace(/\\-/g, '-');
    return /[\\^$()|[\]*+?]/.test(src) ? null : src;
}

/** Every route of the booted Wiki's Express app (h.app): [{ path, methods }]. */
function listRoutes(app) {
    if (!app || !app._router) throw new Error('no Express app');
    const out = [];
    const walk = (stack, prefix) => {
        for (const layer of stack) {
            if (layer.route) {
                const methods = Object.keys(layer.route.methods).filter((m) => layer.route.methods[m]);
                for (const p of [].concat(layer.route.path)) if (typeof p === 'string') out.push({ path: prefix + p, methods });
            } else if (layer.handle && Array.isArray(layer.handle.stack)) {
                const mp = mountPath(layer);
                if (mp !== null) walk(layer.handle.stack, prefix + mp);
            } else {
                const mp = mountPath(layer);
                if (mp) out.push({ path: prefix + mp, methods: ['_all'] });
            }
        }
    };
    walk(app._router.stack, '');
    const seen = new Set();
    return out.filter((r) => { const k = `${r.methods.join(',')} ${r.path}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

/** Concrete paths for a template: candidate i of every parameter, for each i (no cross product). */
function expand(template, values) {
    const names = [];
    const t = `/${template.replace(/^\/+/, '')}`.replace(/\*/g, 'x').replace(/:([A-Za-z0-9_]+)\??(\([^)]*\))?/g, (m, n) => { names.push(n); return `:${n}`; });
    if (!names.length) return [t];
    const lists = names.map((n) => values(n));
    const width = Math.max(...lists.map((l) => l.length));
    const paths = new Set();
    for (let i = 0; i < width; i++) {
        let j = 0;
        paths.add(t.replace(/:([A-Za-z0-9_]+)/g, () => { const l = lists[j++]; return encodeURIComponent(String(l[Math.min(i, l.length - 1)])); }));
    }
    return [...paths];
}

/** Every GET path: each GET route expanded, also with `query` appended, plus `extra`. */
function getPaths(app, values, { query = '', extra = [] } = {}) {
    const paths = new Set();
    for (const r of listRoutes(app)) {
        if (!r.methods.includes('get') && !r.methods.includes('_all')) continue;
        for (const p of expand(r.path, values)) {
            paths.add(p);
            if (query && !p.includes('?')) paths.add(`${p}?${query}`);
        }
    }
    for (const p of extra) paths.add(p);
    return [...paths];
}

/** Which of `needles` ({ label: value }) a response carries: [{ label, where }]. */
function leaks(res, needles) {
    const found = [];
    const headerText = [...(res.headers && typeof res.headers.entries === 'function' ? res.headers.entries() : Object.entries(res.headers || {}))].map(([k, v]) => `${k}: ${v}`).join('\n');
    for (const [label, value] of Object.entries(needles)) {
        if (!value) continue;
        if (res.text && res.text.includes(value)) found.push({ label, where: 'body' });
        if (headerText.includes(value)) found.push({ label, where: 'headers' });
    }
    return found;
}

/**
 * The number of requests this repo's GET crawl asks at a time. The crawl asks GET_CONCURRENCY
 * requests at a time (one person at a time). This number is this repo's own measurement - the PR body
 * of the change that added this file carries the measurement behind them - and
 * test/security-crawl-concurrency.test.js measures the requests really in flight against it, so the
 * claim cannot drift from the code again. The write half of this suite is not asked here: it is a loop
 * in test/security-secrets.test.js, and that file names and counts its own requests in flight.
 */
const GET_CONCURRENCY = 6;

/**
 * A fresh client address per request (TRUST_PROXY is on in tests): the per-address rate limits are not what is
 * being read, and every request of the matrix gets an address of its own.
 */
let seq = 0;
function nextAddress() { seq++; return `10.${(seq >> 16) & 255}.${(seq >> 8) & 255}.${seq & 255}`; }

/**
 * GET every path as every person ({ who: token | null }) through helpers.req, with the session
 * cookie and the bearer token. `needlesFor(who)` names what that person must never see.
 * Resolves { found, answered, statuses }.
 */
async function crawl(h, req, paths, people, needlesFor, { concurrency = GET_CONCURRENCY } = {}) {
    const found = [];
    const statuses = {};
    let answered = 0;
    let asked = 0;
    const missed = [];
    for (const [who, token] of Object.entries(people)) {
        const needles = needlesFor(who);
        const queue = [...paths];
        await Promise.all(Array.from({ length: concurrency }, async () => {
            while (queue.length) {
                const p = queue.shift();
                asked++;
                let r;
                try { r = await req(h, 'GET', p, token ? { token, cookie: `ov_token=${token}` } : {}); } catch (e) { r = { status: 0, text: '', headers: {} }; missed.push(who + ' GET ' + p); }
                if (r.status) answered++;
                const cls = r.status ? `${String(r.status)[0]}xx` : 'none';
                statuses[cls] = (statuses[cls] || 0) + 1;
                for (const l of leaks(r, needles)) found.push(`${who}: GET ${p} → ${r.status} carries ${l.label} in its ${l.where}`);
            }
        }));
    }
    return { found, answered, asked, missed, statuses };
}

/** Every write route of the app with its parameters filled: [{ method, path }], one per route and path. */
function writePaths(app, values, { extra = [] } = {}) {
    const out = [];
    for (const route of listRoutes(app)) {
        for (const method of route.methods.filter((m) => ["post", "put", "patch", "delete"].includes(m))) {
            for (const p of expand(route.path, values)) out.push({ method, path: p });
        }
    }
    for (const e of extra) out.push(typeof e === 'string' ? { method: 'post', path: e } : e);
    return out;
}

/**
 * Every write route with a broken body, as every person: the same matrix as the crawl (every write route
 * and path, every person, one address per request) and the same counted requests. The write half was the
 * other way the file reached a secret. A request that never reached the app is counted as asked but not as
 * answered, and the test says every one of them must have been answered.
 */
const BROKEN = '{"broken": ';
async function crawlWrites(t, app, values, people, needles, { concurrency = 1, body = BROKEN, origin = null, extra = [] } = {}) {
    if (!origin) throw new Error('crawlWrites needs the app origin (config.baseUrl): a write without it is not the request a browser makes');
    const tasks = [];
    for (const { method, path: p } of writePaths(app, values, { extra })) {
        for (const [who, as] of Object.entries(people)) tasks.push({ who, as, method, path: p });
    }
    const found = [];
    const statuses = {};
    let answered = 0;
    let asked = 0;
    const missed = [];
    const queue = [...tasks];
    await Promise.all(Array.from({ length: concurrency }, async () => {
        while (queue.length) {
            const task = queue.shift();
            asked++;
            let r;
            try { r = await t.get(task.path, { method: task.method.toUpperCase(), ...(task.as ? { as: task.as } : {}), body, headers: { "content-type": "application/json", origin, "x-forwarded-for": nextAddress() } }); } catch (e) { r = { status: 0, text: "", headers: {} }; missed.push(task.who + " " + task.method + " " + task.path); }
            if (r.status) answered++;
            const cls = r.status ? String(r.status)[0] + "xx" : "none";
            statuses[cls] = (statuses[cls] || 0) + 1;
            for (const l of leaks(r, needles)) found.push(task.who + ": " + task.method + " " + task.path + " to " + r.status + " carries " + l.label + " in its " + l.where);
        }
    }));
    return { found, answered, asked, missed, expected: tasks.length, statuses };
}
module.exports = { GET_CONCURRENCY, writePaths, crawlWrites, listRoutes, expand, getPaths, leaks, crawl, BROKEN};
