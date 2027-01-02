'use strict';
// Size budgets for openvibe.wiki's home page (roadmap WS-T task 1, openvibe-shared/perf-budget): the server as
// it runs (a fresh database), measured without a browser. Budgets sit a little above the 2026-09-26
// measurement; raising one is a decision to state in the commit.
//   node test/perf-budget.test.js
const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { measure, check, format } = require('openvibe-shared/perf-budget');

const BUDGETS = {
    htmlRawKB: 87, // 87 openvibe-shared v4.531.0 (2026-12-26: measured 86.6, raised by pin-bump from 85.5); 85.5 openvibe-shared v4.492.0 (2026-12-23: measured 85.1, raised by pin-bump from 84); 84 openvibe-shared v4.479.0 (2026-12-21: measured 83.9, raised by pin-bump from 81); 81 Task 159 home hero copy (2026-12-17: measured 80.8, raised from 80); 80 openvibe-publishing v1.9.0 (2026-12-16: measured 79.6, raised by pin-bump from 79.5); 79.5 openvibe-shared v4.422.0 (2026-12-13: measured 79.5, raised by pin-bump from 76.5); 76.5 openvibe-shared v4.405.0 (2026-12-11: measured 76.4, raised by pin-bump from 75.5); 75.5 openvibe-shared v4.350.0 (2026-11-29: measured 75.1, raised by pin-bump from 75); 75 openvibe-shared v4.336.0 (2026-11-21: measured 74.6, raised by pin-bump from 74); 74 openvibe-shared v4.291.0 (2026-11-17: measured 73.9, raised by pin-bump from 68); 68 openvibe-shared v4.285.0 (2026-11-16: measured 67.7, raised by pin-bump from 67.5); 67.5 openvibe-shared v4.256.0 (2026-11-14: measured 67.2, raised by pin-bump from 51); 51 openvibe-shared v4.228.0 (2026-11-12: measured 50.9, raised by pin-bump from 50.5); 50.5 openvibe-shared v4.202.0 (2026-11-11: measured 50.5, raised by pin-bump from 50); 50: measured 49.6 with openvibe-shared 4.190.0 (2026-11-10: the site name's dropdown, the footer's online strip, the balances pill); 48.2: measured 46.2 with openvibe-shared 4.163.0, plus room for 4.162.0–4.163.0, 2026-11-09
    htmlBrotliKB: 15, // 15 openvibe-shared v4.531.0 (2026-12-26: measured 14.7, raised by pin-bump from 14.5); 14.5 openvibe-shared v4.479.0 (2026-12-21: measured 14.3, raised by pin-bump from 14); 14 openvibe-shared v4.422.0 (2026-12-13: measured 13.7, raised by pin-bump from 13.5); 13.5 openvibe-shared v4.391.0 (2026-12-10: measured 13.1, raised by pin-bump from 13); 13 openvibe-shared v4.291.0 (2026-11-17: measured 12.7, raised by pin-bump from 12.5); 12.5 openvibe-shared v4.256.0 (2026-11-14: measured 12.1, raised by pin-bump from 11.5); 11.5: measured 11.0-11.1 with openvibe-shared 4.190.0 (2026-11-10: the site name's dropdown, the footer's online strip, the balances pill); 11: measured 10.5 with openvibe-shared 4.163.0, plus room for 4.162.0–4.163.0, 2026-11-09
    jsFiles: 7, // 7 the home's fold (2026-12-29: measured 7, openvibe-shared ov-fold-first.js in its head; ov-fold.js comes only when it folds); 6 openvibe-shared v4.576.0 (2026-12-29: measured 6, raised by pin-bump from 5); 5 (theme-loader, web-runtime, navbar, footer, boost: openvibe-shared/shell adds web-runtime, 2026-10-04)
    jsRawKB: 394.5, // 2026-11-10: openvibe-shared 4.197.0 (the menu's row of places, the You tab's row, the Sign in mark, the tooltip); 393: measured 392.5 with openvibe-shared 4.190.0 (2026-11-10: the site name's dropdown, the footer's online strip, the balances pill); 376.7: measured 368.7 with openvibe-shared 4.163.0, plus room for 4.162.0–4.163.0, 2026-11-09
    jsBrotliKB: 94, // 94: measured 93.7 KB brotli with openvibe-shared 4.190.0 (2026-11-10: the site name's dropdown, the footer's online strip, the balances pill); 89.8: measured 89.7 KB brotli with openvibe-shared 4.186.0 (2026-11-10: the mark's Working and Thinking states, the Dock and the menu as one sheet, bare controls styled by the loader); 89.5: measured 87.5 with openvibe-shared 4.163.0, plus room for 4.162.0–4.163.0, 2026-11-09
    cssFiles: 5, // 5 openvibe-shared v4.576.0 (2026-12-29: measured 5, raised by pin-bump from 3); 3 openvibe-shared v4.547.0 (2026-12-27: measured 3, raised by pin-bump from 2); 1
    cssRawKB: 118.5, // 118.5 openvibe-shared v4.604.0 (2027-01-02: measured 118.1, raised by pin-bump from 118); 118 (2027-01-01, was 117: measured 117.1 with openvibe-shared v4.598.0); 117 the home's fold (2026-12-29: measured 116.7, the first-visit place of each folded block); 115.5 openvibe-shared v4.576.0 (2026-12-29: measured 115.3, raised by pin-bump from 106.5); 106.5 openvibe-shared v4.561.0 (2026-12-28: measured 106.1, raised by pin-bump from 106); 106 openvibe-shared v4.559.0 (2026-12-28: measured 105.9, raised by pin-bump from 104.5); 104.5 openvibe-shared v4.554.0 (2026-12-27: measured 104.3, raised by pin-bump from 104); 104 openvibe-shared v4.549.0 (2026-12-27: measured 103.9, raised by pin-bump from 103.5; shared footer.css, kit.css and the new kit styles grew); 103.5 openvibe-shared v4.547.0 (2026-12-27: measured 103.2, raised by pin-bump from 77); 77 views on every list (2026-12-26: measured 76.6, the count place and the one-line card meta); 76 openvibe-shared v4.515.0 (2026-12-24: measured 75.6, raised by pin-bump from 75); 75 (2026-12-18: measured 74.7 with the 44 px history and breadcrumb targets, #506); 74.5 (2026-12-16: measured 74.0 with the page actions as a row, UI note #1468); 74 openvibe-shared v4.439.0 (2026-12-15: measured 73.7, raised by pin-bump from 73.6); 73.6 (2026-12-13: Roles as labelled rows on a phone, note #849; CI measured 73.6); 73 openvibe-shared v4.427.0 (2026-12-13: measured 72.6, raised by pin-bump from 72.5); 72.5 openvibe-shared v4.383.0 (2026-12-09: measured 72.5, raised by pin-bump from 72.4); 72.4 history cards on a phone (2026-12-09: measured 72.4); 71 no-text-arrows-1123 (2026-11-23: measured 70.5, the breadcrumbs' drawn chevron); 70 openvibe-shared v4.291.0 (2026-11-17: measured 69.9, raised by pin-bump from 63); 63 openvibe-shared v4.284.0 (2026-11-16: measured 62.6, raised by pin-bump from 62.5); 62.5 openvibe-shared v4.256.0 (2026-11-14: measured 62.2, raised by pin-bump from 61); 61 openvibe-shared v4.248.0 (2026-11-14: measured 60.9, raised by pin-bump from 58.5); 58.5 openvibe-shared v4.228.0 (2026-11-12: measured 58.4, raised by pin-bump from 53.6); 53.6: measured 48.6 with openvibe-shared 4.163.0, plus room for 4.162.0–4.163.0, 2026-11-09
    cssBrotliKB: 22.5, // 22.5 openvibe-shared v4.600.0 (2027-01-01: measured 22.1, raised by pin-bump from 22); 22 openvibe-shared v4.576.0 (2026-12-29: measured 21.6, raised by pin-bump from 19.5); 19.5 openvibe-shared v4.554.0 (2026-12-27: measured 19.2, raised by pin-bump from 19); 19 openvibe-shared v4.547.0 (2026-12-27: measured 18.9, raised by pin-bump from 14); 14 openvibe-shared v4.515.0 (2026-12-24: measured 13.8, raised by pin-bump from 13.7); 13.7 (2026-12-16: measured 13.6, the same); 13.5 openvibe-shared v4.388.0 (2026-12-10: measured 13.3, raised by pin-bump from 13.2); 13.2 history cards on a phone (2026-12-09: measured 13.2); 13 openvibe-shared v4.291.0 (2026-11-17: measured 12.7, raised by pin-bump from 11.5); 11.5 openvibe-shared v4.259.0 (2026-11-15: measured 11.4, raised by pin-bump from 11.3); 11.3: measured 10.1 with openvibe-shared 4.163.0, plus room for 4.162.0–4.163.0, 2026-11-09
    externalFiles: 1,   // 0
};

const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

(async () => {
    // A fresh PGlite database of this run's own in a temp dir (server/db.js WIKI_PGLITE_DIR), never the shared
    // data/pglite the dev server uses. DATABASE_URL/DATABASE_DIRECT_URL are cleared too, so an inherited one
    // cannot point the child at a database other runs are using.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ov-wiki-budget-'));
    const port = await freePort();
    const child = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'index.js')], {
        cwd: path.join(__dirname, '..'),
        env: {
            ...process.env, PORT: String(port), HOST: '127.0.0.1', NODE_ENV: 'test',
            WIKI_PGLITE_DIR: path.join(dir, 'pglite'), DATABASE_URL: '', DATABASE_DIRECT_URL: '',
        },
        stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
    // Registered at spawn: a server that already crashed has exited before the finally below, and waiting on
    // once('exit') then would never resolve (an unref'd timer does not hold the loop, so the test would end as a pass).
    const exited = new Promise((resolve) => { child.once('exit', resolve); child.once('error', resolve); });
    const base = `http://127.0.0.1:${port}`;
    try {
        let up = false;
        for (let i = 0; i < 150 && !up; i++) {
            up = await fetch(`${base}/api/health`).then((r) => r.ok).catch(() => false);
            if (!up) await new Promise((r) => setTimeout(r, 100));
        }
        assert.ok(up, `the server did not start:\n${stderr}`);
        const m = await measure({ base });
        const over = check(m, BUDGETS);
        assert.deepStrictEqual(over, [], format(m, over));
        console.log(format(m));
        console.log('perf budget: all checks passed');
    } finally {
        child.kill();
        // The server bounds its own shutdown at 10 s; wait for the real exit before removing its database.
        let timer;
        await Promise.race([exited, new Promise((resolve) => { timer = setTimeout(resolve, 12000); })]);
        clearTimeout(timer);
        fs.rmSync(dir, { recursive: true, force: true });
    }
})().catch((err) => { console.error(err); process.exitCode = 1; });
