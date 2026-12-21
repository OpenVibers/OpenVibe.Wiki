'use strict';
/**
 * Registry terms in wiki article bodies (plan-link-graph-1218 piece 5, the Wiki consumer): the shared
 * linker (openvibe-shared/ov-terms) runs over the rendered body of a published article and nowhere
 * else - the title, the infobox, the citations, the media and the revision footer stay exactly as
 * written (the linker's own skip rules cover headings, code, quotes, existing links and the rest).
 *
 * The registry is Network's GET /api/v1/terms ({ version, terms }); the matcher compiles once per
 * fetched version and rides a short cache, so a page render never waits on more than the one fetch
 * in flight. Fail-open everywhere: no registry, a bad answer, or markup we do not recognise serves
 * the page unlinked rather than broken. Deterministic per registry version, like every consumer.
 */
const OVTerms = require('openvibe-shared/ov-terms');

const REFRESH_MS = 5 * 60 * 1000;

function createTermsLinker({ baseUrl, fetchImpl = fetch, now = Date.now, log = console, refreshMs = REFRESH_MS } = {}) {
    let cache = null; // { matcher, at }
    let inflight = null;

    async function matcher() {
        if (!baseUrl) return null;
        if (cache && now() - cache.at < refreshMs) return cache.matcher;
        if (!inflight) {
            inflight = (async () => {
                const res = await fetchImpl(`${baseUrl}/api/v1/terms`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(5000) });
                if (!res.ok) throw new Error(`registry answered ${res.status}`);
                const body = await res.json();
                const terms = Array.isArray(body.terms) ? body.terms : [];
                cache = { matcher: OVTerms.compile(terms, { version: body.version || null }), at: now() };
                return cache.matcher;
            })().catch((e) => {
                log.warn(`[terms] registry unavailable, serving unlinked: ${e.message}`);
                return cache ? cache.matcher : null;
            }).finally(() => { inflight = null; });
        }
        return inflight;
    }

    /** Link the rendered body of an article; a body we do not recognise passes through. */
    async function linkArticleBody(html, { self = null } = {}) {
        const body = String(html || '');
        if (!body) return body;
        const m = await matcher();
        if (!m || !m.size) return body;
        const { html: linked } = OVTerms.linkHtml(body, { matcher: m, self });
        return linked;
    }

    return { linkArticleBody };
}

module.exports = { createTermsLinker };
