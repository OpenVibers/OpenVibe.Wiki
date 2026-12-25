'use strict';
/**
 * Registry terms link in ordinary rendered text only (server/terms-linker.js, plan card 38): every fixture
 * below is a real article body, rendered by the page's own renderer (server/render/blocks.js) and then
 * linked, one body at a time so the one-link-a-section rule never hides a mistake.
 *
 * Ordinary text links: a paragraph, a list item, a table cell, a callout's body, a timeline line, a step,
 * the text after a fence that closes, and after a nested fence that closes. No-link areas do not: fenced
 * code (top level, nested with an inner fence, tildes, a fence left open to the end of the page, a fence
 * inside a block that holds ":::"), inline code, a quote, a heading, a link, a [[link]] (also to a page
 * that does not exist yet), a block's title, a callout title, a hero kicker, a card's title and kicker, a
 * step's title, a chat (the speaker's name and the quoted words), the infobox and a byline. A name is never a term: person auto-linking stays off.
 *
 * The shared linker knows code, quotes, headings and links by tag, so those fixtures guard the renderer
 * (a fence that stops closing would show here). The rest (from the missing-page [[link]] down) link
 * without markNoLink: each is its own failure when the marks are taken out. A chat time with no digit
 * first ("(noon)") keeps the speaker's name a separate word, so that fixture can fail too.
 */
const assert = require('assert');
const { createTermsLinker, markNoLink } = require('../server/terms-linker');
const { renderBody } = require('../server/render/blocks');

const T = 'Europa Clipper';
const TERM_URL = 'https://openvibe.wiki/europa-clipper';
const TEAM_URL = 'https://openvibe.network/team';
const TERMS = [
    { id: 'europa-clipper', label: T, url: TERM_URL, kind: 'concept', site: 'wiki' },
    { id: 'openvibe-team', label: 'OpenVibe team', url: TEAM_URL, kind: 'concept', site: 'network' },
];

const LINKS = {
    paragraph: `The ${T} left the pad.`,
    'list item': `- The ${T} left the pad.`,
    'table cell': `| Probe |\n|---|\n| The ${T} |`,
    'callout body': `:::callout{tone="info"}\nThe ${T} left the pad.\n:::`,
    'timeline line': `:::timeline\n2026-01-01: The ${T} left the pad.\n:::`,
    'step detail': `:::steps\nLaunch: fly the ${T}\n:::`,
    'after a closed fence': '```\ncode\n```\n\n' + `The ${T} left the pad.`,
    'after a closed nested fence': '````md\n```\ncode\n```\n````\n\n' + `The ${T} left the pad.`,
};

const PLAIN = {
    'top-level fence': '```\n' + `The ${T} in code.\n` + '```',
    'nested fence, after the inner close': '````md\n```\nx\n```\n' + `The ${T} is still code.\n` + '````',
    'tilde fence': '~~~\n' + `The ${T} in code.\n` + '~~~',
    'fence open to the end': 'Intro.\n\n```\n' + `The ${T} to the end.\n`,
    'fence holding ::: inside a callout': ':::callout{tone="info"}\n```\n:::\n' + `The ${T} in code.\n` + '```\n:::',
    'inline code': `Type \`${T}\` here.`,
    quote: `> The ${T} is quoted.`,
    heading: `## The ${T}`,
    link: `[The ${T}](https://example.org/)`,
    '[[link]]': `See [[${T}]].`,
    '[[link]] to a missing page': `See [[${T}]].`,
    'infobox title and value': `:::infobox{title="${T}"}\nName: ${T}\n:::`,
    'timeline title': `:::timeline{title="${T}"}\n2026-01-01: launch\n:::`,
    'stats title': `:::stats{title="${T}"}\nProbes: 3\n:::`,
    'cards title': `:::cards{title="${T}"}\ngood | One | Two | Three\n:::`,
    'steps title': `:::steps{title="${T}"}\nLaunch: go\n:::`,
    'callout title': `:::callout{tone="info" title="${T}"}\nNothing here.\n:::`,
    'hero kicker': `:::hero{kicker="${T}"}\nNothing here.\n:::`,
    // A card's and a step's own title and kicker are headings too. Nothing after the words joins them to the next
    // span (no note, a detail that opens with a bracket), so each of these links when its mark is missing.
    'card title': `:::cards\ngood | Probe | The ${T}\n:::`,
    'card kicker': `:::cards\ngood | The ${T}. | Probe\n:::`,
    'step title': `:::steps\nFly the ${T}: (about an hour) go\n:::`,
    'chat speaker': `:::chat\n${T} · (noon): hello\n:::`,
    'chat words': `:::chat\nAda · 12:01: the ${T} left\n:::`,
    'chat title': `:::chat{title="${T}"}\nAda · 12:01: hello\n:::`,
    byline: ':::section{by="usr_01HZZZZZZZZZZZZZZZZZZZZZZZ"}\nNothing here.\n:::',
};

const linksIn = (html) => (html.match(/<a class="ov-term"/g) || []).length;

(async () => {
    const reg = { asks: 0 };
    const fetchImpl = async () => { reg.asks += 1; return { ok: true, status: 200, json: async () => ({ version: 'z1', count: TERMS.length, terms: TERMS }) }; };
    const linker = createTermsLinker({ baseUrl: 'https://registry.test', fetchImpl, log: { warn() {} } });
    const render = (source, exists) => renderBody(source, {
        currentSpace: 'terms',
        resolve: (t) => (exists ? { href: `/w/terms/${t.slug}`, exists: true } : { href: null, exists: false }),
    }).html;

    for (const [what, source] of Object.entries(LINKS)) {
        const html = await linker.linkArticleBody(render(source, true));
        assert.strictEqual(linksIn(html), 1, `${what}: ordinary text links the term once\n${html}`);
        assert.ok(html.includes(`href="${TERM_URL}"`), `${what}: the link goes to the term`);
    }
    for (const [what, source] of Object.entries(PLAIN)) {
        const rendered = render(source, what !== '[[link]] to a missing page');
        assert.ok(rendered.includes(what === 'byline' ? 'OpenVibe team' : T), `${what}: the fixture renders its words`);
        const html = await linker.linkArticleBody(rendered);
        assert.strictEqual(linksIn(html), 0, `${what}: a no-link area does not link\n${html}`);
    }
    assert.strictEqual(reg.asks, 1, 'one registry answer served every body');

    // The mark is one attribute: the rest of the markup keeps its bytes, and a marked tag is not marked twice.
    const red = render(PLAIN['[[link]] to a missing page'], false);
    const marked = markNoLink(red);
    assert.strictEqual(marked.replace(' data-ov-noterms', ''), red, 'only the attribute is added');
    assert.strictEqual(markNoLink(marked), marked, 'marking twice changes nothing');
    assert.strictEqual(markNoLink('<p>The Europa Clipper.</p>'), '<p>The Europa Clipper.</p>', 'ordinary text is not marked');

    console.log('terms linker zones ok');
})().catch((e) => { console.error(e); process.exit(1); });
