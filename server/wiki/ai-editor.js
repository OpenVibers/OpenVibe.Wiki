'use strict';
/** Automatic checks of every public AI revision, including the backlog. One repair, then a
 * dated hold; the service drops a still-failing revision after thirty days. */
const crypto = require('crypto');

const PER_TICK = 3;
// Transient infrastructure errors retry; three invalid runs become a dated automatic hold.
const REVIEW_TRIES = 3;
const REVIEW_RETRY_MS = 60 * 60 * 1000;
const failedForThePage = (err) => /^(output|input)\.|^idempotency\./.test(String(err && err.code || ''));
const COULD_NOT_FINISH = `OpenVibe's AI editor could not finish a review of this page (${REVIEW_TRIES} tries). It remains out of search.`;
const couldNotFinish = (review) => Boolean(review && review.decision === 'rejected' && review.note === COULD_NOT_FINISH);

const modelKey = (s) => String(s || '').toLowerCase().split('/').pop().replace(/^(openai|anthropic|google):/, '');
const clean = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);

/** Include the complete text, including tables and captions, in bounded chunks. */
function paragraphsOf(markdown) {
    const text = String(markdown || '').trim();
    if (text.length > 60 * 4000) throw Object.assign(new Error('The complete text exceeds the checker limit'), { code: 'input.too_large' });
    const out = [];
    for (let i = 0; i < text.length; i += 4000) out.push({ text: text.slice(i, i + 4000), citations: [] });
    return out;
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

function createAiEditor({ svc, platform, log = console, fetchImpl = globalThis.fetch }) {
    const ai = platform && platform.ai;

    async function reviewOne(x, tries = 0, claimId = null) {
        const n = x.page.published_revision;
        if (x.expired) return await svc.expireAiEditorPage(x, claimId) ? 'expired' : null;
        const current = () => svc.aiEditorReviewIsCurrent(x.page.id, n, claimId);
        const record = async (note, automaticCheck = null, decision = 'rejected') => await svc.recordAiEditorReview(x.page.id, n,
            { decision, note, claimId, automaticCheck, terminal: decision === 'rejected' }) ? decision : null;
        const sources = (x.citations || []).map((c) => {
            const m = OWN_GITHUB.exec(String(c.url || ''));
            return { source_type: 'wiki', url: m ? `https://raw.githubusercontent.com/${m[1]}/${m[2]}/${m[3]}` : c.url,
                title: clean(c.title || c.url || 'Source', 500) };
        });
        const writer = x.rev.meta?.authorship?.workflow?.model;
        let paragraphs;
        try { paragraphs = paragraphsOf([x.rev.content, x.rev.fields?.summary, JSON.stringify(x.rev.fields?.infobox || [])].filter(Boolean).join('\n\n')); }
        catch { return record('The complete text exceeds the automatic checker limit. No partial approval is allowed; this revision expires after 30 days.'); }
        const input = { site: 'OpenVibe.Wiki', kind: 'wiki page', title: clean(x.rev.fields?.title || x.page.title, 300),
            paragraphs,
            sources, automatic: true, ...(writer ? { writer_model: writer } : {}), existing_pages: x.existingPages || [] };
        const repair = async (reason) => {
            if (!await current()) return null;
            if (!x.repairs && sources.length) {
                try {
                    const r = await ai.run('publishing.repair_cited', { title: input.title, paragraphs: input.paragraphs, sources, reason },
                        { idempotencyKey: `wiki.auto-repair:${x.page.id}:${n}${tries ? `:r${tries}` : ''}`, totalMs: 180000, beforeSend: current });
                    if (await svc.repairAiEditorPage(x, r, claimId)) return 'repaired';
                } catch (err) {
                    if (!/^(policy|publication|input|output)\./.test(err.code || '')) throw err;
                    reason += ` Repair failed: ${err.code}.`;
                }
            }
            return record(reason);
        };
        if (!sources.length) return record('No cited sources. Kept out of search; this revision expires after 30 days.');
        if (x.duplicate) return repair('This is a copy of an existing page.');
        if (!writer) return repair('The original writer model was not recorded; remake with known provenance before independent checking.');
        const what = crypto.createHash('sha256').update(JSON.stringify(input)).digest('hex').slice(0, 16);
        if (!await current()) return null;
        let r;
        try {
            r = await ai.run('publishing.review_cited', input, { idempotencyKey: `wiki.auto-check:${x.page.id}:${n}:${what}${tries ? `:r${tries}` : ''}`, totalMs: 180000, beforeSend: current });
        } catch (err) {
            if (err?.code === 'run.cancelled_before_send') return null;
            // A refusal or a failed publication check is a verdict on the text: repair once. A run whose answer did not
            // fit the form (output.*) or whose input was refused (input.*) is retried by the sweep under a new key,
            // REVIEW_TRIES times, before the dated hold.
            if (!/^(policy|publication)\./.test(err?.code || '')) throw err;
            return repair(`Automatic check failed: ${err.code}.`);
        }
        if (r.synthetic) return null;
        const out = r.output || {};
        const evidence = out.automatic_check;
        const problems = (out.problems || []).map((p) => clean(p.text, 300)).filter(Boolean);
        const approved = out.decision === 'approved' && !problems.length && !out.gaps?.length &&
            evidence?.policy === 'publication-check-1' && modelKey(evidence.writer_model) === modelKey(writer) && modelKey(evidence.reader_model) && modelKey(evidence.reader_model) !== modelKey(writer) &&
            evidence.sources?.length === sources.length;
        if (!approved) return repair([clean(out.note, 600), ...problems].filter(Boolean).join('\n') || 'The independent check did not pass.');
        return record(clean(out.note, 1600), evidence, 'approved');
    }

    /** One tick: the oldest pages waiting, at most `limit`. AI down or refusing: the next tick tries again. */
    async function sweep({ limit = PER_TICK } = {}) {
        let done = 0;
        for (const x of await svc.aiEditorQueue({ limit })) {
            if (!x.expired && (!ai || !ai.configured)) continue;
            const { id, published_revision: revision } = x.page;
            const claimId = crypto.randomUUID();
            const claim = await svc.claimAiEditorReview(id, revision, x.previousClaim, claimId);
            if (!claim) continue;
            const spent = Number(claim.spent) || 0;
            // The queue's verdict is the one this claim follows (a finisher moves the claim, so a stale snapshot claims nothing).
            const failures = Number(claim.failures) || (couldNotFinish(x.aiEditor) ? REVIEW_TRIES : 0);
            try {
                if (await reviewOne(x, failures + spent, claimId)) done += 1;
                else await svc.deferAiEditorReview(id, revision, claimId, failures, 0);
            } catch (err) {
                log.warn(`[Wiki] AI editor on ${id}: ${err.code || err.message}`);
                if (failedForThePage(err)) {
                    const k = failures + 1;
                    if (k % REVIEW_TRIES) await svc.deferAiEditorReview(id, revision, claimId, k, REVIEW_RETRY_MS);
                    else if (await svc.recordAiEditorReview(id, revision, { claimId, failures: k, decision: 'rejected', note: COULD_NOT_FINISH, terminal: true })) done += 1;
                    continue;
                }
                if (err && err.runFinished) await svc.deferAiEditorReview(id, revision, claimId, failures, REVIEW_RETRY_MS, spent + 1);
                else await svc.deferAiEditorReview(id, revision, claimId, failures, 0);
                if (String(err.code || '').startsWith('ai.')) break;
            }
        }
        return done;
    }

    return { sweep, reviewOne };
}

module.exports = { createAiEditor, paragraphsOf, ownFile, PER_TICK };
