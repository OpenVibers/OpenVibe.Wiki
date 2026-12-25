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
 *
 * A registry that is down is not asked again before its wait is over: the wait grows while the outage
 * lasts (30 seconds, then twice that, up to fifteen minutes) and a fresh answer resets it. A page render
 * must not turn an outage into a flood of fetches, and the page reads the same either way - the stale
 * copy while the registry is away, unlinked while there is none.
 *
 * Only a real registry answer replaces the copy: an object with a terms list (and, when it says how
 * many, exactly that many). A 200 maintenance or status body is an outage, not an empty registry, so
 * it keeps the last good links and waits like any other failure; a valid empty list does unlink.
 *
 * Terms link in ordinary rendered text only. The shared linker already leaves code, quotes, headings and
 * links alone; the article's blocks add no-link areas of their own that it cannot know by tag name, so
 * they are marked data-ov-noterms first (markNoLink): a block's title (role="heading"), a callout title,
 * a hero kicker, a card's title and kicker and a step's title are headings; a [[link]] to a page that
 * does not exist yet is still a link; a chat is quoted words under people's names; the infobox stays as
 * written; and a byline is a person's name, never a term (name and person auto-linking stays off).
 */
const OVTerms = require('openvibe-shared/ov-terms');

const REFRESH_MS = 5 * 60 * 1000;
const BACKOFF_MS = 30 * 1000;
const BACKOFF_MAX_MS = 15 * 60 * 1000;

/** The terms of a real registry answer, or null for anything else (a status page, a partial list). */
function registryTerms(body) {
    if (!body || typeof body !== 'object' || !Array.isArray(body.terms)) return null;
    if (body.count !== undefined && body.count !== body.terms.length) return null;
    return body.terms;
}

/** The class names of the rendered blocks whose words never link (see above). */
const NO_LINK_CLASSES = new Set(['ov-wikilink', 'ov-chat', 'ov-infobox', 'ov-callout-title', 'ov-kicker', 'ov-card-title',
    'ov-card-kicker', 'ov-step-title', 'ov-section-by']);
const START_TAG = /<([a-zA-Z][a-zA-Z0-9-]*)(\s[^<>]*)?>/g;

function isNoLink(attrs) {
    if (/\srole\s*=\s*"heading"/.test(attrs)) return true;
    const cls = /\sclass\s*=\s*"([^"]*)"/.exec(attrs);
    return !!cls && cls[1].split(/\s+/).some((c) => NO_LINK_CLASSES.has(c));
}

/**
 * Mark the no-link areas of a rendered article body. The body is the renderer's escaped output (no raw
 * < in text or attribute values), and the mark is one attribute name right after the tag name, so the
 * rest of the markup keeps its bytes.
 */
function markNoLink(html) {
    return String(html || '').replace(START_TAG, (tag, name, attrs) => (
        attrs && !/\sdata-ov-noterms\b/.test(attrs) && isNoLink(attrs) ? `<${name} data-ov-noterms${tag.slice(name.length + 1)}` : tag
    ));
}

function createTermsLinker({ baseUrl, fetchImpl = fetch, now = Date.now, log = console, refreshMs = REFRESH_MS, backoffMs = BACKOFF_MS, backoffMaxMs = BACKOFF_MAX_MS } = {}) {
    let cache = null; // { matcher, at }
    let inflight = null;
    let failures = 0; // the refreshes that failed in a row
    let nextAt = 0; // when the next refresh may run

    async function matcher() {
        if (!baseUrl) return null;
        // Inside the window - the copy is fresh, or the registry is down and its wait is not over - the page
        // is served from what is here, and no fetch goes out.
        if (now() < nextAt) return cache ? cache.matcher : null;
        if (!inflight) {
            inflight = (async () => {
                const res = await fetchImpl(`${baseUrl}/api/v1/terms`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(5000) });
                if (!res.ok) throw new Error(`registry answered ${res.status}`);
                const body = await res.json();
                const terms = registryTerms(body);
                if (!terms) throw new Error('registry answered without a terms list');
                const at = now();
                cache = { matcher: OVTerms.compile(terms, { version: body.version || null }), at };
                failures = 0;
                nextAt = at + refreshMs;
                return cache.matcher;
            })().catch((e) => {
                // The registry is away: wait before asking again, and wait longer every time.
                failures += 1;
                nextAt = now() + Math.min(backoffMs * 2 ** (failures - 1), backoffMaxMs);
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
        const { html: linked } = OVTerms.linkHtml(markNoLink(body), { matcher: m, self });
        return linked;
    }

    return { linkArticleBody };
}

module.exports = { createTermsLinker, registryTerms, markNoLink };
