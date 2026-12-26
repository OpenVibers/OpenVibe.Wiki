'use strict';
/**
 * The Vibe progress list counts only completed, currently public pages. The fixture is a local wiki and
 * a saved job; no AI, Media or other real service is used.
 */
const assert = require('assert');
const vm = require('vm');
const H = require('./helpers');

const row = (body, title) => {
    const m = new RegExp('<li\\b[^>]*data-title="' + title + '"[^>]*>[\\s\\S]*?<\\/li>').exec(body);
    assert.ok(m, 'progress row exists: ' + title);
    return m[0];
};
function noViews(body, title) {
    const item = row(body, title);
    assert.ok(!/data-ov-view(?:-count)?=|data-ov-view-count\b/.test(item), 'no view marker or count: ' + title);
}
async function nextPollReloads(body, latest, path) {
    const section = /<section\b[^>]*id="wk-vp"[^>]*>/.exec(body)[0];
    const attrs = Object.fromEntries([...section.matchAll(/(data-[\w-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
    const script = [...body.matchAll(/<script>([\s\S]*?)<\/script>/g)].find((m) => m[1].includes("getElementById('wk-vp')"))[1];
    const scheduled = [], replaced = [];
    const root = { getAttribute: (name) => attrs[name] };
    vm.runInNewContext(script, {
        document: { getElementById: () => root, body: { contains: (el) => el === root } },
        window: { fetch: async () => ({ ok: true, json: async () => latest }) },
        setTimeout: (fn) => scheduled.push(fn),
        location: { pathname: path, replace: (to) => replaced.push(to) },
    });
    assert.strictEqual(scheduled.length, 1);
    scheduled.shift()();
    await new Promise(setImmediate);
    assert.deepStrictEqual(replaced, [path], 'the first poll after the page changed refreshes the displayed list');
}

(async () => {
    const h = await H.boot();
    const owner = { kind: 'user', subject: H.subject(), staff: false };
    try {
        const space = await h.svc.createSpace({ name: 'Progress fixture', slug: 'progress-fixture', visibility: 'public' }, owner);
        async function page(title, visibility = 'public', publish = true) {
            const p = await h.svc.createPage(space.id, { title, visibility, body: H.LONG }, owner);
            if (publish) await h.svc.publish(p.page.id, { revision: p.revision.number }, owner);
            return h.svc.findPage(space.id, p.page.slug);
        }
        const open = await page('Complete public');
        const unfinished = await page('Still writing'); // Even an existing public row cannot make an unfinished item count.
        const hidden = await page('Complete private', 'private');
        const draft = await page('Complete draft', 'public', false);
        const planned = [open, unfinished, hidden, draft, { title: 'Complete unknown', slug: 'complete-unknown' }];
        const statuses = ['done', 'writing', 'done', 'done', 'done'];
        const id = H.subject('vib');
        const time = Date.now();
        const plan = { pages: planned.map((p) => ({ title: p.title, slug: p.slug, kind: 'other' })) };
        const progress = { pages: Object.fromEntries(planned.map((p, i) => [p.slug, { status: statuses[i], sources: 2, images: 0 }])) };
        await h.db.prepare("INSERT INTO wiki_vibes (id,space_id,topic,lang,size,status,requested_by,plan,progress,created_at,updated_at) VALUES (?,?,?,'en','quick','writing',?,?::jsonb,?::jsonb,?,?)")
            .run(id, space.id, 'Progress fixture', owner.subject, JSON.stringify(plan), JSON.stringify(progress), time, time);
        const path = '/vibe/' + id;
        const first = await H.req(h, 'GET', path);
        assert.strictEqual(first.status, 200, first.text);
        const publicRow = row(first.text, open.title);
        assert.ok(publicRow.includes('data-ov-view="wiki:page:' + open.id + '"'), 'the finished public row names its own page id');
        assert.strictEqual((publicRow.match(/data-ov-view-count\b/g) || []).length, 1, 'one count place on that same row');
        assert.ok(!publicRow.includes('data-ov-views='), 'unknown counts are left unknown, not fabricated');
        for (const p of [unfinished, hidden, draft, planned[4]]) noViews(first.text, p.title);

        const firstJson = (await H.req(h, 'GET', path + '.json')).json;
        assert.deepStrictEqual(firstJson.pages.map((p) => [p.page_id, p.public]), [[open.id, true], [null, false], [null, false], [null, false], [null, false]]);
        await h.svc.setPageVisibility(open.id, { visibility: 'private' }, owner);
        const latest = (await H.req(h, 'GET', path + '.json')).json;
        assert.deepStrictEqual([latest.pages[0].page_id, latest.pages[0].public], [null, false]);
        const fresh = await H.req(h, 'GET', path);
        assert.strictEqual(fresh.status, 200);
        noViews(fresh.text, open.title);
        assert.ok(!fresh.text.includes('data-ov-view="wiki:page:' + open.id + '"'));
        await nextPollReloads(first.text, latest, path);
        console.log('vibe progress views: finished public counts, unfinished/private/unknown do not; privacy change refreshes the list');
    } finally { await h.stop(); }
})().catch((err) => { console.error(err); process.exit(1); });
