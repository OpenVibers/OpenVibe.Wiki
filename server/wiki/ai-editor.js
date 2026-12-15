'use strict';
/**
 * OpenVibe.Wiki's AI editor (12-15, the owner: "make it so anything not offered to search engines is offered and
 * indexable"). A page written or imported with AI is noindex until someone approves its text; nothing did, so every
 * such page stayed out of search. This sweep asks OpenVibe.AI's publishing.review_cited whether each page says what its
 * sources say, and records the verdict as an ai_editor review (service.recordAiEditorReview): an approval indexes the
 * page ("Checked by OpenVibe's AI editor"), a rejection keeps it noindex and waits for a person in Network's review
 * queue. It never writes text.
 *
 * The sources are the published revision's citations with their quoted text. A citation with no quote supports
 * nothing, so a page whose citations carry no quote is recorded as rejected without asking the model (a person
 * reviews it). A policy refusal is final, as News does it; the stub provider's verdict is never recorded.
 */
const PER_TICK = 3;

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

function createAiEditor({ svc, platform, log = console }) {
    const ai = platform && platform.ai;

    async function reviewOne(x) {
        const n = x.page.published_revision;
        const cites = (x.citations || []).slice(0, 50);
        const record = async (decision, note) => { await svc.recordAiEditorReview(x.page.id, n, { decision, note }); return decision; };
        const sources = cites.map((c) => ({
            source_type: 'wiki',
            ...(c.url ? { url: String(c.url).slice(0, 2000) } : {}),
            title: clean(c.title || c.url || 'Source', 500),
            ...(c.quote && c.quote.text ? { content: String(c.quote.text).slice(0, 20000) } : {}),
        }));
        const paragraphs = paragraphsOf(x.rev.content);
        if (!sources.some((s) => s.content)) {
            return await record('rejected', 'Its sources carry no quoted text, so nothing could be checked against them. A person reviews it.');
        }
        if (!paragraphs.length) return await record('rejected', 'No paragraph to check.');
        let r;
        try {
            r = await ai.run('publishing.review_cited', {
                site: 'OpenVibe.Wiki', kind: 'wiki page', title: clean((x.rev.fields && x.rev.fields.title) || x.page.title, 300) || 'Untitled',
                paragraphs, sources,
            }, { idempotencyKey: `wiki.ai-editor:${x.page.id}:${n}`, totalMs: 180000 });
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
        for (const x of await svc.aiEditorQueue({ limit })) {
            try { if (await reviewOne(x)) done += 1; } catch (err) {
                log.warn(`[Wiki] AI editor on ${x.page.id}: ${err.code || err.message}`);
                if (String(err.code || '').startsWith('ai.')) break;
            }
        }
        return done;
    }

    return { sweep, reviewOne };
}

module.exports = { createAiEditor, paragraphsOf, PER_TICK };
