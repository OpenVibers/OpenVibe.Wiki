'use strict';
// Plan 235 (12-22): the wiki's settings said Public where a page said Everyone, a page's private said Only me although
// everyone with a role in the wiki reads it, and the new-page default pointed at a Share sheet without a route. One set of
// words everywhere; a page says who reads it now apart from the wiki's default for new pages, and links to its control.
// Review of 0bd5b2d (12-22): "who reads it now" must be who really does. A draft or a withdrawn page set to Everyone is
// read by the wiki's editors and owners only; VIP lets in role holders; the Share sheet adds its owner, named people and
// a link; and a stricter wiki holds a stale wider default for new pages. Each word is checked against the app's reads.
// Review of b3995466 (12-22): a save that keeps the choice (or only the search-engine box) reset the Share sheet's link or
// people list, and an unpublished page's choice opened it now (unchanged-save); the sheet's details showed to every
// editor, not only to its owner; the page's controls for publication read as if they changed who reads it now
// (current-versus-future).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const H = require('./helpers');
const views = require('../server/render/views');
const { createAccess } = require('../server/wiki/access');

let failures = 0;
async function check(name, fn) {
    try { await fn(); console.log('  ✓', name); } catch (e) { failures++; console.log('  ✗', name, '\n     ', (e.stack || String(e)).split('\n').slice(0, 6).join('\n      ')); }
}

const opts = (html, name) => [...html.matchAll(new RegExp(`<select name="${name}">([\\s\\S]*?)</select>`, 'g'))]
    .flatMap((m) => [...m[1].matchAll(/<option value="([a-z]+)"( selected)?>([^<]*)</g)].map((o) => `${o[2] ? '*' : ''}${o[1]}=${o[3]}`));
const spaceOf = (x) => ({ id: 1, slug: 'qa', name: 'QA', visibility: 'public', default_visibility: 'public', ...x });
const wikiSettings = (x) => String(views.spaceSettingsPage({ space: spaceOf(x), roles: [] }));
const pageSettings = (x, page, canManage = true, extra = {}) => String(views.pageSettingsPage({
    space: spaceOf(x), page: { id: 'pg_1', slug: 'bread', title: 'Bread', state: 'published', published_revision: 2, visibility: 'public', noindex: 0, ...page },
    v: { headNumber: 2, jobs: [], attachments: [] }, parents: [], canManage, shareUrl: 'https://openvibe.wiki/w/qa/bread', ...extra,
}));
/** The "who can read it now" line, tags and entities stripped. */
const nowLine = (html) => {
    const m = /<p data-readers="now">([\s\S]*?)<\/p>/.exec(html);
    assert.ok(m, 'the page says who reads it now');
    return m[1].replace(/<[^>]+>/g, '').replace(/&#39;/g, '\'').replace(/ · Change$/, '').replace(/^Who can read it now: /, '');
};

const EVERYONE = 'Everyone (anyone, signed in or not)';
const MEMBERS = 'Members (any signed-in OpenVibe account)';
const VIP = 'VIP (the wiki owner\'s OpenVibe.VIP members and people with a role in this wiki)';
const PRIVATE = 'Private (people with a role in this wiki)';
const EDITORS = 'Editors and owners of this wiki only';

(async () => {
    await check('the wiki, its default and a page use one set of words (Everyone, the Share sheet\'s), no Only me or Public', async () => {
        let html = wikiSettings({});
        assert.ok(opts(html, 'visibility').includes(`*public=${EVERYONE}`), 'the wiki says Everyone');
        assert.ok(opts(html, 'default_visibility').includes(`*public=${EVERYONE}`), 'its default for new pages says Everyone');
        html = pageSettings({}, { visibility: 'private' });
        assert.deepStrictEqual(opts(html, 'visibility'), [`public=${EVERYONE}`, `members=${MEMBERS}`, `vip=${VIP.replace(/'/g, '&#39;')}`, `*private=${PRIVATE}`]);
        assert.ok(!/Only me<\/option>|>Public</.test(html), 'no Only me for a page role holders read, no Public');
        html = wikiSettings({ default_visibility: 'members' });
        assert.ok(html.includes('<h2 id="new-pages">'), 'the default has an anchor a page links to');
        assert.ok(/who reads a new page once it is published; until then only editors and owners do/.test(html));
        assert.ok(/Pages that exist keep who can read them/.test(html) && /open it and choose Page settings, then Who can read it/.test(html));
    });

    await check('draft, scheduled, published and withdrawn: only a published page reads as its setting', async () => {
        assert.strictEqual(nowLine(pageSettings({}, { state: 'draft', published_revision: null })), EDITORS, 'a draft set to Everyone is not read by everyone');
        assert.strictEqual(nowLine(pageSettings({}, { state: 'scheduled', published_revision: null })), EDITORS);
        assert.strictEqual(nowLine(pageSettings({}, { state: 'unpublished' })), EDITORS, 'a withdrawn page with no open share row: editors and owners');
        assert.ok(pageSettings({}, { state: 'unpublished' }).includes(`It is withdrawn (unpublished). Who can read it once published: <strong>${EVERYONE}</strong>`));
        assert.ok(pageSettings({}, { state: 'draft' }).includes(`It is a draft. Who can read it once published: <strong>${EVERYONE}</strong>`));
        assert.strictEqual(nowLine(pageSettings({}, {})), EVERYONE, 'a published Everyone page');
    });

    await check('the four audiences, published: the stricter of page and wiki, in the words access.js decides by', async () => {
        for (const [space, page, words] of [['public', 'public', EVERYONE], ['public', 'members', MEMBERS], ['members', 'public', MEMBERS], ['public', 'vip', VIP], ['vip', 'members', VIP], ['members', 'private', PRIVATE], ['private', 'public', PRIVATE]]) {
            assert.strictEqual(nowLine(pageSettings({ visibility: space }, { visibility: page })), words, `${space} wiki, ${page} page`);
        }
        // The words against the decision itself: who canReadPage lets in for each published audience.
        const access = createAccess({ prepare: () => ({}) });
        const anon = null;
        const signedIn = { kind: 'user', subject: 'usr_A', staff: false, wikiRoles: new Map() };
        const viewer = { kind: 'user', subject: 'usr_V', staff: false, wikiRoles: new Map([[1, 'viewer']]) };
        const editor = { kind: 'user', subject: 'usr_E', staff: false, wikiRoles: new Map([[1, 'editor']]) };
        const reads = (space, page, actor) => access.canReadPage(spaceOf({ visibility: space }), { id: 'pg_1', state: 'published', visibility: 'public', ...page }, actor);
        assert.deepStrictEqual([anon, signedIn, viewer].map((a) => reads('public', {}, a)), [true, true, true], 'Everyone: anyone');
        assert.deepStrictEqual([anon, signedIn, viewer].map((a) => reads('members', {}, a)), [false, true, true], 'Members: signed in');
        assert.deepStrictEqual([anon, signedIn, viewer].map((a) => reads('vip', {}, a)), [false, false, true], 'VIP: role holders read it without VIP');
        assert.deepStrictEqual([anon, signedIn, viewer].map((a) => reads('private', {}, a)), [false, false, true], 'Private: role holders');
        for (const state of ['draft', 'scheduled', 'unpublished']) {
            assert.deepStrictEqual([anon, signedIn, viewer, editor].map((a) => reads('public', { state }, a)), [false, false, false, true], `${state}: editors and owners only`);
        }
    });

    await check('a stricter wiki with a stale wider default: new pages get the wiki\'s, and the saved default is shown apart', async () => {
        let html = pageSettings({ visibility: 'private', default_visibility: 'public' }, { visibility: 'private' });
        assert.ok(/New pages in this wiki are read, once published, by Private \(the saved default, Everyone, is wider than the wiki\)/.test(html), html.match(/New pages[^<]*/)[0]);
        assert.ok(!/read, once published, by Everyone/.test(html));
        html = wikiSettings({ visibility: 'private', default_visibility: 'public' });
        assert.deepStrictEqual(opts(html, 'default_visibility').map((o) => o.split('=')[0]), ['*private'], 'the selector shows what new pages get');
        assert.ok(html.includes('Saved default: Everyone, wider than this wiki, so new pages get Private. Saving this form stores Private.'));
        assert.ok(!wikiSettings({ visibility: 'members', default_visibility: 'vip' }).includes('data-default="held"'), 'a narrower default is not held');
        assert.ok(/read, once published, by VIP\./.test(pageSettings({ visibility: 'members', default_visibility: 'vip' }, {})));
    });

    await check('roles and sharing: the Share sheet\'s owner, named people, a transfer and a link are readers too', async () => {
        const line = (space, page, shared) => nowLine(pageSettings({ visibility: space }, page, true, { shared }));
        assert.strictEqual(line('private', {}, { audience: 'people', members: 2, transfer: false }), `${PRIVATE}; also its owner in the Share sheet, 2 people named in it`);
        assert.strictEqual(line('public', { state: 'draft' }, { audience: 'people', members: 1, transfer: true }), `Editors and owners of this wiki; also its owner in the Share sheet, 1 person named in it, the person it is offered to`);
        assert.strictEqual(line('public', { state: 'draft' }, { audience: 'link', members: 0 }), 'Editors and owners of this wiki; also its owner in the Share sheet, anyone with its address');
        assert.strictEqual(line('members', { state: 'draft' }, { audience: 'public', members: 0 }), 'Editors and owners of this wiki; also its owner in the Share sheet, anyone with its address who can read this wiki');
        assert.strictEqual(line('public', { visibility: 'vip' }, { audience: 'public', members: 0 }), `${VIP}; also its owner in the Share sheet, anyone signed in, by its share link`);
        assert.strictEqual(line('private', {}, { audience: 'public', members: 0 }), `${PRIVATE}; also its owner in the Share sheet`, 'a public row never widens a private wiki');
        assert.strictEqual(line('public', {}, { audience: 'public', members: 3 }), EVERYONE, 'nothing to add to Everyone');
        // The sheet could not be read: the page says so instead of implying nobody else.
        const html = pageSettings({ visibility: 'private' }, {}, true, { shared: 'unknown' });
        assert.ok(html.includes('data-readers="unknown"') && /could not be checked just now/.test(html));
        assert.ok(!pageSettings({ visibility: 'private' }, {}, true, { shared: null }).includes('data-readers="unknown"'));
    });

    await check('a page\'s control: a stored wider choice stays chosen and held; a non-owner gets no control links', async () => {
        let html = pageSettings({ visibility: 'members', default_visibility: 'private' }, { visibility: 'public' });
        assert.ok(html.includes('<a href="#visibility">Change</a>') && html.includes('<h2 id="visibility">'), 'a route to the page control');
        assert.ok(html.includes('href="/s/qa/settings#new-pages"'), 'and to the default');
        assert.deepStrictEqual(opts(html, 'visibility').map((o) => o.split('=')[0]), ['*public', 'members', 'vip', 'private']);
        assert.ok(html.includes(`${EVERYONE}, held to the wiki: Members`) && html.includes('Same as the wiki: Members'));
        assert.deepStrictEqual(opts(pageSettings({ visibility: 'private' }, { visibility: 'private' }), 'visibility').map((o) => o.split('=')[0]), ['*private'], 'a private wiki offers nothing wider');
        html = pageSettings({}, {}, false);
        assert.ok(nowLine(html) === EVERYONE && !html.includes('#visibility') && !html.includes('#new-pages'));
    });

    await check('current-versus-future: a draft\'s and a scheduled page\'s control is for publication, apart from who reads it now and sharing', async () => {
        const futureLine = (html) => { const m = /<p data-readers="published">([\s\S]*?)<\/p>/.exec(html); return m ? m[1].replace(/<time[^>]*>[^<]*<\/time>/g, 'TIME').replace(/<[^>]+>/g, '') : null; };
        for (const state of ['draft', 'scheduled', 'unpublished']) {
            const html = pageSettings({}, { state, published_revision: null });
            assert.ok(!/<p data-readers="now">[^\n]*#visibility/.test(html), `${state}: the line for now does not link the publication control`);
            assert.strictEqual(futureLine(html), `It is ${{ draft: 'a draft', scheduled: 'scheduled, not published yet', unpublished: 'withdrawn (unpublished)' }[state]}. Who can read it once published: ${EVERYONE} · Change`);
            assert.ok(html.includes('<h2 id="visibility">Who can read it once published</h2>') && html.includes('<label>Who can read it once published <select name="visibility">'), `${state}: the control says once published`);
            assert.ok(html.includes('data-control="publication"') && /This applies when it is published; it opens nothing now\./.test(html));
            assert.ok(html.includes('<p class="wk-share" data-control="sharing">Share it now, published or not: '), `${state}: sharing is labelled as now`);
            assert.ok(!/The Share button above sets this too/.test(html), 'the sheet and the publication choice are not called the same thing');
        }
        // A scheduled page says when it publishes.
        const runAt = '2027-01-05T09:00:00.000Z';
        const sched = String(views.pageSettingsPage({ space: spaceOf({}), page: { id: 'pg_1', slug: 'bread', title: 'Bread', state: 'scheduled', published_revision: null, visibility: 'members', noindex: 0 },
            v: { headNumber: 2, jobs: [{ action: 'publish', revision: 2, runAt, status: 'pending' }], attachments: [] }, parents: [], canManage: true, shareUrl: '' }));
        assert.strictEqual(futureLine(sched), `It is scheduled, not published yet, publishing TIME. Who can read it once published: ${MEMBERS} · Change`);
        assert.strictEqual(nowLine(sched), EDITORS, 'scheduled: the baseline is who reads it now');
        // Published: the control applies now and the line for now links it; there is no once-published line.
        const pub = pageSettings({}, {});
        assert.strictEqual(futureLine(pub), null);
        assert.ok(pub.includes('<p data-readers="now">Who can read it now: <strong>') && /<p data-readers="now">[^\n]*<a href="#visibility">Change<\/a>/.test(pub));
        assert.ok(pub.includes('<label>Who can read this page (it is published: this applies now) <select name="visibility">'));
        assert.ok(!pub.includes('data-control="publication"'));
        // The new-page form and the wiki's default are for publication too.
        const form = String(views.editPage({ space: spaceOf({}), values: { title: '' } }));
        assert.ok(form.includes('<label>Who can read it once published <select name="visibility">') && /A new page is a draft: until it is published, only editors and owners of this wiki read it\./.test(form));
        const ws = wikiSettings({});
        assert.ok(ws.includes('<label>Who can read a new page once published <select name="default_visibility">'));
        assert.ok(ws.includes('Apply it to all existing pages in this wiki too (a published page changes now, the others when they are published)'));
    });

    await check('the Share sheet\'s details are its owner\'s: anyone else sees none of them; the line uses the state read with the sheet', async () => {
        const html = pageSettings({ visibility: 'private' }, {}, true, { shared: { page: { state: 'published', visibility: 'private' }, owner: false } });
        assert.strictEqual(nowLine(html), PRIVATE, 'no owner, people, transfer or link for a non-owner');
        assert.ok(html.includes('data-readers="owner-only"') && /Its owner can also share it with people or by link; only they see with whom\./.test(html));
        assert.ok(!pageSettings({ visibility: 'private' }, {}, true, { shared: { owner: true, audience: 'people', members: 1 } }).includes('data-readers="owner-only"'));
        // The located page said draft; the sheet's transaction says published: the page describes that one moment.
        const moved = pageSettings({}, { state: 'draft', published_revision: null }, true, { shared: { page: { state: 'published', visibility: 'members' }, owner: true, audience: 'private', members: 0 } });
        assert.strictEqual(nowLine(moved), `${MEMBERS}; also its owner in the Share sheet`);
    });

    // The running app: each page's line against who the app really lets in.
    const people = new Map();
    const fetchImpl = async (url, o = {}) => {
        const u = new URL(String(url));
        const json = (status, body) => ({ ok: status < 400, status, json: async () => body });
        if (u.pathname === '/oauth/token') return json(200, { access_token: 'stub-token', token_type: 'Bearer', expires_in: 300 });
        if (u.pathname === '/internal/identity/resolve-batch') {
            const results = {};
            for (const id of JSON.parse(o.body || '{}').subject_ids || []) results[id] = people.get(id) || null;
            return json(200, { results });
        }
        if (u.pathname === '/internal/notifications/push') return json(202, { queued: true });
        throw new Error(`unexpected outbound fetch ${url}`);
    };
    const h = await H.boot({ env: { OV_NETWORK_INTERNAL_URL: 'https://network.test', OV_OAUTH_CLIENT_SECRET: 'shh' }, fetch: fetchImpl });
    const person = (username) => { const p = { subject: H.subject(), username }; people.set(p.subject, { subject: { type: 'user', id: p.subject }, username, display_name: username, avatar_url: null, banned: false }); return p; };
    const alice = person('alice'); const ed = person('ed'); const vic = person('vic'); const bob = person('bob'); const sam = person('sam');
    const tok = (u) => H.userToken({ subject: u.subject, username: u.username, aud: ['openvibe.network', 'openvibe.wiki'] });
    const as = (u) => (u ? { token: tok(u) } : {});
    const status = async (url, u) => (await H.req(h, 'GET', url, as(u))).status;
    const readers = async (url) => [await status(url, null), await status(url, sam), await status(url, vic), await status(url, ed), await status(url, bob)];
    const settingsLine = async (url) => { const r = await H.req(h, 'GET', `${url}/settings`, as(alice)); assert.strictEqual(r.status, 200, r.text.slice(0, 200)); return { line: nowLine(r.text), text: r.text }; };
    const make = async (space, title, body = {}) => {
        const r = await H.req(h, 'POST', `/api/v1/spaces/${space}/pages`, { token: tok(alice), body: { title, body: H.LONG, ...body } });
        assert.strictEqual(r.status, 201, r.text);
        return r.json.page;
    };
    const api = (method, p, body = {}) => H.req(h, method, `/api/v1${p}`, { token: tok(alice), body });
    try {
        for (const s of ['open', 'closed']) {
            assert.strictEqual((await api('POST', '/spaces', { slug: s, name: s, kind: 'user', visibility: 'public' })).status, 201);
            assert.strictEqual((await api('PUT', `/spaces/${s}/roles/${ed.subject}`, { role: 'editor' })).status, 200);
            assert.strictEqual((await api('PUT', `/spaces/${s}/roles/${vic.subject}`, { role: 'viewer' })).status, 200);
        }

        await check('app: draft, published and withdrawn Everyone pages say who the app lets in (anon, stranger, viewer, editor, bob)', async () => {
            const p = await make('open', 'Everyone draft', { visibility: 'public' });
            const url = `/w/open/${p.slug}`;
            assert.strictEqual((await settingsLine(url)).line, 'Editors and owners of this wiki; also its owner in the Share sheet');
            assert.deepStrictEqual(await readers(url), [404, 404, 404, 200, 404], 'only editors and owners read the draft');
            assert.strictEqual((await api('POST', `/pages/${p.id}/publish`)).status, 200);
            assert.strictEqual((await settingsLine(url)).line, EVERYONE);
            assert.deepStrictEqual(await readers(url), [200, 200, 200, 200, 200], 'published Everyone: anyone');
            assert.strictEqual((await api('POST', `/pages/${p.id}/unpublish`)).status, 200);
            const w = await settingsLine(url);
            // Withdrawing keeps the Everyone share row, and locate opens such a page by its address: the line says so.
            assert.strictEqual(w.line, 'Editors and owners of this wiki; also its owner in the Share sheet, anyone with its address', 'withdrawn: what the app does');
            assert.ok(w.text.includes(`It is withdrawn (unpublished). Who can read it once published: <strong>${EVERYONE}</strong>`));
            assert.deepStrictEqual(await readers(url), [200, 200, 200, 200, 200]);
        });

        await check('app: a stricter wiki with a stale Everyone default says Private for new pages, and a new page is Private', async () => {
            assert.strictEqual((await api('PATCH', '/spaces/closed', { visibility: 'private' })).status, 200);
            const space = await h.db.prepare("SELECT visibility, default_visibility FROM wiki_spaces WHERE slug = 'closed'").get();
            assert.deepStrictEqual([space.visibility, space.default_visibility], ['private', 'public'], 'the stale default is real');
            const p = await make('closed', 'Made after');
            assert.strictEqual((await api('POST', `/pages/${p.id}/publish`)).status, 200);
            const url = `/w/closed/${p.slug}`;
            const { line, text } = await settingsLine(url);
            assert.ok(/read, once published, by Private \(the saved default, Everyone, is wider than the wiki\)/.test(text));
            assert.strictEqual(line, `${PRIVATE}; also its owner in the Share sheet`);
            assert.deepStrictEqual(await readers(url), [404, 404, 200, 200, 404], 'role holders, nobody else');
            const ws = await H.req(h, 'GET', '/s/closed/settings', as(alice));
            assert.ok(ws.text.includes('Saved default: Everyone, wider than this wiki, so new pages get Private.'));
        });

        await check('app: a person named in the Share sheet reads a private page and is counted; no-op and error saves keep the line', async () => {
            const p = await make('closed', 'Board pack');
            assert.strictEqual((await api('POST', `/pages/${p.id}/publish`)).status, 200);
            const put = await H.req(h, 'PUT', `/api/v1/page/${p.id}/share`, { token: tok(alice), headers: { 'x-requested-with': 'ov-share' }, body: { audience: 'people', members: [{ subject: { type: 'user', id: bob.subject }, role: 'viewer' }] } });
            assert.strictEqual(put.status, 200, put.text);
            const url = `/w/closed/${p.slug}`;
            const want = `${PRIVATE}; also its owner in the Share sheet, 1 person named in it`;
            assert.strictEqual((await settingsLine(url)).line, want);
            assert.deepStrictEqual(await readers(url), [404, 404, 200, 200, 200], 'bob reads it with no role');
            // Saving the same choice changes nothing; a refused save shows the error and the same line.
            const same = await H.req(h, 'POST', `${url}/settings`, { token: tok(alice), form: { op: 'visibility', visibility: 'private' } });
            assert.strictEqual(same.status, 303, same.text.slice(0, 200));
            assert.strictEqual((await settingsLine(url)).line, want);
            const bad = await H.req(h, 'POST', `${url}/settings`, { token: tok(alice), form: { op: 'visibility', visibility: 'nobody' } });
            assert.strictEqual(bad.status, 422, bad.text.slice(0, 200));
            assert.strictEqual(nowLine(bad.text), want);
            assert.deepStrictEqual(await readers(url), [404, 404, 200, 200, 200]);

            // The details are the sheet owner's: ed, an editor of the wiki, sees none of them.
            const asEd = await H.req(h, 'GET', `${url}/settings`, as(ed));
            assert.strictEqual(asEd.status, 200, asEd.text.slice(0, 200));
            assert.strictEqual(nowLine(asEd.text), PRIVATE, 'no "1 person named in it" for someone the sheet is not shown to');
            assert.ok(asEd.text.includes('data-readers="owner-only"'));
            const own = await h.sharing.readersOf({ kind: 'user', subject: alice.subject }, p.id);
            const other = await h.sharing.readersOf({ kind: 'user', subject: ed.subject }, p.id);
            assert.deepStrictEqual(own, { page: { state: 'published', visibility: 'private' }, owner: true, audience: 'people', members: 1, transfer: false });
            assert.deepStrictEqual(other, { page: { state: 'published', visibility: 'private' }, owner: false });
        });

        await check('unchanged-save: the same choice, the search-engine box or a new revision keeps a link; an unpublished page\'s choice opens nothing now', async () => {
            const row = async (id) => await h.db.prepare('SELECT audience, revision FROM shares WHERE service = ? AND kind = ? AND resource_id = ?').get('wiki', 'page', id);
            const p = await make('open', 'Shared by link', { visibility: 'private' });
            assert.strictEqual((await api('POST', `/pages/${p.id}/publish`)).status, 200);
            const put = await H.req(h, 'PUT', `/api/v1/page/${p.id}/share`, { token: tok(alice), headers: { 'x-requested-with': 'ov-share' }, body: { audience: 'link' } });
            assert.strictEqual(put.status, 200, put.text);
            const url = `/w/open/${p.slug}`;
            const shared = await row(p.id);
            assert.strictEqual(shared.audience, 'link');
            assert.deepStrictEqual(await readers(url), [404, 200, 200, 200, 200], 'anyone signed in reads it by link');
            // The same choice in the form, then only the search-engine box (form and API), then a new published revision.
            const same = await H.req(h, 'POST', `${url}/settings`, { token: tok(alice), form: { op: 'visibility', visibility: 'private' } });
            assert.strictEqual(same.status, 303, same.text.slice(0, 200));
            assert.deepStrictEqual(await row(p.id), shared, 'an unchanged save keeps the link');
            const box = await H.req(h, 'POST', `${url}/settings`, { token: tok(alice), form: { op: 'visibility', visibility: 'private', noindex: '1' } });
            assert.strictEqual(box.status, 303, box.text.slice(0, 200));
            assert.strictEqual((await api('PATCH', `/pages/${p.id}`, { noindex: false })).status, 200);
            assert.deepStrictEqual(await row(p.id), shared, 'a search-engine-only save keeps the link');
            const ed2 = await api('POST', `/pages/${p.id}/revisions`, { expected_revision: 1, body: `${H.LONG}\n\nA second revision.` });
            assert.ok(ed2.status === 200 || ed2.status === 201, ed2.text);
            assert.strictEqual((await api('POST', `/pages/${p.id}/publish`, { revision: 2 })).status, 200);
            assert.strictEqual((await row(p.id)).audience, 'link', 'publishing a new revision keeps the link');
            assert.deepStrictEqual(await readers(url), [404, 200, 200, 200, 200]);
            // A real change of a published page's choice moves the sharing now.
            assert.strictEqual((await H.req(h, 'POST', `${url}/settings`, { token: tok(alice), form: { op: 'visibility', visibility: 'members' } })).status, 303);
            assert.strictEqual((await row(p.id)).audience, 'private', 'a changed choice of a published page applies now');

            // A draft set to Everyone for its publication is not opened now; publishing opens it.
            const d = await make('open', 'Draft for later', { visibility: 'private' });
            const durl = `/w/open/${d.slug}`;
            assert.strictEqual((await H.req(h, 'POST', `${durl}/settings`, { token: tok(alice), form: { op: 'visibility', visibility: 'public' } })).status, 303);
            assert.strictEqual((await h.db.prepare('SELECT visibility FROM wiki_pages WHERE id = ?').get(d.id)).visibility, 'public', 'the choice for publication is stored');
            assert.strictEqual((await row(d.id)).audience, 'private', 'the draft stays Only me');
            assert.deepStrictEqual(await readers(durl), [404, 404, 404, 200, 404], 'nobody new reads the draft');
            assert.strictEqual((await settingsLine(durl)).line, 'Editors and owners of this wiki; also its owner in the Share sheet');
            assert.strictEqual((await api('POST', `/pages/${d.id}/publish`)).status, 200);
            assert.strictEqual((await row(d.id)).audience, 'public');
            assert.deepStrictEqual(await readers(durl), [200, 200, 200, 200, 200], 'published: everyone');
            // Withdrawn, its Everyone row still opens it by address; a narrower choice for publication closes that now.
            assert.strictEqual((await api('POST', `/pages/${d.id}/unpublish`)).status, 200);
            assert.deepStrictEqual(await readers(durl), [200, 200, 200, 200, 200]);
            assert.strictEqual((await H.req(h, 'POST', `${durl}/settings`, { token: tok(alice), form: { op: 'visibility', visibility: 'private' } })).status, 303);
            assert.strictEqual((await row(d.id)).audience, 'private');
            assert.deepStrictEqual(await readers(durl), [404, 404, 404, 200, 404], 'a narrower choice ends sharing with Everyone at once');
        });

        await check('publish-narrower: a draft shared with Everyone and published as VIP or Members is read as its setting, not by every account', async () => {
            const row = async (id) => await h.db.prepare('SELECT audience FROM shares WHERE service = ? AND kind = ? AND resource_id = ?').get('wiki', 'page', id);
            for (const visibility of ['vip', 'members']) {
                // The sheet's Everyone on a draft ("look at this before I publish it") leaves a VIP or Members column alone.
                const p = await make('open', `Shown before ${visibility}`, { visibility });
                const url = `/w/open/${p.slug}`;
                const put = await H.req(h, 'PUT', `/api/v1/page/${p.id}/share`, { token: tok(alice), headers: { 'x-requested-with': 'ov-share' }, body: { audience: 'public' } });
                assert.strictEqual(put.status, 200, put.text);
                assert.strictEqual((await h.db.prepare('SELECT visibility FROM wiki_pages WHERE id = ?').get(p.id)).visibility, visibility);
                assert.ok((await settingsLine(url)).text.includes('Who can read it once published: <strong>'), 'the page promises its setting once published');
                assert.strictEqual((await api('POST', `/pages/${p.id}/publish`)).status, 200);
                if (visibility === 'vip') assert.deepStrictEqual(await readers(url), [403, 403, 200, 200, 403], 'VIP once published: role holders, not every signed-in account');
                else assert.deepStrictEqual(await readers(url), [404, 200, 200, 200, 200], 'Members once published: signed-in accounts');
                assert.strictEqual((await row(p.id)).audience, 'private', `${visibility}: publishing ends sharing with Everyone`);
            }
            // Link and people sharing someone chose still stay through a publish (the review's unchanged-save point).
            const l = await make('open', 'Link before vip', { visibility: 'vip' });
            const put = await H.req(h, 'PUT', `/api/v1/page/${l.id}/share`, { token: tok(alice), headers: { 'x-requested-with': 'ov-share' }, body: { audience: 'link' } });
            assert.strictEqual(put.status, 200, put.text);
            assert.strictEqual((await api('POST', `/pages/${l.id}/publish`)).status, 200);
            assert.strictEqual((await row(l.id)).audience, 'link', 'a link stays');
        });

        await check('two saves at once: a published VIP page set to Everyone and back to VIP ends with no Everyone row', async () => {
            // Both saves read the page before either wrote; the second compared VIP with that stale VIP, skipped the share
            // row and left it Everyone beside a VIP column, and every signed-in account read the VIP page.
            const row = async (id) => (await h.db.prepare('SELECT audience FROM shares WHERE service = ? AND kind = ? AND resource_id = ?').get('wiki', 'page', id)).audience;
            const p = await make('open', 'Saved twice', { visibility: 'vip' });
            assert.strictEqual((await api('POST', `/pages/${p.id}/publish`)).status, 200);
            const actor = () => ({ kind: 'user', subject: alice.subject, staff: false });
            // The order is pinned, never left to the store (on PostgreSQL two calls at once take the row lock in either
            // order): the Everyone save reaches its transaction first and waits there, the VIP save reads the page (still
            // VIP: nothing is written yet) and reaches its own, and only then does the Everyone save run and commit; the
            // VIP save's transaction starts after that commit.
            const orig = h.db.tx;
            const gate = () => { let open; const p = new Promise((r) => { open = r; }); return { p, open }; };
            const aAtTx = gate(), bAtTx = gate(), aCommitted = gate();
            let calls = 0;
            h.db.tx = async (fn, o) => {
                const n = calls++;
                if (n === 0) { aAtTx.open(); await bAtTx.p; try { return await orig(fn, o); } finally { aCommitted.open(); } }
                if (n === 1) { bAtTx.open(); await aCommitted.p; }
                return await orig(fn, o);
            };
            try {
                const a = h.svc.setPageVisibility(p.id, { visibility: 'public' }, actor());
                await aAtTx.p;
                await Promise.all([a, h.svc.setPageVisibility(p.id, { visibility: 'vip' }, actor())]);
            } finally { h.db.tx = orig; }
            const col = (await h.db.prepare('SELECT visibility FROM wiki_pages WHERE id = ?').get(p.id)).visibility;
            assert.strictEqual(col, 'vip', 'the later save wins the column');
            assert.strictEqual(await row(p.id), 'private', 'the share row follows the column that was written');
            assert.deepStrictEqual(await readers(`/w/open/${p.slug}`), [403, 403, 200, 200, 403], 'VIP: role holders, not every signed-in account');
        });
    } finally {
        await h.stop();
    }

    // 390 and 1280 px in real Chrome with wiki.css: the longest line wraps inside the screen; nothing scrolls sideways.
    let hb;
    try { hb = require('openvibe-shared/browser-harness'); } catch { hb = null; }
    if (process.env.OV_SKIP_BROWSER !== '1' && process.env.OV_REQUIRE_BROWSER === '1' && !(hb && hb.findChrome())) throw new Error('audience-words: a browser is required (OV_REQUIRE_BROWSER=1) and no Chrome was found (set CHROME_BIN)');
    if (process.env.OV_SKIP_BROWSER === '1' || !hb || !hb.findChrome()) console.log('  - 390/1280: skipped (no Chrome)');
    else {
        await check('390 and 1280 px: who reads it now and the default fit the screen', async () => {
            const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'wiki.css'), 'utf8');
            const body = pageSettings({ visibility: 'vip', default_visibility: 'public' }, { state: 'draft', visibility: 'public' }, true, { shared: { audience: 'people', members: 12, transfer: true } });
            const doc = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/wiki.css"></head><body><main style="padding:0 16px">${body}</main></body></html>`;
            const server = http.createServer((req, res) => {
                if (req.url === '/wiki.css') { res.writeHead(200, { 'content-type': 'text/css' }); return res.end(css); }
                res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(doc);
            });
            await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
            const browser = await hb.launch({ tmpDir: fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-audience-')) });
            const measure = `(() => ({ doc: document.documentElement.scrollWidth, fit: document.documentElement.clientWidth,
                lines: [...document.querySelectorAll('[data-readers], [data-default]')].map((x) => Math.round(x.getBoundingClientRect().right)) }))()`;
            try {
                for (const width of [390, 1280]) {
                    const p = await hb.openPage(browser, await browser.newContext(), { width, height: 800 });
                    await p.goto(`http://127.0.0.1:${server.address().port}/`, { maxMs: 6000 });
                    const m = await p.evaluate(measure);
                    assert.ok(m.lines.length >= 2 && m.lines.every((r) => r <= m.fit), `${width}: ${JSON.stringify(m)}`);
                    assert.ok(m.fit <= width && m.doc === m.fit, `${width}: no sideways scroll ${JSON.stringify(m)}`);
                }
            } finally {
                await browser.close();
                server.close();
            }
        });
    }

    if (failures) { console.error(`audience-words: ${failures} failed`); process.exit(1); }
    console.log('audience-words: who reads a page now is who the app lets in, and new pages get the wiki-held default');
})().catch((e) => { console.error(e); process.exit(1); });
