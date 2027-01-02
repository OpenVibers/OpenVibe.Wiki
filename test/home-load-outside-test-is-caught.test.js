'use strict';
/**
 * The home-path guard covers the whole repository, not only test/: a script outside test/ that loads a
 * library from one person's home folder passes on that one machine and nowhere else, exactly as a test
 * that does. This runs this repository's own guard (test/no-developer-home-paths.test.js, copied into a
 * temporary tree with the repository's top-level folders) three times: a clean tree must pass, a
 * home-folder load in scripts/seed.js must fail the guard naming that file, and one in a test file must
 * still fail it naming that file. Nothing is loaded from a home folder here: the two scripts written
 * into the temporary trees are only read by the guard, never run.
 *
 *   node test/home-load-outside-test-is-caught.test.js
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const guard = path.join(__dirname, 'no-developer-home-paths.test.js');
// A home folder that belongs to nobody, held in pieces so that this file is not itself such a load.
const script = (file) => 'const lib = ' + 'require(' + "'/home/seed-dev/work/wiki-checkout/" + file + "'" + ');\nmodule.exports = lib;\n';

/** A temporary tree shaped like the repository, with this repository's guard in its test/. */
function tree() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-home-guard-'));
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (entry.isDirectory() && entry.name !== 'node_modules' && entry.name !== '.git') {
            fs.mkdirSync(path.join(dir, entry.name));
        }
    }
    fs.copyFileSync(guard, path.join(dir, 'test', 'no-developer-home-paths.test.js'));
    return dir;
}

/** Run the copied guard; its openvibe-shared comes from this repository's own dependencies. */
function run(dir) {
    const r = spawnSync(process.execPath, [path.join(dir, 'test', 'no-developer-home-paths.test.js')], {
        cwd: dir,
        encoding: 'utf8',
        env: { ...process.env, NODE_PATH: path.join(root, 'node_modules') },
    });
    return { status: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

const trees = [];
try {
    const clean = tree();
    trees.push(clean);
    const ok = run(clean);
    assert.strictEqual(ok.status, 0, 'a tree with no home-folder load passes the guard:\n' + ok.out);

    const seed = tree();
    trees.push(seed);
    fs.writeFileSync(path.join(seed, 'scripts', 'seed.js'), script('seeds/local.js'));
    const inScript = run(seed);
    assert.notStrictEqual(inScript.status, 0, 'a home-folder load in scripts/seed.js fails the guard:\n' + inScript.out);
    assert.match(inScript.out, /scripts\/seed\.js:\d+ loaded or started/, 'the guard names scripts/seed.js:\n' + inScript.out);

    const spec = tree();
    trees.push(spec);
    fs.writeFileSync(path.join(spec, 'test', 'old-browser.test.js'), script('node_modules/some-browser-lib'));
    const inTest = run(spec);
    assert.notStrictEqual(inTest.status, 0, 'a home-folder load in a test still fails the guard:\n' + inTest.out);
    assert.match(inTest.out, /test\/old-browser\.test\.js:\d+ loaded or started/, 'the guard names the test:\n' + inTest.out);

    console.log('the home-path guard covers scripts outside test/ and still covers test/ itself');
} finally {
    for (const dir of trees) fs.rmSync(dir, { recursive: true, force: true });
}
