'use strict';
/**
 * "Vibe a wiki" while OpenVibe.AI is busy (429): the job waits for Retry-After, but not forever.
 *
 *   - Two page writers at once: when one meets a full quota the other finishes its page and starts no new one, and
 *     the job gives its lease back only after both are done (nothing keeps calling AI during the wait).
 *   - The waits add up; once they would pass WIKI_VIBE_MAX_WAIT_HOURS (24) the job stops with a plain message, keeps the
 *     pages it wrote, and the worker never takes it again. A job saved before the count existed starts at none.
 */
const assert = require('assert');
const H = require('./helpers');

const MED = (n) => `med_01J8Z6Q3KX0000000000000${String(n).padStart(3, '0')}`;
const LONG = 'Kim Possible is a teenager who saves the world between classes, with her best friend and a naked mole-rat. '.repeat(6);
const SIX_HOURS = 6 * 3600;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
    const A = H.subject();
    const writes = [];          // every wiki.generate_page call, by title
    let rufusDelay = 300;       // Rufus is still being written when Ron meets the full quota
    const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
    const sources = (focus) => [
        { source_type: 'wikipedia', url: 'https://en.wikipedia.org/wiki/Kim_Possible', title: 'Kim Possible — Wikipedia', content: LONG, retrieved_at: '2026-12-23T10:00:00.000Z', provenance: { provider: 'wikipedia', license: 'CC BY-SA 4.0' } },
        { source_type: 'fandom', url: `https://kimpossible.fandom.com/wiki/${encodeURIComponent(focus || 'Kim_Possible')}`, title: 'Kim Possible Wiki', content: LONG, retrieved_at: '2026-12-23T10:00:00.000Z', provenance: { provider: 'fandom', license: 'CC BY-SA 3.0' } },
    ];
    const page = (title) => ({
        title, summary: `${title} is part of Kim Possible.`, lead: `**${title}** is part of the show. ${LONG}`,
        sections: [{ heading: 'Premise', body: LONG, citations: [0] }], infobox: [], images: [], citations: [0, 1],
    });
    const fetchStub = async (url, init = {}) => {
        const u = new URL(url);
        if (u.host === 'ai.internal') {
            if (u.pathname !== '/api/v1/runs' || init.method !== 'POST') return json(404, {});
            const b = JSON.parse(init.body);
            const id = `run_${Math.random().toString(36).slice(2)}`;
            if (b.workflow === 'research.gather') return json(201, { run: { id, status: 'succeeded', output: { sources: sources(b.input.focus), facts: [], providers: { wikipedia: { ok: true, count: 1 } } } } });
            if (b.workflow === 'image.picture') return json(201, { run: { id, status: 'succeeded', output: { mode: 'find', media: [], count: 0 } } });
            if (b.workflow === 'wiki.generate_space') {
                return json(201, { run: { id, status: 'succeeded', output: { title: 'Kim Possible', summary: 'An animated series.', pages: [
                    { title: 'Kim Possible', kind: 'overview' }, { title: 'Ron Stoppable', kind: 'character' },
                    { title: 'Rufus', kind: 'character' }, { title: 'Shego', kind: 'character' },
                ] } } });
            }
            if (b.workflow === 'wiki.generate_page') {
                writes.push(b.input.title);
                if (b.input.title === 'Ron Stoppable') return json(429, { code: 'quota.exceeded', detail: 'daily budget used' }, { 'Retry-After': String(SIX_HOURS) });
                if (b.input.title === 'Rufus' && rufusDelay) await sleep(rufusDelay);
                return json(201, { run: { id, status: 'succeeded', output: page(b.input.title) } });
            }
            return json(404, {});
        }
        if (u.host === 'media.internal') return json(200, { id: MED(1), visibility: 'public', owner: { subject: A, app: 'wiki' }, lifecycle_status: 'ready' });
        return json(404, { error: 'stub: no route' });
    };
    const h = await H.boot({
        fetch: fetchStub,
        env: { OV_MEDIA_INTERNAL_URL: 'http://media.internal', OV_AI_INTERNAL_URL: 'http://ai.internal', WIKI_VIBE_CONCURRENCY: '2' },
    });
    const tok = H.userToken({ subject: A });
    const vibe = async (id) => (await H.req(h, 'GET', `/api/v1/vibes/${id}`, { token: tok })).json.vibe;
    const due = (id) => h.db.prepare('UPDATE wiki_vibes SET retry_at = 1 WHERE id = ?').run(id);
    try {
        let r = await H.req(h, 'POST', '/api/v1/vibes', { token: tok, body: { topic: 'Kim Possible', size: 'quick' } });
        assert.strictEqual(r.status, 202, r.text);
        const id = r.json.vibe.id;

        // The main page, then Ron and Rufus at once: Ron meets the quota while Rufus is being written.
        assert.strictEqual(await h.vibes.tick(), true);
        const atReturn = writes.slice();
        await sleep(rufusDelay * 3);
        assert.deepStrictEqual(writes, atReturn, 'no writer is still calling AI after the job gave its lease back');
        assert.ok(!writes.includes('Shego'), `the other writer started no new page during the wait: ${writes.join(', ')}`);
        let v = await vibe(id);
        assert.strictEqual(v.status, 'writing');
        assert.ok(v.waiting_until, 'it waits for Retry-After');
        assert.deepStrictEqual(v.pages.map((p) => [p.title, p.status]), [['Kim Possible', 'done'], ['Ron Stoppable', 'waiting'], ['Rufus', 'done'], ['Shego', 'waiting']]);
        let row = await h.db.prepare('SELECT progress, lease_owner FROM wiki_vibes WHERE id = ?').get(id);
        assert.strictEqual(row.lease_owner, null, 'the lease is given back');
        assert.strictEqual(row.progress.waited_ms, SIX_HOURS * 1000, 'the wait is counted');

        // A job saved by the release before this one has no count: it starts at none, not at "over the limit".
        const progress = { ...row.progress };
        delete progress.waited_ms;
        await h.db.prepare('UPDATE wiki_vibes SET progress = ?::jsonb WHERE id = ?').run(JSON.stringify(progress), id);

        // Ron stays refused. Four waits of six hours reach 24 hours and the job still waits; the fifth would pass it.
        rufusDelay = 0;
        for (let i = 1; i <= 4; i++) {
            await due(id);
            assert.strictEqual(await h.vibes.tick(), true);
            v = await vibe(id);
            assert.strictEqual(v.status, 'writing', `wait ${i}: still waiting`);
            row = await h.db.prepare('SELECT progress FROM wiki_vibes WHERE id = ?').get(id);
            assert.strictEqual(row.progress.waited_ms, i * SIX_HOURS * 1000);
        }
        await due(id);
        assert.strictEqual(await h.vibes.tick(), true);
        v = await vibe(id);
        assert.strictEqual(v.status, 'failed', JSON.stringify(v));
        assert.strictEqual(v.waiting_until, null);
        assert.match(v.error, /OpenVibe\.AI stayed busy for over 24 hours, so this wiki stopped\. The pages already written stay\./);
        assert.deepStrictEqual(v.pages.map((p) => [p.title, p.status]), [['Kim Possible', 'done'], ['Ron Stoppable', 'waiting'], ['Rufus', 'done'], ['Shego', 'done']], 'the pages it wrote stay');
        assert.ok(v.finished_at);

        // Never taken again, and no more AI calls.
        await due(id);
        const before = writes.length;
        assert.strictEqual(await h.vibes.tick(), false, 'a stopped job is not taken again');
        assert.strictEqual(writes.length, before);

        // The progress page says so in plain words, and the page it did not write says so too.
        r = await H.req(h, 'GET', `/vibe/${id}`, { token: tok });
        assert.strictEqual(r.status, 200);
        assert.match(r.text, /Stopped · 3 of 4 pages/);
        assert.match(r.text, /OpenVibe\.AI stayed busy for over 24 hours/);
        assert.match(r.text, /data-title="Ron Stoppable"><span>Ron Stoppable<\/span><small>not written<\/small>/);
        assert.match(r.text, /data-active="0"/, 'it no longer polls');
        assert.strictEqual((await H.req(h, 'GET', '/w/kim-possible/shego')).status, 200, 'a written page is kept');
        console.log('vibe busy bound: all checks passed');
    } finally {
        await h.stop();
    }
})().catch((err) => { console.error(err); process.exit(1); });
