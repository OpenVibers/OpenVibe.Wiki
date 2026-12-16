'use strict';
// An article's actions wrap as a row with gaps, never a "·" left at a line's end (12-16, Codex's UI note #1468: on the
// Link, Play, Space, Inventory and Deals articles at 390 px a dot hung after Ask your agent and another before History,
// two of them around a hidden Save button). Checked on production's Link article with this markup and CSS: no dots,
// Share, Ask your agent / Save, History in two even rows.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'server', 'render', 'views.js'), 'utf8');
assert.ok(src.includes('<nav class="wk-actions" aria-label="Page actions">${actions.map((a) => html`<span class="wk-act">${a}</span>`)}</nav>'));
assert.ok(!/\$\{i \? ' · ' : ''\}\$\{a\}/.test(src), 'no text separators');
assert.ok(src.includes('if (site) actions[0] = html`${actions[0]} <button data-ov-save'), 'Save is in the Share and Ask group');
const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'wiki.css'), 'utf8');
assert.match(css, /nav\.wk-actions \{ display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; \}/);
assert.match(css, /nav\.wk-actions \.wk-act \{ display: contents; \}/);
console.log('header-actions-gaps: page actions wrap with gaps, no dangling dots');
