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

/**
 * The routes the router-stack walk cannot see, written by hand. The Share API is mounted behind a
 * middleware, and the agent discovery documents and the Markdown twins are answered by a router the
 * walk does not descend into: a count that cannot see them is not coverage, and the walk alone would
 * never ask them. Every path here is an address this app really serves.
 */
const HIDDEN = {
    get: [
        '/api/v1/shared-with-me',                        // the Share API: what is shared with me
        '/api/v1/share/people',                          // and who a name belongs to
        '/api/v1/page/:id/share',                        // the share of a page
        '/api/v1/page/:id/share/requests',               // and the requests for access
        '/api/v1/page/:id/share/transfer',               // and a transfer of it
        '/.well-known/agent.json',                       // what this site tells an agent about itself
        '/.well-known/mcp.json',                         // and its MCP card
        '/.well-known/mcp',                              // and the MCP endpoint itself
        '/index.md',                                     // the Markdown twin of the home
        '/s/:space.md',                                  // and of a wiki's page tree
        '/w/:space/:slug.md',                            // and of an article
    ],
    write: [
        { method: 'put', path: '/api/v1/page/:id/share' },
        { method: 'post', path: '/api/v1/page/:id/share/requests' },
        { method: 'post', path: '/api/v1/page/:id/share/requests/:request/dismiss' },
        { method: 'post', path: '/api/v1/page/:id/share/transfer' },
        { method: 'post', path: '/api/v1/page/:id/share/transfer/accept' },
        { method: 'post', path: '/api/v1/page/:id/share/transfer/decline' },
        { method: 'post', path: '/api/v1/page/:id/share/transfer/cancel' },
    ],
};

/** The hand-written routes as concrete paths: { get: [...], write: [{ method, path }] }. */
function hiddenPaths(values) {
    const get = [];
    for (const t of HIDDEN.get) for (const p of expand(t, values)) get.push(p);
    const write = [];
    for (const r of HIDDEN.write) for (const p of expand(r.path, values)) write.push({ method: r.method, path: p });
    return { get, write };
}

/** Every GET path: each GET route expanded, also with `query` appended, plus the hand-written ones and `extra`. */
function getPaths(app, values, { query = '', extra = [], hidden = true } = {}) {
    const paths = new Set();
    for (const r of listRoutes(app)) {
        if (!r.methods.includes('get') && !r.methods.includes('_all')) continue;
        for (const p of expand(r.path, values)) {
            paths.add(p);
            if (query && !p.includes('?')) paths.add(`${p}?${query}`);
        }
    }
    if (hidden) for (const p of hiddenPaths(values).get) paths.add(p);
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
    const hows = {};              // how every answer came: read, unreadable, timeout or refused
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
                let r = null;
                let how = 'read';
                try { r = await req(h, 'GET', p, { ...(token ? { token, cookie: `ov_token=${token}` } : {}), headers: { 'x-forwarded-for': nextAddress() } }); how = r.how || 'read'; } catch (e) { how = (e && e.how) || 'refused'; r = { status: 0, text: '', headers: {} }; missed.push(who + ' GET ' + p); }
                hows[who + ' GET ' + p] = how;
                if (how === 'read' && r.status) answered++;
                const cls = r.status ? `${String(r.status)[0]}xx` : 'none';
                statuses[cls] = (statuses[cls] || 0) + 1;
                for (const l of leaks(r, needles)) found.push(`${who}: GET ${p} → ${r.status} carries ${l.label} in its ${l.where}`);
            }
        }));
    }
    return { found, answered, asked, missed, statuses, hows };
}

/** Every write route of the app with its parameters filled: [{ method, path }], one per route and path. */
function writePaths(app, values, { extra = [], hidden = true } = {}) {
    const out = [];
    for (const route of listRoutes(app)) {
        for (const method of route.methods.filter((m) => ["post", "put", "patch", "delete"].includes(m))) {
            for (const p of expand(route.path, values)) out.push({ method, path: p });
        }
    }
    if (hidden) for (const r of hiddenPaths(values).write) out.push(r);
    for (const e of extra) out.push(typeof e === 'string' ? { method: 'post', path: e } : e);
    return out;
}

/**
 * Every write route with a body, as every person: the same matrix as the crawl (every write route and
 * path, every person, every body, one address per request) and the same counted requests. The write
 * half was the other way the file reached a secret. It is asked through the same request function the
 * GET half uses, so a write that never reached the app, one that ran out of time and one whose answer
 * could not be read are told apart from an answer that could: only the last is coverage, and the test
 * says every one of the requests must have been answered.
 */
const BROKEN = '{"broken": ';
async function crawlWrites(h, req, app, values, people, needles, { concurrency = 1, bodies = [BROKEN], origin = null, extra = [], timeoutMs = 0 } = {}) {
    if (!origin) throw new Error('crawlWrites needs the app origin (config.baseUrl): a write without it is not the request a browser makes');
    const tasks = [];
    for (const { method, path: p } of writePaths(app, values, { extra })) {
        for (const [who, token] of Object.entries(people)) {
            for (const [bi, body] of bodies.entries()) tasks.push({ who, token, method, path: p, body, bi });
        }
    }
    const found = [];
    const statuses = {};
    const outcomes = { read: 0, refused: 0, timeout: 0, unreadable: 0 };
    const hows = {};
    let answered = 0;
    let asked = 0;
    let inFlight = 0;
    let mostInFlight = 0;
    const missed = [];
    const queue = [...tasks];
    await Promise.all(Array.from({ length: concurrency }, async () => {
        while (queue.length) {
            const task = queue.shift();
            asked++;
            inFlight++;
            if (inFlight > mostInFlight) mostInFlight = inFlight;
            const key = task.who + " " + task.method + " " + task.path + " #" + (task.bi + 1);
            let r = { status: 0, text: "", headers: {} };
            let how = "refused";
            try {
                r = await req(h, task.method.toUpperCase(), task.path, {
                    token: task.token || undefined,
                    cookie: task.token ? `ov_token=${task.token}` : undefined,
                    raw: task.body,
                    timeoutMs,
                    headers: {
                        "content-type": "application/json",
                        origin,
                        // A cookie-authenticated write carries the marker a browser sends it with: without
                        // it the Share API answers 403 and the crawl would never reach the route.
                        "sec-fetch-site": "same-origin",
                        "x-forwarded-for": nextAddress(),
                    },
                });
                how = r.how || "read";
            } catch (e) { how = (e && e.how) || "refused"; }
            inFlight--;
            hows[key] = how;
            outcomes[how] = (outcomes[how] || 0) + 1;
            if (how === "read") answered++;
            else missed.push(key + " (" + how + ")");
            const cls = r.status ? String(r.status)[0] + "xx" : "none";
            statuses[cls] = (statuses[cls] || 0) + 1;
            for (const l of leaks(r, needles)) found.push(task.who + ": " + task.method + " " + task.path + " to " + r.status + " carries " + l.label + " in its " + l.where);
        }
    }));
    return { found, answered, asked, missed, expected: tasks.length, statuses, outcomes, hows, mostInFlight };
}
module.exports = { GET_CONCURRENCY, writePaths, crawlWrites, listRoutes, expand, getPaths, hiddenPaths, HIDDEN, leaks, crawl, BROKEN};
