'use strict';
/**
 * OpenVibe.Wiki's AI editor (12-15, the owner: "make it so anything not offered to search engines is offered and
 * indexable"). A page written or imported with AI is noindex until someone approves its text; nothing did, so every
 * such page stayed out of search. This sweep asks OpenVibe.AI's publishing.review_cited whether each page says what its
 * sources say, and records the verdict as an ai_editor review (service.recordAiEditorReview): an approval indexes the
 * page ("Checked by OpenVibe's AI editor"), a rejection keeps it noindex and waits for a person in Network's review
 * queue. It never writes text.
 *
 * The sources are the published revision's citations with their quoted text, or, for a file in one of OpenVibers' own
 * GitHub repositories (the OpenVibe wiki's READMEs), the whole file at that commit: the first sweep (12-15) rejected
 * pages whose details were in the README but not in the short quote kept with the citation. A citation with no text
 * supports nothing, so a page whose citations carry none is recorded as rejected without asking the model (a person
 * reviews it). A policy refusal is final, as News does it; the stub provider's verdict is never recorded. A page the
 * AI editor rejected is looked at again after REVIEW_AGAIN_MS (service.aiEditorQueue), unless a person decided.
 */
const crypto = require('crypto');

const PER_TICK = 3;
// A review whose run failed for that page (its answer did not fit the editor's form, its input was refused, or its key
// met a different input) is asked again an hour later with a new key, at most REVIEW_TRIES times, then recorded as
// rejected for a person (12-15: OpenVibe.AI answers a key it has seen with that same run, and a key it has seen with a
// different input with idempotency.conflict, so one page's failed review came back on every tick, 26 times).
const REVIEW_TRIES = 3;
const REVIEW_RETRY_MS = 60 * 60 * 1000;
const failedForThePage = (err) => /^(output|input)\.|^idempotency\./.test(String(err && err.code || ''));

const clean = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);

/** The page's prose as paragraphs: headings, tables (the infobox), pictures, code and HTML left out, links as words. */
function paragraphsOf(markdown) {
    return String(markdown || '').split(/\n\s*\n/).map((b) => b.trim())
        .filter((b) => b && !/^(#{1,6}\s|\||!\[|```|<)/.test(b))
        .map((b) => b
            .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
            .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2').replace(/\[\[([^\]]+)\]\]/g, '$1')
            .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
            .replace(/[*_`]/g, ''))
        .map((t) => clean(t, 4000))
        .filter((t) => t.length >= 20)
        .slice(0, 60)
        .map((text) => ({ text, citations: [] }));
}

// A file in one of OpenVibers' own public repositories, at a commit: read whole from raw.githubusercontent.com.
const OWN_GITHUB = /^https:\/\/github\.com\/(OpenVibers\/[A-Za-z0-9._-]{1,100})\/blob\/([0-9a-f]{7,40})\/([A-Za-z0-9._\/-]{1,300}\.(?:md|json|txt))$/;
async function ownFile(url, fetchImpl) {
    const m = OWN_GITHUB.exec(String(url || ''));
    if (!m || typeof fetchImpl !== 'function') return null;
    try {
        const r = await fetchImpl(`https://raw.githubusercontent.com/${m[1]}/${m[2]}/${m[3]}`, { redirect: 'error', signal: AbortSignal.timeout(10000) });
        if (!r.ok) return null;
        const text = (await r.text()).trim();
        return text ? text.slice(0, 20000) : null;
    } catch { return null; }
}

function createAiEditor({ svc, platform, log = console, fetchImpl = globalThis.fetch, now = Date.now }) {
    const ai = platform && platform.ai;
    const failed = new Map();   // page id -> { n, at }

    async function reviewOne(x) {
        const n = x.page.published_revision;
        const cites = (x.citations || []).slice(0, 50);
        const record = async (decision, note) => { await svc.recordAiEditorReview(x.page.id, n, { decision, note }); return decision; };
        const sources = await Promise.all(cites.map(async (c) => {
            const content = (await ownFile(c.url, fetchImpl)) || (c.quote && c.quote.text ? String(c.quote.text).slice(0, 20000) : null);
            return {
                source_type: 'wiki',
                ...(c.url ? { url: String(c.url).slice(0, 2000) } : {}),
                title: clean(c.title || c.url || 'Source', 500),
                ...(content ? { content } : {}),
            };
        }));
        const paragraphs = paragraphsOf(x.rev.content);
        if (!sources.some((s) => s.content)) {
            return await record('rejected', 'Its sources carry no quoted text, so nothing could be checked against them. A person reviews it.');
        }
        if (!paragraphs.length) return await record('rejected', 'No paragraph to check.');
        const input = {
            site: 'OpenVibe.Wiki', kind: 'wiki page', title: clean((x.rev.fields && x.rev.fields.title) || x.page.title, 300) || 'Untitled',
            paragraphs, sources,
        };
        // The key names what is checked (a README that changed is a new question; the same text, the same answer) and
        // the try (a failed run is never asked for again under its own key).
        const what = crypto.createHash('sha256').update(JSON.stringify(input)).digest('hex').slice(0, 16);
        const tries = (failed.get(x.page.id) || {}).n || 0;
        let r;
        try {
            r = await ai.run('publishing.review_cited', input, { idempotencyKey: `wiki.ai-editor:${x.page.id}:${n}:${what}${tries ? `:r${tries}` : ''}`, totalMs: 180000 });
        } catch (err) {
            if (!/^policy\./.test(String(err && err.code || ''))) throw err;
            return await record('rejected', `OpenVibe's AI editor would not review this page (${String(err.code)}). A person reviews it.`);
        }
        if (r.synthetic) return null;
        const out = r.output || {};
        const problems = (Array.isArray(out.problems) ? out.problems : []).filter((p) => p && clean(p.text, 300));
        const decision = out.decision === 'approved' && !problems.length ? 'approved' : 'rejected';
        const note = [clean(out.note, 600), ...problems.slice(0, 5).map((p) => `- ${clean(p.text, 300)}`)].filter(Boolean).join('\n').slice(0, 2000) || null;
        return await record(decision, note);
    }

    /** One tick: the oldest pages waiting, at most `limit`. AI down or refusing: the next tick tries again. */
    async function sweep({ limit = PER_TICK } = {}) {
        if (!ai || !ai.configured) return 0;
        let done = 0;
        let asked = 0;
        for (const x of await svc.aiEditorQueue({ limit: limit + failed.size })) {
            if (asked >= limit) break;
            const f = failed.get(x.page.id);
            if (f && now() - f.at < REVIEW_RETRY_MS) continue;   // its next try is later; the others go on
            asked += 1;
            try {
                if (await reviewOne(x)) done += 1;
                failed.delete(x.page.id);
            } catch (err) {
                log.warn(`[Wiki] AI editor on ${x.page.id}: ${err.code || err.message}`);
                if (failedForThePage(err)) {
                    const k = (f ? f.n : 0) + 1;
                    if (k < REVIEW_TRIES) { failed.set(x.page.id, { n: k, at: now() }); continue; }
                    failed.delete(x.page.id);
                    await svc.recordAiEditorReview(x.page.id, x.page.published_revision, { decision: 'rejected', note: `OpenVibe's AI editor could not finish a review of this page (${REVIEW_TRIES} tries). A person reviews it.` });
                    done += 1;
                    continue;
                }
                if (String(err.code || '').startsWith('ai.')) break;
            }
        }
        return done;
    }

    return { sweep, reviewOne };
}

module.exports = { createAiEditor, paragraphsOf, ownFile, PER_TICK };
