'use strict';
// A wiki page ends with Elsewhere on OpenVibe (plan 10r(c), 12-12; Shared ov-related.js, 4.419.0), only when everyone may read
// it: a private, members-only or unpublished page's title never goes to a search.
const assert = require('assert');
const { relatedPlace } = require('../server/render/views');
const s = (v) => ({ visibility: v, slug: 'qa' });
const p = (v, state = 'published') => ({ title: 'Raspi robots', visibility: v, state });
const out = String(relatedPlace(s('public'), p('public')));
assert.match(out, /<section class="wk-related" data-ov-related data-q="Raspi robots" data-site="openvibe.wiki" data-limit="6"><\/section>/);
assert.strictEqual(String(relatedPlace(s('private'), p('public'))), '', 'not in a private wiki');
assert.strictEqual(String(relatedPlace(s('public'), p('members'))), '', 'not on a members-only page');
assert.strictEqual(String(relatedPlace(s('public'), p('public', 'draft'))), '', 'not on an unpublished page');
console.log('page-related: public published pages ask for the same elsewhere on OpenVibe; nothing private is searched');
