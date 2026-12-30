'use strict';

/** The search box's suggestions (openvibe-shared ov-trending's data-ov-trending-items): this wiki's other pages, so the
 *  box cycles what a reader can find, not the article's own headings (12-16, UI note #1420). */
const searchItemsAttr = (items) => {
    const list = (Array.isArray(items) ? items : []).map((t) => String(t || '').trim()).filter(Boolean).slice(0, 6);
    if (!list.length) return '';
    return ` data-ov-trending-items='${JSON.stringify(list).replace(/&/g, '&amp;').replace(/'/g, '&#39;').replace(/</g, '&lt;')}'`;
};
/**
 * Page shell: every page is server-rendered through this, as openvibe-publishing/layout's document
 * (openvibe-shared/shell page()). The <head> SEO block has robots always explicit: the indexability
 * gate's decision for articles, an explicit string for the rest (noindex for editing surfaces). The
 * OpenVibe Frame (app icon, SSR footer, a <noscript> navigation) comes with the shell, plus the
 * Network's navbar.js/footer.js as progressive enhancement. Nothing on the page needs JavaScript
 * to be read, navigated, edited or submitted.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const layout = require('openvibe-publishing/layout');
const { escapeHtml: esc } = require('openvibe-publishing/ssr');
const seo = require('openvibe-shared/seo');
const serve = require('openvibe-shared/serve');

const SITE_NAME = 'OpenVibe.Wiki';
const NETWORK_URL = 'https://openvibe.network';
// The one home summary: the layout default, the AI summary (llms.txt/llms-full
// and the home ai-summary meta), the home route's description and the WebSite
// JSON-LD (identical literal in views, pinned by test) all serve this text.
const DEFAULT_DESCRIPTION = 'Read the OpenVibe wiki or start your own: every page keeps its full revision history, lists the sources behind it and has a discussion thread.';
// The one AI summary for the site: /llms.txt and /llms-full.txt publish it, and the home page carries it
// as the shell's ai-summary meta / WebPage JSON-LD (openvibe-publishing/layout forwards `summary`).
const AI_SUMMARY = DEFAULT_DESCRIPTION;
const NAV_LINKS = [
    { label: 'Wikis', href: '/' },
    { label: 'Recent changes', href: '/recent' },
    { label: 'Search', href: '/search' },
];
const FOOTER = {
    service: 'wiki', variant: 'full', mount: '#ov-footer', brandName: SITE_NAME, updates: '/updates',
    links: [{ heading: 'Wiki', items: [
        { name: 'Recent changes', url: '/recent' },
        { name: 'Search', url: '/search' },
        { name: 'Vibe a wiki', url: '/vibe' },
        { name: 'Developer API & llms.txt', url: '/llms.txt' },
        { name: 'Source code', url: 'https://github.com/OpenVibers/OpenVibe.Wiki' },
    ] }],
};
const PUBLIC_DIR = path.join(__dirname, '..', '..', 'public');
const BLOCKS_CSS = require.resolve('openvibe-publishing/blocks.css');

const hashes = new Map();
function asset(rel) {
    if (!hashes.has(rel)) {
        let v = 'dev';
        try { v = crypto.createHash('sha256').update(fs.readFileSync(rel === 'css/blocks.css' ? BLOCKS_CSS : path.join(PUBLIC_DIR, rel))).digest('hex').slice(0, 10); } catch { /* missing asset */ }
        hashes.set(rel, v);
    }
    return `/${rel}?v=${hashes.get(rel)}`;
}
/** The ?v= this process renders for a public/ file (the static route caches only that one as immutable). */
function assetVersion(rel) { asset(rel); return hashes.get(rel); }

// The deployed release (app.js sets it from openvibe-shared/release): openvibe-shared/boost swaps a page in place only
// between pages of the same release, and does a normal load across a deploy.
let RELEASE = 'dev';
function setRelease(id) { if (id) RELEASE = String(id); }

// openvibe-shared's fold (docs/fold.md): on a fresh visit, the blocks of the page's root (data-ov-fold) far below the first
// screen are drawn when the reader gets near them; the HTML stays whole. Last in <head>, after every stylesheet, so the
// first screen it opens before the first paint is measured as it will be drawn.
// Boost (openvibe-shared/boost.js) swaps a page in place only when it names the same external scripts as the page shown,
// so every other page names ov-fold-first.js too (deferred: on a page with no fold root it ends the fold once the page
// is read, and blocks nothing), and ov-fold.js, which ov-fold-first.js adds by itself when the page folds, leaves the
// document as soon as it is added (an added script runs whether it stays or not). Without either, every move to or from
// the home was a full load. A Boost swap back to a folded page opens all of it: the part watches only the blocks it was
// loaded with.
const FOLD_FIRST = serve.url('ov-fold-first.js');
const FOLD_HEAD = `<script src="${FOLD_FIRST}"></script>\n<script>(function(){var o=new MutationObserver(function(ms){`
    + "ms.forEach(function(m){m.addedNodes.forEach(function(n){if(n.nodeName==='SCRIPT'&&/\\/ov-fold\\.js(\\?|$)/.test(n.getAttribute('src')||'')){n.remove();o.disconnect()}})})});"
    + "o.observe(document.head,{childList:true});addEventListener('load',function(){o.disconnect()});"
    + "document.addEventListener('ov:boost:load',function(){if(window.OVFold)OVFold.openAll()})})()</script>\n";
const FOLD_ELSEWHERE = `<script src="${FOLD_FIRST}" defer></script>\n`;

function navConfig(o, config) {
    return {
        service: 'wiki',
        apiBase: NETWORK_URL,
        links: [
            // The product's own places: the main ones carry an icon (phones get them as the bottom tab bar), the rest fold
            // into the navbar's More (Shared 4.22). Search is the navbar's magnifier; What shipped is the footer's.
            { label: 'Wikis', href: '/', icon: 'fa-book', active: o.active === 'home' },
            { label: 'Vibe a wiki', href: '/vibe', icon: 'fa-wand-magic-sparkles', active: o.active === 'vibe' },
            { label: 'Recent changes', href: '/recent', icon: 'fa-clock-rotate-left', active: o.active === 'recent' },
        ],
        appBar: true,   // phones: the places as the bottom tab bar (Shared 4.20)
        search: { page: '/search', label: 'OpenVibe.Wiki' },   // the magnifier offers this site's own search first
        history: { type: 'page', title: o.title || SITE_NAME },
        silentLogin: `${config.baseUrl}/auth/login?silent=1&next={url}`,
        sessionUrl: '/auth/me',
        loginUrl: '/auth/login?next={path}',           // filled from the current page (boost moves between pages)
        logoutUrl: '/auth/logout?next={path}',   // Sign out in the shared navbar ends this site's session too
        notificationsRealtime: true,             // the bell hears new notifications over OpenVibe.Events (Shared 1.22.0)
    };
}

/**
 * o: title, description, summary (one line an AI can read, for the shell's ai-summary meta and
 * WebPage JSON-LD), path (canonical path), robots or decision (one is required: the gate's
 * decision for an article, an explicit string for every other page), head (extra head HTML, added
 * after the shared tags), jsonLd, ogType, body, active, actor, config, feeds, styles, query, fold (true: <main> is the
 * fold's root on this path, openvibe-shared docs/fold.md)
 */
const { TWIN_PATH_RE } = require('../agent-pages');

function renderPage(o) {
    const { config } = o;
    if (!o.robots && !o.decision) throw new TypeError('renderPage needs explicit robots (or the gate decision)');
    const path = o.path || '/';
    const canonical = `${config.baseUrl}${path}`;
    // A page with a twin names it; an editing surface, a private wiki and an error page have no twin.
    const hasTwin = TWIN_PATH_RE.test(path) && !(o.robots && /noindex/i.test(o.robots));
    const feedLinks = o.feeds === false ? '' : [
        seo.feedLinkTags({ rss: '/feed.xml', title: `${SITE_NAME}: recent changes (RSS)` }),
        seo.feedLinkTags({ atom: '/feed.atom', title: `${SITE_NAME}: recent changes (Atom)` }),
    ].join('\n');
    const feeds = o.feeds === false ? [] : [
        { type: 'json', title: `${SITE_NAME}: recent changes (JSON Feed)`, href: '/feed.json' },
    ];
    const actor = o.actor || { kind: 'anonymous' };
    const who = actor.kind === 'user'
        ? `<span class="wk-who">Signed in as ${esc((actor.user && (actor.user.display_name || actor.user.username)) || 'you')}</span> <a href="/auth/logout?next=${encodeURIComponent(o.path || '/')}">Sign out</a>`
        : `<a href="/auth/login?next=${encodeURIComponent(o.path || '/')}">Sign in with OpenVibe</a>`;
    const doc = layout.renderDocument({
        site: 'wiki',
        siteName: SITE_NAME,
        lang: 'en',
        // The front page's title says what the site is (search results show it); every other page is "<page> · OpenVibe.Wiki".
        title: o.title ? `${o.title} · ${SITE_NAME}` : o.path === '/' ? `Wikis with full history and cited sources · ${SITE_NAME}` : SITE_NAME,
        description: o.description || DEFAULT_DESCRIPTION,
        summary: o.summary,
        canonical,
        decision: o.decision,
        robots: o.robots,
        type: o.ogType || 'website',
        image: o.ogImage || undefined,
        imageAlt: o.imageAlt || undefined,
        jsonLd: [].concat(o.jsonLd || []),
        feeds,
        navbar: navConfig(o, config),
        footer: FOOTER,
        navLinks: NAV_LINKS,
        home: '/',
        iconSite: 'network',
        css: o.blocksCss ? null : asset('css/wiki.css'),
        styles: o.blocksCss ? [] : o.styles,
        release: RELEASE,
        mainClass: 'wk-main',
        // The site's name is in the navbar above; this row is the wiki's search, and says the name only where there is no
        // navbar (without JavaScript).
        header: `<header class="wk-bar"><noscript><a class="wk-brand" href="/">${SITE_NAME}</a></noscript><form class="wk-search" action="/search" method="get" role="search"${searchItemsAttr(o.searchItems)}><label for="wk-q" class="wk-sr">Search the wiki</label><input id="wk-q" name="q" type="search" placeholder="Search the wiki" value="${esc(o.query || '')}" data-ov-trending="off"><button type="submit">Search</button></form><noscript><span class="wk-account">${who}</span></noscript></header>`,
        body: o.body,
        // The page names its Markdown twin (openvibe-shared/agent-layer) and the site's llms.txt.
        head: [feedLinks,
            // The shared client counts the open by itself (<main data-ov-view-open>); wiki-views.js only hands it the owner's real numbers.
            o.viewOpen ? `<script src="${serve.url('ov-views.js')}" defer></script>` : '',
            o.viewOpen && o.viewReal ? `<script src="${asset('js/wiki-views.js')}" defer></script>` : '',
            o.blocksCss ? `<link rel="stylesheet" href="${asset('css/blocks.css')}">\n<link rel="stylesheet" href="${asset('css/wiki.css')}">` : '',
            ...(o.blocksCss ? (o.styles || []).map((name) => `<link rel="stylesheet" href="${esc(serve.url(name))}">`) : []),
            hasTwin ? seo.linkHeaderTags(canonical, `${config.baseUrl}/llms.txt`).head : '', o.head].filter(Boolean).join('\n'),
    });
    // A page that shows one public item says so on its <main> (openvibe-shared 4.532.0 ov-views.js opens it once, also
    // after a Boost move, and stops it when the page is left). openvibe-publishing's layout has no attribute for it.
    const main = [o.viewOpen && /^wiki:page:[A-Za-z0-9_-]{1,100}$/.test(o.viewOpen) ? ` data-ov-view-open="${o.viewOpen}"` : '',
        o.fold ? ` data-ov-fold-root="${esc(path)}"` : ''].join('');
    const out = main ? doc.replace(`<main id="main" class="wk-main">`, `<main id="main" class="wk-main"${main}>`) : doc;
    return out.replace('</head>', () => `${o.fold ? FOLD_HEAD : FOLD_ELSEWHERE}</head>`);
}

module.exports = { renderPage, asset, setRelease, SITE_NAME, DEFAULT_DESCRIPTION, AI_SUMMARY, NETWORK_URL, assetVersion };
