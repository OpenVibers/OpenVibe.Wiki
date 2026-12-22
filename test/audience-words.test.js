'use strict';
// Plan 235 (12-22): the wiki's settings said Public where a page said Everyone, a page's private said Only me although
// everyone with a role in the wiki reads it, and the new-page default pointed at a Share sheet without a route. One set of
// words everywhere; a page says who reads it now apart from the wiki's default for new pages, and links to its control.
const assert = require('assert');
const views = require('../server/render/views');

const opts = (html, name) => [...html.matchAll(new RegExp(`<select name="${name}">([\\s\\S]*?)</select>`, 'g'))]
    .flatMap((m) => [...m[1].matchAll(/<option value="([a-z]+)"( selected)?>([^<]*)</g)].map((o) => `${o[2] ? '*' : ''}${o[1]}=${o[3]}`));
const spaceOf = (x) => ({ id: 1, slug: 'qa', name: 'QA', visibility: 'public', default_visibility: 'public', ...x });
const wikiSettings = (x) => String(views.spaceSettingsPage({ space: spaceOf(x), roles: [] }));
const pageSettings = (x, page, canManage = true) => String(views.pageSettingsPage({
    space: spaceOf(x), page: { id: 'pg_1', slug: 'bread', title: 'Bread', state: 'published', published_revision: 2, visibility: 'public', noindex: 0, ...page },
    v: { headNumber: 2, jobs: [], attachments: [] }, parents: [], canManage, shareUrl: 'https://openvibe.wiki/w/qa/bread',
}));

// The wiki, its default and a page name each audience the same way, and that is the Share sheet's Everyone.
const EVERYONE = 'Everyone (anyone, signed in or not)';
const PRIVATE = 'Private (people with a role in this wiki)';
let html = wikiSettings({});
assert.ok(opts(html, 'visibility').includes(`*public=${EVERYONE}`), 'the wiki says Everyone');
assert.ok(opts(html, 'default_visibility').includes(`*public=${EVERYONE}`), 'its default for new pages says Everyone');
html = pageSettings({}, { visibility: 'private' });
assert.deepStrictEqual(opts(html, 'visibility'), [`public=${EVERYONE}`, 'members=Members (any signed-in OpenVibe account)', 'vip=VIP (the wiki owner&#39;s OpenVibe.VIP members)', `*private=${PRIVATE}`]);
assert.ok(!/Only me<\/option>|>Public</.test(html), 'no Only me for a page role holders read, no Public');

// The default is about pages made from now on, and the wiki's settings say how to reach one page's control.
html = wikiSettings({ default_visibility: 'members' });
assert.ok(html.includes('<h2 id="new-pages">'), 'the default has an anchor a page links to');
assert.ok(/starting choice for pages made from now on\. Pages that exist keep who can read them/.test(html));
assert.ok(/open it and choose Page settings, then Who can read it/.test(html));

// A page: who reads it now (the stricter of page and wiki), a route to its control, and the wiki's default kept apart.
html = pageSettings({ visibility: 'members', default_visibility: 'private' }, { visibility: 'public' });
assert.ok(html.includes('Who can read it now: <strong>Members (any signed-in OpenVibe account)</strong>'), 'the effective audience, not the column');
assert.ok(html.includes('<a href="#visibility">Change</a>') && html.includes('<h2 id="visibility">'), 'a route to the page control');
assert.ok(/New pages in this wiki start as Private\. That default changes this page only if an owner applies it/.test(html));
assert.ok(html.includes('href="/s/qa/settings#new-pages"'), 'and the way to that default');
// Its stored wider choice stays chosen (saving never rewrites it) and says the wiki holds it; nothing wider is new.
assert.deepStrictEqual(opts(html, 'visibility').map((o) => o.split('=')[0]), ['*public', 'members', 'vip', 'private']);
assert.ok(html.includes(`${EVERYONE}, held to the wiki: Members`) && html.includes('Same as the wiki: Members'));
assert.deepStrictEqual(opts(pageSettings({ visibility: 'private' }, { visibility: 'private' }), 'visibility').map((o) => o.split('=')[0]), ['*private'], 'a private wiki offers nothing wider');

// An editor who is not an owner sees who reads it, without links to controls they cannot use.
html = pageSettings({}, {}, false);
assert.ok(html.includes(`Who can read it now: <strong>${EVERYONE}</strong>`) && !html.includes('#visibility') && !html.includes('#new-pages'));
console.log('audience-words: one set of audience words; a page says who reads it now, apart from the default, with a route');
