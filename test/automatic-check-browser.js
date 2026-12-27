'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const h = require('openvibe-shared/browser-harness');
module.exports = async function checkedPageInChrome(url, site) {
    assert.ok(h.findChrome(), 'real Chrome is required');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `${site}-checked-chrome-`));
    const shots = process.env.OV_REVIEW_SHOTS || tmp;
    fs.mkdirSync(shots, { recursive: true });
    let b;
    try {
        b = await h.launch({ tmpDir: tmp });
        for (const width of [390, 1280]) for (const mode of ['dark', 'light']) {
            const p = await h.openPage(b, await b.newContext(), { width, height: 1000, block: ['https://*'] });
            await p.goto(url, { maxMs: 60000 });
            await p.evaluate(`new Promise((resolve,reject)=>{let n=0;const t=setInterval(()=>{if(window.OpenVibeThemeLoader){clearInterval(t);resolve()}else if(++n>200){clearInterval(t);reject(Error('theme loader missing'))}},50)})`);
            await p.evaluate(`OpenVibeThemeLoader.scheme.set('${mode}'); OpenVibeThemeLoader.display.set({motion:'reduced',seasonal:'off'}); new Promise(r=>setTimeout(r,350))`);
            const result = await p.evaluate(`({ text:document.body.innerText, width:innerWidth, scroll:document.documentElement.scrollWidth, scheme:getComputedStyle(document.documentElement).getPropertyValue('--color-scheme').trim(), links:[...document.querySelectorAll('main a')].map(a=>a.href) })`);
            assert.match(result.text, /Written with AI, checked automatically on/);
            assert.doesNotMatch(result.text, /Reviewed by a person/);
            assert.ok(result.scroll <= width + 1, `${site} ${width} ${mode} overflows to ${result.scroll}`);
            assert.equal(result.scheme, mode);
            if (width === 390) {
                // A reader's larger text (125%) or a wider system font must wrap the label, not widen the page.
                const big = await p.evaluate(`document.documentElement.style.fontSize='125%'; new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(document.documentElement.scrollWidth))))`);
                assert.ok(big <= width + 1, `${site} ${width} ${mode} at 125% text overflows to ${big}`);
                await p.evaluate(`document.documentElement.style.fontSize=''`);
            }
            assert.ok(result.links.some((url) => url.startsWith('https://')), 'source links remain available');
            fs.writeFileSync(path.join(shots, `${site}-checked-${width}-${mode}.png`), Buffer.from((await p.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
            const label = await p.evaluate(`document.querySelector('.wk-review--ai').scrollIntoView({block:'center'}); new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>{const b=document.querySelector('.wk-review--ai').getBoundingClientRect();r({left:b.left,right:b.right,top:b.top,bottom:b.bottom})})))`);
            assert.ok(label.left >= 0 && label.right <= width + 1 && label.top >= 0 && label.bottom <= 1000, 'automatic disclosure is fully visible');
            fs.writeFileSync(path.join(shots, `${site}-checked-disclosure-${width}-${mode}.png`), Buffer.from((await p.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
            await p.close();
        }
        console.log(`${site}: checked page in real Chrome at 390/1280, dark/light, with label, sources and no overflow`);
    } finally { if (b) await b.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
};
