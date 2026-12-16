'use strict';
// A wiki's description carries no source numbers (12-16, Codex's UI note #1285: Kim Possible's ended "… 87 episodes)
// [1, 4, 5]." with no sources to point to). Vibe's research run strips them from the plan's summary, and migration 0010
// cleans the one stored before (its expressions checked on production's PostgreSQL, read-only).
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { stripMarkers } = require('../server/wiki/vibe');
const src = fs.readFileSync(path.join(__dirname, '..', 'server', 'wiki', 'vibe.js'), 'utf8');
assert.ok(src.includes('description: clip(stripMarkers(plan.summary) || `A wiki about ${v.topic}.`, 1000) }'), 'the plan\'s summary, as the wiki is named');
assert.ok(src.includes('description: clip(`${stripMarkers(v.plan.summary) || `A wiki about ${v.topic}.`}`, 1000) }'), 'and when the run finishes');
assert.strictEqual(stripMarkers('Kim Possible … (series ran 2002–2007; 4 seasons, 87 episodes) [1, 4, 5].'), 'Kim Possible … (series ran 2002–2007; 4 seasons, 87 episodes).');
assert.strictEqual(stripMarkers(''), '');
const mig = fs.readFileSync(path.join(__dirname, '..', 'migrations', '0010_space_description_refs.sql'), 'utf8');
assert.match(mig, /^-- phase: migrate\n/);
assert.match(mig, /UPDATE wiki_spaces\s+SET description = regexp_replace\(/);
console.log('space-description-refs: a wiki\'s description has no source numbers');
