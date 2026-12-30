'use strict';
/**
 * The few things Wiki's real-Chrome tests do on top of openvibe-shared/browser-harness: decide whether a browser runs
 * (OV_SKIP_BROWSER=1 skips on purpose, OV_REQUIRE_BROWSER=1 makes a missing Chrome an error, else no Chrome skips),
 * start one that reaches nothing but this machine, wait for the page instead of sleeping, and set a cookie.
 * The same form as OpenVibe.Codes' test/helpers/chrome.js.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const h = require('openvibe-shared/browser-harness');

const say = (s) => fs.writeSync(1, s + '\n');

/** Exits now when no browser is to run: 0 for a skip, 1 when a browser is required and there is none. */
function needChrome(name) {
    if (process.env.OV_SKIP_BROWSER === '1') { say(`${name}: skipped (OV_SKIP_BROWSER=1)`); process.exit(0); }
    if (h.findChrome()) return;
    if (process.env.OV_REQUIRE_BROWSER === '1') { fs.writeSync(2, `${name}: a browser is required (OV_REQUIRE_BROWSER=1) and no Chrome was found (set CHROME_BIN)\n`); process.exit(1); }
    say(`${name}: skipped (no Chrome; set CHROME_BIN)`);
    process.exit(0);
}

/** Headless Chrome in a temporary profile; every host but this machine fails to resolve. close() removes the profile. */
async function start() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-chrome-'));
    const b = await h.launch({ tmpDir, args: ['--no-proxy-server', '--disable-dev-shm-usage', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'] });
    const close = b.close;
    b.close = async () => { await close(); fs.rmSync(tmpDir, { recursive: true, force: true }); };
    return b;
}

/** Waits for the expression to be truthy in the page and answers its value. */
async function until(p, expression, { timeout = 15000, why = expression } = {}) {
    return h.eventually(async () => {
        const v = await p.evaluate(expression);
        if (!v) throw new Error(`never became true: ${why}`);
        return v;
    }, { timeout });
}

const setCookie = (p, name, value, url) => p.send('Network.setCookie', { name, value, url, path: '/' });

module.exports = { needChrome, start, until, setCookie, say };
