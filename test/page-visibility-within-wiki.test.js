'use strict';
// A new page in a private wiki (UI note #647, Codex at 390 px, 12-12): the form offered and preselected Public, with
// nothing saying how page and wiki visibility combine. A page is read as the stricter of the two, so the form offers
// only what the wiki allows, the wiki's own first and chosen, and says a page can be narrower, never wider.
const assert = require('assert');
const views = require('../server/render/views');

const render = (space, values = {}, defaultVisibility = null) => String(views.editPage({ space: { id: 1, slug: 'qa', title: 'QA', visibility: 'public', ...space }, values: { title: '', content: '', ...values }, defaultVisibility }));
const options = (html) => [...html.matchAll(/<select name="visibility">([\s\S]*?)<\/select>/g)].flatMap((m) => [...m[1].matchAll(/<option value="([a-z]+)"( selected)?>([^<]*)</g)].map((o) => `${o[2] ? '*' : ''}${o[1]}`));

// A private wiki: private only, chosen, and said.
let html = render({ visibility: 'private' });
assert.deepStrictEqual(options(html), ['*private'], 'a private wiki offers private only');
assert.ok(html.includes('Same as the wiki: Private'), 'named as the wiki\'s own');
assert.ok(/a page can be narrower than its wiki, never wider/.test(html), 'and how the two combine');
// Even a stale Public default (the wiki's "who can read a new page" set before it went private) is not offered.
assert.deepStrictEqual(options(render({ visibility: 'private' }, {}, 'public')), ['*private']);

// A members-only wiki: members, VIP, private; members chosen.
assert.deepStrictEqual(options(render({ visibility: 'members' })), ['*members', 'vip', 'private']);

// A public wiki: every choice, its default chosen, no extra line.
html = render({ visibility: 'public' }, {}, 'members');
assert.deepStrictEqual(options(html), ['public', '*members', 'vip', 'private']);
assert.ok(!/never wider/.test(html), 'nothing to explain in a public wiki');
// The wiki's settings (UI note #648): its default for new pages offers the same, the wiki's own first.
const settings = (space) => String(views.spaceSettingsPage({ space: { id: 1, slug: 'qa', title: 'QA', ...space }, roles: [] }));
const defaults = (html) => [...html.matchAll(/<select name="default_visibility">([\s\S]*?)<\/select>/g)].flatMap((m) => [...m[1].matchAll(/<option value="([a-z]+)"( selected)?>/g)].map((o) => `${o[2] ? '*' : ''}${o[1]}`));
assert.deepStrictEqual(defaults(settings({ visibility: 'private', default_visibility: 'public' })), ['*private'], 'a private wiki offers private new pages only');
assert.deepStrictEqual(defaults(settings({ visibility: 'public', default_visibility: 'members' })), ['public', '*members', 'vip', 'private']);
console.log('page-visibility-within-wiki: a page is offered only what its wiki allows, the wiki\'s own first, and told why');
