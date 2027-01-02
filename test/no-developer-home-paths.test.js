'use strict';
// No script in this repository — a test, the server, the seed script, the browser script — may load or
// start something from one person's home folder: it passes on that one machine and nowhere else. Every
// folder of the repository is scanned, not only test/.
// Left out on purpose: node_modules and .git (never source), data (the development database, not
// source), and the root itself — the dependency folder may be a link into a home folder, a link into a
// home folder is itself a violation, and a script placed at the root is not covered for that reason.
const fs = require('node:fs');
const path = require('node:path');
const { assertNoHomeLoads } = require('openvibe-shared/home-paths');

const root = path.join(__dirname, '..');
const folders = fs.readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== 'node_modules' && entry.name !== '.git' && entry.name !== 'data')
    .map((entry) => path.join(root, entry.name));
assertNoHomeLoads(folders, { root });
