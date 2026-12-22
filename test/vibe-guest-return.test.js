'use strict';
/**
 * "Vibe a wiki" for a signed-out person (plan card 89, PRODUCT-04): the reason sign-in is needed comes before the
 * greyed-out form, and signing in returns to /vibe with the chosen topic still filled in, from the link, the form's
 * button and a form sent while signed out. The return is a local path only; a signed-in person sees no note.
 */
const assert = require('assert');
const H = require('./helpers');
const views = require('../server/render/views');
const { sanitizeNext } = require('../server/auth/session');

const config = { baseUrl: 'https://openvibe.wiki', networkUrl: 'https://openvibe.network' };
const KIM = '/vibe?topic=Kim+Possible';

// The return path: the topic in a query on /vibe, nothing else, and never another site.
assert.strictEqual(views.vibeNext('Kim Possible'), KIM);
assert.strictEqual(views.vibeNext(''), '/vibe');
assert.strictEqual(views.vibeNext(undefined), '/vibe');
assert.strictEqual(views.vibeNext(' \t\n '), '/vibe');
assert.strictEqual(views.vibeNext('a\u0000b\nc'), '/vibe?topic=abc', 'control characters are dropped');
assert.strictEqual(views.vibeNext('x'.repeat(300)).length, '/vibe?topic='.length + 120, 'the topic is capped like the form');
for (const hostile of ['//evil.com', 'https://evil.com', '/\\evil.com', '&next=//evil.com']) {
    const next = views.vibeNext(hostile);
    assert.ok(next.startsWith('/vibe?topic='), next);
    assert.strictEqual(new URLSearchParams(next.slice('/vibe?'.length)).get('topic'), hostile);
    assert.strictEqual(sanitizeNext(next, config), next, 'sign-in keeps it as a local path');
}

(async () => {
    const h = await H.boot();
    const tok = H.userToken({ subject: H.subject() });
    try {
        // A guest picks an idea: the note first, then the form, both returning to the same topic.
        let r = await H.req(h, 'GET', '/vibe?topic=Kim%20Possible');
        assert.strictEqual(r.status, 200);
        const note = r.text.indexOf('id="wk-vibe-signin"');
        const form = r.text.indexOf('<form class="wk-vibe-form"');
        assert.ok(note > 0 && form > 0 && note < form, 'the sign-in reason comes before the form');
        const noteHtml = r.text.slice(note, r.text.indexOf('</p>', note));
        assert.match(noteHtml, /needs an OpenVibe account/);
        assert.match(noteHtml, /up to 3 a day/);
        assert.match(noteHtml, /your topic stays/);
        assert.ok(noteHtml.includes(`href="/auth/login?next=${encodeURIComponent(KIM)}"`), noteHtml);
        assert.match(r.text, /<form class="wk-vibe-form" action="\/auth\/login" method="get"><input type="hidden" name="next" value="\/vibe\?topic=Kim\+Possible">/);
        assert.match(r.text, /<input id="wk-vibe-topic" name="topic"[^>]*value="Kim Possible"[^>]*disabled>/, 'the box shows the topic but cannot be used yet');
        assert.match(r.text, /Sign in to vibe/);

        // The sign-in it leads to remembers the topic for the way back.
        r = await H.req(h, 'GET', `/auth/login?next=${encodeURIComponent(KIM)}`);
        assert.ok(r.status >= 300 && r.status < 400, String(r.status));
        assert.match(r.headers.get('set-cookie') || '', new RegExp(`ov_oauth_next=${encodeURIComponent(KIM).replace(/[+%]/g, (c) => `\\${c}`)}`));

        // Without a topic: the same note, back to /vibe.
        r = await H.req(h, 'GET', '/vibe');
        assert.match(r.text, /id="wk-vibe-signin"[^]*you come back here/);
        assert.match(r.text, /href="\/auth\/login\?next=%2Fvibe"/);
        assert.match(r.text, /<input type="hidden" name="next" value="\/vibe">/);

        // A form sent while signed out (a page opened before signing out): 401, and the topic survives the sign-in.
        r = await H.req(h, 'POST', '/vibe', { form: { topic: 'Kim Possible', size: 'quick' } });
        assert.strictEqual(r.status, 401);
        assert.ok(r.text.includes(`href="/auth/login?next=${encodeURIComponent(KIM)}"`), 'the sign-in page returns to the topic');

        // Signed in: no note, the real form.
        r = await H.req(h, 'GET', '/vibe?topic=Kim%20Possible', { cookie: `ov_token=${tok}` });
        assert.strictEqual(r.status, 200);
        assert.ok(!r.text.includes('wk-vibe-signin'), 'a signed-in person is not told to sign in');
        assert.match(r.text, /<form class="wk-vibe-form" action="\/vibe" method="post">/);
        console.log('vibe guest return: all checks passed');
    } finally {
        await h.stop();
    }
})().catch((err) => { console.error(err); process.exit(1); });
