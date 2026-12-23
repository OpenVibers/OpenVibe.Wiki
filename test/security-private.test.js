'use strict';
/**
 * Private, members-only and unpublished wiki content reaches nobody who may not read it, on any
 * path (roadmap WS-R task 5, the private-object class). visibility.test.js, vip-gate.test.js and
 * discussion-visibility.test.js pin the rules and the machine surfaces; this suite covers the
 * class: it seeds a private space, and in a public space a private page, a members-only page, a
 * draft and an unpublished second revision, plus an AI proposal against the private page, each
 * with words found nowhere else. Then the shared route walker (openvibe-sdk/testing crawlRoutes) GETs
 * EVERY route the booted app has (plus the ones it cannot see, test/security-walk.js), with those
 * spaces, slugs, page ids, revision numbers and the proposal id in every parameter, once bare and once
 * with a search query, as anonymous, a signed-in stranger and Network staff (who get no silent access
 * to user spaces); the machine surfaces (sitemaps, feeds, llms.txt, search) are routes among them.
 * None of the words may appear (the members-only page's to anonymous: it is for any signed-in account). A viewer of the private space sees it (control), and the events
 * outbox carries none of it (the Search index gets tombstones, never the text).
 *
 *   node test/security-private.test.js
 */
const assert = require('assert');
const H = require('./helpers');
const { crawlRoutes } = require('openvibe-sdk/testing');
const { walkable } = require('./security-walk');

(async () => {
    const h = await H.boot();
    const owner = { kind: 'user', subject: H.subject(), staff: false };
    const friend = H.subject();
    const cite = [{ url: 'https://example.org/a', retrievedAt: '2026-09-20T00:00:00Z' }];
    const SECRET = {
        spaceName: 'Vault Of Whispers', hiddenTitle: 'Hidden Ledger Title', hiddenWords: 'ledger-secret-words',
        privateTitle: 'Private Plans Title', privateWords: 'private-plans-words', membersWords: 'members-only-words',
        draftTitle: 'Draft Musings Title', draftWords: 'draft-musings-words', rev2Words: 'unpublished-revision-words',
        proposalWords: 'proposal-secret-words',
    };
    const body = (w) => `${H.LONG} ${w} ${w}.`;
    let failures = 0;
    const check = async (name, fn) => { try { await fn(); console.log(`  ✓ ${name}`); } catch (e) { failures++; console.log(`  ✗ ${name}\n    ${String(e.stack || e.message).split('\n').slice(0, 10).join('\n    ')}`); } };
    try {
        const vault = await h.svc.createSpace({ name: SECRET.spaceName, slug: 'vault', visibility: 'private' }, owner);
        await h.svc.setRole(vault.id, friend, 'viewer', owner);
        const hidden = (await h.svc.createPage(vault.id, { title: SECRET.hiddenTitle, body: body(SECRET.hiddenWords), citations: cite }, owner)).page;
        await h.svc.publish(hidden.id, {}, owner);

        const open = await h.svc.createSpace({ name: 'Open Space', slug: 'open' }, owner);
        const control = (await h.svc.createPage(open.id, { title: 'Open Page', body: body('open-control-words'), citations: cite }, owner)).page;
        await h.svc.publish(control.id, {}, owner);
        // Restricted from the start (a page that was public once was legitimately public then).
        const priv = (await h.svc.createPage(open.id, { title: SECRET.privateTitle, body: body(SECRET.privateWords), citations: cite, visibility: 'private' }, owner)).page;
        await h.svc.publish(priv.id, {}, owner);
        const members = (await h.svc.createPage(open.id, { title: 'Members Page', body: body(SECRET.membersWords), citations: cite, visibility: 'members' }, owner)).page;
        await h.svc.publish(members.id, {}, owner);
        const draft = (await h.svc.createPage(open.id, { title: SECRET.draftTitle, body: body(SECRET.draftWords), citations: cite }, owner)).page;
        // A published page with a second, unpublished revision.
        await h.svc.editPage(control.id, { expectedRevision: 1, body: body(SECRET.rev2Words), summary: 'wip', citations: cite }, owner);
        const proposal = await h.svc.propose({ space: vault.id, pageId: hidden.id, title: SECRET.hiddenTitle, body: body(SECRET.proposalWords), summary: 'ai', citations: cite, workflow: { id: 'wf.test', runId: 'run_1' } }, { kind: 'system' });
        const pageIds = [hidden.id, priv.id, draft.id, members.id, proposal.id || proposal.proposal && proposal.proposal.id];

        const ownerTok = H.userToken({ subject: owner.subject, username: 'owner' });
        await check('control: the owner and a viewer of the private space read it; the open page is public', async () => {
            let r = await H.req(h, 'GET', '/w/vault/hidden-ledger-title', { cookie: H.cookieFor(H.userToken({ subject: friend, username: 'friend' })) });
            assert.strictEqual(r.status, 200, r.text.slice(0, 200));
            assert.ok(r.text.includes(SECRET.hiddenWords));
            r = await H.req(h, 'GET', `/api/v1/pages/${priv.id}`, { token: ownerTok });
            assert.strictEqual(r.status, 200, r.text.slice(0, 200));
            assert.ok(r.text.includes(SECRET.privateTitle));
            assert.strictEqual((await H.req(h, 'GET', '/w/open/open-page')).status, 200);
        });

        await check('every GET route, page and machine surface: nothing of it reaches anonymous, a stranger or staff', async () => {
            const params = (name) => {
                if (name === 'space') return ['vault', 'open', 'open', 'open'];
                if (name === 'slug') return ['hidden-ledger-title', 'private-plans-title', 'draft-musings-title', 'members-page', 'open-page'];
                if (name === 'n' || name === 'a' || name === 'b') return [1, 2, 1, 2, 2];
                if (name === 'subject') return [owner.subject, friend];
                if (name === 'format') return ['atom', 'json'];
                return [...pageIds, control.id];   // the open page last: its revision 2 is unpublished
            };
            const as = (subject, username, role = 'user') => { const token = H.userToken({ subject, username, role }); return { token, cookie: H.cookieFor(token) }; };
            const identities = { anonymous: null, stranger: as(H.subject(), 'stranger'), staff: as(H.subject(), 'staffer', 'admin') };
            // A members page is for any signed-in account: only anonymous must not see it.
            const signedIn = Object.fromEntries(Object.entries(SECRET).filter(([k]) => k !== 'membersWords'));
            const secrets = (who) => (who === 'anonymous' ? SECRET : signedIn);
            // (The query uses parts of the words: a page may echo its own query back.)
            for (const query of ['', 'q=ledger&space=vault&revision=2&from=1&to=2&a=1&b=2']) {
                const r = (await crawlRoutes(walkable(h.app), { identities, secrets, fixtures: { params, query }, writes: false })).assert();
                const unread = r.cells.filter((c) => c.outcome !== 'answered').map((c) => `${c.identity} ${c.path}: ${c.outcome}`);
                assert.deepStrictEqual(unread, [], 'every request got an answer that could be read');
                const leaks = r.cells.filter((c) => c.leaks.length).map((c) => `${c.identity} ${c.method} ${c.path} -> ${c.status}: ${c.leaks.join(', ')}`);
                assert.deepStrictEqual(leaks, []);
                console.log(`    (${r.cells.length} requests: ${r.routes.length} routes as 3 people${query ? ', with a query' : ''})`);
            }
            // The walk asks one query; the search is asked once for each kind of thing that is hidden.
            for (const q of ['private-plans', 'draft-musings', 'Hidden Ledger', 'members-only', 'unpublished-revision', 'proposal-secret']) {
                for (const p of ['/search', '/api/v1/search']) {
                    for (const [who, id] of Object.entries(identities)) {
                        const r = await H.req(h, 'GET', `${p}?q=${encodeURIComponent(q)}`, id ? { token: id.token, cookie: id.cookie } : {});
                        const hits = Object.entries(secrets(who)).filter(([, w]) => r.text.includes(w)).map(([k]) => k);
                        assert.deepStrictEqual(hits, [], `${who}: ${p}?q=${q} -> ${r.status}`);
                    }
                }
            }
        });

        await check('public events and Search index documents carry none of it (internal events are first-party only)', async () => {
            const text = JSON.stringify((await H.outbox(h)).filter((e) => e.visibility === 'public' || e.event_type === 'wiki.index_document.upserted'));
            assert.ok(text.includes('open-control-words') || text.includes('Open Page'), 'the public page is there (control)');
            const hits = Object.entries(SECRET).filter(([, w]) => text.includes(w)).map(([k]) => k);
            assert.deepStrictEqual(hits, []);
        });
    } finally {
        await h.stop();
    }
    if (failures) { console.log(`\n${failures} failure(s)`); process.exit(1); }
    console.log('\nsecurity-private: all checks passed');
    process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
