'use strict';
/**
 * Views on everything (the owner, 12-25): every card of a public published page, on the home (the official shelves, most
 * linked, recently revised), /recent, the search, a wiki's tree and an article's subpages and backlinks, carries the one
 * ref data-ov-view="wiki:page:<id>" and a count place in its meta line; the number the server read is written on the card
 * (data-ov-views), and an unknown one is left out, never 0. The article itself opens from <main data-ov-view-open>. A
 * members, VIP or private page, a draft and every page of a private wiki get neither, also for their own editors.
 */
const assert = require('assert');
const H = require('./helpers');
const { seed } = require('../server/wiki/seed');

const official = {
    space: { slug: 'openvibe', name: 'OpenVibe', description: 'The official fixture wiki.', kind: 'official', visibility: 'public' },
    pages: [
        { title: 'OpenVibe', parent: null, body: `**OpenVibe** is a fixture. It links to [[OpenVibe.Live]] and [[OpenVibe.Notes]]. ${H.LONG}\n`, summary: 'The root.' },
        { title: 'OpenVibe.Live', parent: 'OpenVibe', body: `Live links to [[OpenVibe.Notes]]. ${H.LONG}\n`, summary: 'Live.', infobox: [{ key: 'domain', label: 'Domain', type: 'text', value: 'openvibe.live' }] },
        { title: 'OpenVibe.Notes', parent: 'OpenVibe', body: `Notes. ${H.LONG}\n`, summary: 'Notes.' },
    ],
};

/** The whole element that starts at the tag holding `at` (same-name tags nest), so a card's own count place is found. */
function elementAt(text, at) {
    const start = text.lastIndexOf('<', at);
    const name = /^<([a-z0-9]+)/i.exec(text.slice(start))[1];
    const re = new RegExp(`<${name}\\b|</${name}>`, 'gi');
    re.lastIndex = start;
    let depth = 0, m;
    while ((m = re.exec(text))) {
        depth += m[0][1] === '/' ? -1 : 1;
        if (depth === 0) return text.slice(start, m.index + m[0].length);
    }
    throw new Error('unclosed element');
}
/** Every card of this page on the page: it carries the ref, and its own count place (one). */
function cards(text, id) {
    const out = [];
    const attr = `data-ov-view="wiki:page:${id}"`;
    for (let i = text.indexOf(attr); i >= 0; i = text.indexOf(attr, i + 1)) {
        const el = elementAt(text, i);
        assert.strictEqual((el.match(/data-ov-view-count/g) || []).length, 1, `the card of ${id} has its one count place: ${el}`);
        out.push(el);
    }
    return out;
}
const links = (text, page) => (text.match(new RegExp(`href="/w/[^"/]+/${page.slug}"`, 'g')) || []).length;

(async () => {
    let known = new Map();
    let mediaUp = true;
    let stall = false;
    const fetch = async (url) => {
        const u = new URL(String(url));
        if (u.host !== 'media.test' || u.pathname !== '/api/v1/views/counts') throw new Error(`unexpected fetch ${url}`);
        if (!mediaUp) throw new Error('media down');
        if (stall) return await new Promise(() => { /* never answers: the list's budget aborts it */ });
        const counts = {};
        for (const ref of JSON.parse(u.searchParams.get('refs') || '[]')) if (known.has(ref.id)) counts[`${ref.service}:${ref.kind}:${ref.id}`] = { views: known.get(ref.id) };
        return new Response(JSON.stringify({ counts }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    const h = await H.boot({ env: { OV_MEDIA_INTERNAL_URL: 'http://media.test' }, fetch });
    const alice = { kind: 'user', subject: H.subject(), staff: false };
    const cookie = H.cookieFor(H.userToken({ subject: alice.subject, username: 'alice' }));
    try {
        await seed(h.svc, official, { log: H.quiet });
        const space = await h.svc.createSpace({ name: 'Garden', slug: 'garden', visibility: 'public' }, alice);
        const made = async (s, title, extra = {}, publish = true) => {
            const out = await h.svc.createPage(s.id, { title, body: `${title} grows here, see [[Open bed]]. ${H.LONG}`, ...extra }, alice);
            if (publish) await h.svc.publish(out.page.id, { revision: out.revision.number }, alice);
            return h.svc.findPage(s.id, out.page.slug);
        };
        const open = await made(space, 'Open bed');
        const child = await made(space, 'Seed tray', { parentId: open.id });
        const members = await made(space, 'Members bed', { parentId: open.id, visibility: 'members' });
        const priv = await made(space, 'Private bed', { visibility: 'private' });
        const draft = await made(space, 'Draft bed', {}, false);
        const hidden = await h.svc.createSpace({ name: 'Shed', slug: 'shed', visibility: 'private' }, alice);
        const shedPage = await made(hidden, 'Shed bed');
        const notes = await h.svc.findPage((await h.svc.findSpace('openvibe')).id, 'openvibe-notes');
        const live = await h.svc.findPage((await h.svc.findSpace('openvibe')).id, 'openvibe-live');
        const root = await h.svc.findPage((await h.svc.findSpace('openvibe')).id, 'openvibe');
        const quiet = [members, priv, draft, shedPage];
        known = new Map([[open.id, 42], [notes.id, 1234], [root.id, 77]]);

        const noneForQuiet = (text, where) => {
            for (const p of quiet) assert.ok(!text.includes(`wiki:page:${p.id}`), `${where}: ${p.title} has no ref and says nothing`);
        };
        /** Each listed public page: a card with the ref and the place for every link to it in the list's kind. */
        const counted = (text, page, where, n = 1) => {
            const got = cards(text, page.id);
            assert.ok(got.length >= n, `${where}: ${page.title} carries data-ov-view (${got.length})`);
            return got;
        };

        // The home: the official shelf cards (with and without a domain line), most linked and recently revised.
        let r = await H.req(h, 'GET', '/');
        assert.strictEqual(r.status, 200);
        const shelfNotes = counted(r.text, notes, 'home').find((el) => el.startsWith('<a class="sc-card wk-h-card"'));
        assert.ok(shelfNotes && shelfNotes.includes('data-ov-views="1234"'), 'the server writes the number it read on the card');
        assert.ok(shelfNotes.includes('<span class="wk-h-host wk-h-vc"> <span class="wk-vc" data-ov-view-count></span></span>'), 'a card without a domain keeps its place');
        const shelfLive = counted(r.text, live, 'home').find((el) => el.startsWith('<a class="sc-card wk-h-card"'));
        assert.ok(/<span class="wk-h-host"><span class="wk-h-dom">openvibe\.<wbr>live<\/span> <span class="wk-vc" data-ov-view-count><\/span><\/span>/.test(shelfLive) && !shelfLive.includes('data-ov-views='), 'an unknown number is left out, never 0');
        // The official shelf's "Start with…" card: its own ref, number and place, inside .wk-h-root (a count of the same
        // article elsewhere on the home cannot stand in for it).
        const rootAt = r.text.indexOf('<p class="wk-h-root">');
        assert.ok(rootAt >= 0, 'the shelf has its root card');
        const rootCard = elementAt(r.text, rootAt);
        assert.ok(rootCard.includes('Start with OpenVibe'), rootCard);
        assert.ok(rootCard.includes(`<a href="/w/openvibe/openvibe" data-ov-view="wiki:page:${root.id}" data-ov-views="77">`), `the root card carries its ref and the number read: ${rootCard}`);
        assert.strictEqual((rootCard.match(/data-ov-view-count/g) || []).length, 1, 'the root card has its one count place');
        assert.ok(rootCard.includes('<span class="wk-h-vc"> <span class="wk-vc" data-ov-view-count></span></span>'), rootCard);
        assert.ok(counted(r.text, notes, 'home').some((el) => el.startsWith('<li') && el.includes('Linked from')), 'most linked carries it');
        assert.ok(counted(r.text, open, 'home').some((el) => el.includes('data-ov-views="42"') && el.includes('in Garden')), 'recently revised carries it');
        assert.ok(!r.text.includes('data-ov-view-open'), 'the home opens no item');
        noneForQuiet(r.text, 'home');

        // /recent, the search and the tree, signed in as the owner who reads every page of hers.
        r = await H.req(h, 'GET', '/recent');
        for (const p of [open, child, notes, live]) counted(r.text, p, '/recent');
        assert.strictEqual(cards(r.text, open.id).length, links(r.text, open));
        noneForQuiet(r.text, '/recent');

        r = await H.req(h, 'GET', '/search?q=bed', { cookie });
        assert.ok(r.text.includes('Private bed') && r.text.includes('Members bed') && r.text.includes('Shed bed'), 'the owner finds her own restricted pages');
        const hit = counted(r.text, open, '/search')[0];
        assert.ok(hit.includes('data-ov-views="42"') && /Garden <span class="wk-vc" data-ov-view-count><\/span><\/span>/.test(hit));
        noneForQuiet(r.text, '/search');

        r = await H.req(h, 'GET', '/s/garden', { cookie });
        assert.ok(r.text.includes('Draft bed') && r.text.includes('Private bed'));
        for (const p of [open, child]) {
            const row = counted(r.text, p, '/s/garden')[0];
            assert.ok(row.startsWith('<span class="wk-tree-row"') && !row.includes('<ul'), 'the ref is on the row, not on the branch with its subpages');
        }
        noneForQuiet(r.text, '/s/garden');
        r = await H.req(h, 'GET', '/s/shed', { cookie });
        assert.ok(r.text.includes('Shed bed') && !r.text.includes('data-ov-view'), 'a private wiki says nothing');

        // The article: its <main> opens it, its subpages and backlinks are cards too.
        r = await H.req(h, 'GET', '/w/garden/open-bed', { cookie });
        assert.ok(r.text.includes(`<main id="main" class="wk-main" data-ov-view-open="wiki:page:${open.id}">`));
        assert.ok(r.text.includes(`data-ov-view-count="wiki:page:${open.id}" data-ov-views="42"`), 'its number stands in the meta line');
        assert.ok(r.text.includes('Members bed'), 'the owner sees the members subpage');
        counted(r.text, child, 'subpages');
        noneForQuiet(r.text, 'article');
        assert.ok(!r.text.includes('wiki-views.js'), 'no script of the wiki opens it');
        for (const p of quiet) {
            const path = p === shedPage ? '/w/shed/shed-bed' : `/w/garden/${p.slug}`;
            r = await H.req(h, 'GET', path, { cookie });
            assert.strictEqual(r.status, 200, path);
            assert.ok(!r.text.includes('data-ov-view'), `${path} opens nothing and shows no number`);
        }

        // Media down: every card keeps its ref and its place, and no number is made up.
        // A stalled Media: the list waits its one short budget, and its number comes later from the browser, or never.
        const slow = await made(space, 'Slow bed');
        known.set(slow.id, 5);
        stall = true;
        const started = Date.now();
        r = await H.req(h, 'GET', '/search?q=slow');
        assert.ok(Date.now() - started < 900, `a stalled Media holds the list back at most its budget (${Date.now() - started} ms)`);
        const stalled = counted(r.text, slow, 'Media stalled')[0];
        assert.ok(!stalled.includes('data-ov-views='), 'a read that came too late is no number');
        stall = false;

        const late = await made(space, 'Late bed');
        known.set(late.id, 9);
        mediaUp = false;
        r = await H.req(h, 'GET', '/search?q=late');
        const down = counted(r.text, late, 'Media down')[0];
        assert.ok(!down.includes('data-ov-views='), 'a failed read is no number, never 0');
        console.log('views everywhere: every public card has its ref and count place, private pages neither');
    } finally {
        await h.stop();
    }
})().catch((err) => { console.error(err); process.exit(1); });
