'use strict';
// A skip is a skip: with OV_SKIP_BROWSER=1 and OV_REQUIRE_BROWSER=1 both set, the home's two real-Chrome tests
// (home-fold-chrome, home-shelf-phone-chrome) must skip and exit 0, whatever Chrome this machine has — the gate is
// test/helpers/chrome.js needChrome, where the skip wins. Each file runs in its own process with both variables set,
// so no browser starts and nothing outside this machine is reached.
//   node test/browser-skip-wins-over-require.test.js
const assert = require('assert');
const path = require('path');
const { spawn } = require('child_process');

const FILES = ['home-fold-chrome', 'home-shelf-phone-chrome'];

function run(name) {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [path.join(__dirname, `${name}.test.js`)], {
            env: { ...process.env, OV_SKIP_BROWSER: '1', OV_REQUIRE_BROWSER: '1' },
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        let out = '';
        child.stdout.on('data', (d) => { out += d; });
        child.stderr.on('data', (d) => { out += d; });
        const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`${name}: took too long to reach its browser gate`)); }, 45000);
        child.on('error', reject);
        child.on('close', (code) => { clearTimeout(timer); resolve({ code, out }); });
    });
}

(async () => {
    const results = await Promise.all(FILES.map(run));
    FILES.forEach((name, i) => {
        const { code, out } = results[i];
        const tail = out.trim().split('\n').slice(-6).join(' | ');
        assert.strictEqual(code, 0, `${name}: OV_SKIP_BROWSER=1 with OV_REQUIRE_BROWSER=1 skips instead of failing (exit ${code}): ${tail}`);
        assert.ok(new RegExp(`^${name}: skipped \\(`, 'm').test(out), `${name}: says it skipped: ${tail}`);
        assert.ok(!/requires Chrome/.test(out), `${name}: never demands Chrome when a skip was asked for: ${tail}`);
    });
    console.log(`browser-skip-wins-over-require: ok (${FILES.join(', ')} skip with both variables set)`);
})().catch((e) => { console.error(e); process.exit(1); });
