'use strict';
/**
 * Page bodies. Every interpolated value goes through openvibe-publishing/ssr's html`` (escaped
 * unless raw()). Forms are plain HTML posts; nothing here needs JavaScript.
 */
const ssr = require('openvibe-publishing/ssr');
const kit = require('openvibe-shared/kit');
const ovServe = require('openvibe-shared/serve');
const showcase = require('openvibe-shared/showcase');
const { figureHtml } = require('openvibe-publishing/media');
const { infoboxToText, mediaRefs } = require('../wiki/content');
const { pickBlock, foldBlock } = require('./short');
const { DEFAULT_DESCRIPTION } = require('./layout');
const reviewKind = require('../wiki/review-kind');
const { effectiveVisibility, countable } = require('../wiki/access');
const { viewKey } = require('../page-views');

const { html, raw } = ssr;
const t = (v) => raw(ssr.timeTag(v));
const e = encodeURIComponent;
const attrJson = (v) => String(JSON.stringify(v)).replace(/&/g, '&amp;').replace(/'/g, '&#39;').replace(/</g, '&lt;');
/**
 * Views on every list (the owner, 12-25): a card of a countable page carries its one ref, data-ov-view="wiki:page:<id>",
 * and the number when the server read it (data-ov-views); openvibe-shared ov-views.js counts its impression and fills
 * the place in its meta line with the eye and the number. Any other page gets neither.
 */
const viewAttrs = (space, page, known) => {
    if (!countable(space, page)) return '';
    const n = known && known.get(String(page.id));
    return raw(` data-ov-view="${viewKey(page)}"${Number.isFinite(n) ? ` data-ov-views="${String(Math.max(0, Math.floor(n)))}"` : ''}`);
};
const viewPlace = (space, page) => (countable(space, page) ? raw(' <span class="wk-vc" data-ov-view-count></span>') : '');
/** A chip's id: the name, safe to put in an id. */
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
// One set of audience words for the wiki, its default for new pages and each page (plan 235, 12-22): the wiki said Public
// where a page said Everyone, and a page's private said Only me although everyone with a role in the wiki reads it
// (wiki/access.js canReadVisibility). Everyone is the Share sheet's word for the same audience. VIP also lets in everyone
// with a role in the wiki (canReadVisibility), so its words say so.
const VIS_LABEL = { public: 'Everyone (anyone, signed in or not)', members: 'Members (any signed-in OpenVibe account)', vip: 'VIP (the wiki owner\'s OpenVibe.VIP members and people with a role in this wiki)', private: 'Private (people with a role in this wiki)' };

/**
 * Who can read a page, among what its wiki allows (UI note #647, Codex at 390 px, 12-12: a new page in a Private wiki
 * offered and preselected Public, with nothing saying a page is never wider than its wiki). A page is read as the
 * stricter of the two (wiki/access.js effectiveVisibility), so the choices start at the wiki's own, which is the default.
 */
const VIS_RANK = { public: 0, members: 1, vip: 2, private: 3 };
const visWord = (v) => (VIS_LABEL[v] || String(v)).split(' (')[0];
/**
 * The options of an audience select: what the wiki allows, the wiki's own first. `keep` (a page's stored choice) stays
 * offered and chosen even when the wiki is narrower now, named as held to the wiki, so saving the form never rewrites it.
 * UI note #648 (12-12): a private wiki offered Public for its new pages; a page is never wider than its wiki.
 */
function audienceOptions(space, chosen, { keep = false } = {}) {
    const floor = VIS_RANK[space.visibility] == null ? 0 : VIS_RANK[space.visibility];
    const allowed = ['public', 'members', 'vip', 'private'].filter((v) => VIS_RANK[v] >= floor || (keep && v === chosen));
    const pick = allowed.includes(chosen) ? chosen : allowed.find((v) => VIS_RANK[v] >= floor);
    const name = (v) => (VIS_RANK[v] < floor ? `${VIS_LABEL[v]}, held to the wiki: ${visWord(space.visibility)}`
        : v === space.visibility && floor > 0 ? `Same as the wiki: ${VIS_LABEL[v]}` : VIS_LABEL[v]);
    return allowed.map((v) => html`<option value="${v}"${pick === v ? raw(' selected') : ''}>${name(v)}</option>`);
}
function narrowerNote(space) {
    return VIS_RANK[space.visibility] > 0 ? html`<p class="wk-muted">This wiki is ${visWord(space.visibility).toLowerCase()}: a page can be narrower than its wiki, never wider.</p>` : '';
}
/**
 * What a wiki's new pages get: its saved default, held to the wiki (a page is never read wider than its wiki, and
 * service.js insertPage stores the default as it is, so a stale wider default reads as the wiki's own).
 */
function newPageAudience(space) {
    const saved = VIS_RANK[space.default_visibility] == null ? 'public' : space.default_visibility;
    const now = effectiveVisibility(space, { visibility: saved });
    return { saved, now, held: now !== saved };
}

const STATE_WORD = { draft: 'a draft', scheduled: 'scheduled, not published yet', unpublished: 'withdrawn (unpublished)' };
/**
 * Who can read a page now, as wiki/access.js canReadPage and pages.js locate decide it (plan 235 review, 12-22): a
 * page that is not published is read by the wiki's editors and owners only, whatever its setting; a published one by
 * the stricter of page and wiki. The Share sheet adds readers on top (`shared` from sharing.readersOf): its owner,
 * the people named on it, a transfer's recipient, and its address when it is shared by link or Everyone, which reaches
 * past the setting only as locate allows (a withdrawn page keeps its row, so an Everyone page withdrawn in a public wiki
 * still opens by its address). `shared` 'unknown': the sheet could not be read, and the page says so. The sheet's
 * details are its owner's: to anyone else (`shared.owner` false) the line names none of them and says only that the
 * owner can share it further (`hidden`). `shared.page`: the page's state and setting read with the sheet, in one moment.
 */
function readersNow(space, page, shared) {
    const published = page.state === 'published';
    const policy = effectiveVisibility(space, page);
    const base = published ? VIS_LABEL[policy] : 'Editors and owners of this wiki';
    const also = [];
    if (published && policy === 'public') return { base, also, unknown: false, hidden: false };
    if (shared === 'unknown') return { base, also, unknown: true, hidden: false };
    if (shared && shared.owner === false) return { base, also, unknown: false, hidden: true };
    if (shared) {
        also.push('its owner in the Share sheet');
        if (shared.members) also.push(`${shared.members} ${shared.members === 1 ? 'person' : 'people'} named in it`);
        if (shared.transfer && shared.audience === 'people') also.push('the person it is offered to');
        if (shared.audience === 'public' || shared.audience === 'link') {
            if (space.visibility === 'public') also.push(published ? 'anyone signed in, by its share link' : 'anyone with its address');
            else if (!published || shared.audience === 'link') also.push('anyone with its address who can read this wiki');
        }
    }
    return { base: !published && !also.length ? `${base} only` : base, also, unknown: false, hidden: false };
}

/**
 * A new page's audience is for its publication (plan 235 review, 12-22: a future control read as the current one): a
 * new page is a draft, read by the wiki's editors and owners until it is published, whatever is chosen here.
 */
function pageVisibilityField(space, chosen) {
    return html`<label>Who can read it once published <select name="visibility">${audienceOptions(space, chosen)}</select></label>
<p class="wk-muted">A new page is a draft: until it is published, only editors and owners of this wiki read it.</p>
${narrowerNote(space)}`;
}

function wpath(space, page) { return `/w/${e(space.slug)}/${e(page.slug)}`; }

/** rel for outbound links (citations, infobox URLs): community wikis add ugc (see service.linkRel). */
function outRel(space) { return space && space.kind === 'official' ? 'noopener nofollow' : 'nofollow ugc noopener'; }

function notice(kind, text) { return html`<p class="wk-notice wk-${kind}" role="status">${text}</p>`; }

function crumbs(items) { return raw(ssr.breadcrumbsHtml(items)); }

/**
 * The page that is not here, or went wrong: openvibe-shared's kit.gone (12-13, the owner, of a not-found page on a phone:
 * "the button styles are lame, need icons, and the overall layout and design for these kinda pages needs overhaul"):
 * its icon by what happened, Back to the wiki / Search / Recent changes with their icons, a search of the wiki, a report link
 * on a 404. The page links kit.css (pages.js errorPage).
 */
function errorBody({ status, title, message }) {
    const code = Number(status) || null;
    const icon = code === 410 ? 'trash' : code === 401 || code === 403 ? 'lock' : code && code >= 500 ? 'alert' : 'link-off';
    return raw(kit.gone({
        status: code, title, text: message, icon,
        actions: [{ href: '/', label: 'Back to the wiki', icon: 'home' }, { href: '/search', label: 'Search the wiki', icon: 'search' }, { href: '/recent', label: 'Recent changes', icon: 'clock' }],
        search: { action: '/search', name: 'q', placeholder: 'Search the wiki', label: 'Search the wiki' },
        report: code === 404 ? { href: 'https://openvibe.help/tickets/new?site=openvibe.wiki', label: 'Report a broken link' } : null,
    }));
}

/** A VIP wiki or page the viewer is not (yet) admitted to: the join prompt (WS-K task 8). */
function vipGateBody({ title, spaceName, joinUrl, signedIn, signInUrl }) {
    return html`<section class="wk-error"><h1>For VIP members</h1><p>${title ? html`<strong>${title}</strong> is` : 'This is'} for the VIP members of ${spaceName ? html`<strong>${spaceName}</strong>'s owner` : 'its owner'}.</p>
<p>${signedIn ? '' : html`<a class="wk-btn" href="${signInUrl}">Sign in</a> `}${joinUrl ? html`<a class="wk-btn" href="${joinUrl}" rel="noopener">See their VIP plans</a>` : ''}</p><p><a href="/">Back to the wiki</a></p></section>`;
}

// A product page's ring icon on the shelf: its slug names the product (openvibe-live → live); the rest are the network's
// libraries and runtimes. Anything else gets the wiki's own.
const SHELF_ICON = { openrestream: 'stream', 'openvibe-mediahub': 'video', 'openvibe-link': 'plug', 'openvibe-sources': 'feeds', 'openvibe-play': 'games',
    'openvibe-publishing': 'docs', 'openvibe-contracts': 'code', 'openvibe-sdk': 'code', 'openvibe-shared': 'code', 'openvibe-extensions': 'plug', 'openvibe-examples': 'code' };
const RING = new Set(['ov', 'network', 'live', 'tools', 'media', 'games', 'community', 'chat', 'codes', 'bot', 'blog', 'wiki', 'news', 'reviews', 'tips', 'vip', 'trade', 'host', 'deals', 'coupons',
    'video', 'search', 'food', 'work', 'rent', 'help', 'quest', 'inventory', 'services', 'space', 'watch', 'actor', 'events', 'ai', 'run', 'billing', 'pics', 'zone', 'download']);
function shelfIcon(slug) {
    if (SHELF_ICON[slug]) return `ov:${SHELF_ICON[slug]}`;
    const m = /^openvibe-([a-z]+)$/.exec(slug || '');
    return `ov:${m && RING.has(m[1]) ? m[1] : 'wiki'}`;
}

const ovIcons = require('openvibe-shared/ov-icons');

/** A ring icon in a showcase card's tile (openvibe-shared/showcase's own markup, for the cards this file draws itself). */
function ringTile(slug) {
    const name = shelfIcon(slug).slice(3);
    return raw(`<span class="sc-ic sc-ic-ov"><span class="ov-icon sc-ovi" data-icon="${ssr.escapeHtml(name)}" style="--ovi-size:40px" aria-hidden="true">${ovIcons.svg(name)}</span></span>`);
}
// A product name or host may break after its dots ("OpenVibe.<wbr>Coupons"), never inside a word, on narrow tiles.
const dotBreaks = (text) => raw(ssr.escapeHtml(text).replace(/\./g, '.<wbr>'));
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

// The questions the home answers, shown on the page and given to search engines as FAQPage (only what is on the page).
const FAQ = [
    { q: 'Who can start a wiki?', a: 'Anyone signed in with an OpenVibe account. A wiki can be public, for members (any signed-in account), for its owner\'s OpenVibe.VIP members, or private to the people given a role in it. Its owner picks the editors.' },
    { q: 'Who writes the OpenVibe wiki?', a: 'OpenVibe staff. Each page summarises one product or library from its README and STATUS files at a pinned commit, and cites those files. Pages written with AI assistance say so at the top and stay out of search engines until a person reviews them.' },
    { q: 'Can I see what changed on a page?', a: 'Yes. Every page keeps each published revision. Its history compares any two revisions word by word or line by line, and its sources view lists what each revision cited.' },
    { q: 'Where do I talk about a page?', a: 'Each page has a discussion thread on OpenVibe.Community, shown under the page. Sign in with your OpenVibe account to post.' },
    { q: 'How do I follow changes?', a: 'The whole site and each public wiki have Atom and JSON feeds, and signed-in readers can watch a page. Every public page is also served as JSON: add .json to its address.' },
];

function home({ spaces, recent, shelves = new Map(), stats = null, linked = [], groups = null, generated = [], actor, rules = [], viewCounts = null }) {
    const official = spaces.filter((s) => s.kind === 'official');
    const user = spaces.filter((s) => s.kind === 'user');
    const signedIn = !!(actor && actor.subject);
    const start = signedIn ? { label: 'Start a wiki', href: '/new-space', primary: true } : { label: 'Sign in to start a wiki', href: '/auth/login?next=%2Fnew-space', primary: true };
    const card = (s) => {
        const shelf = shelves.get(s.id);
        return html`<li><a class="wk-space" href="/s/${e(s.slug)}"><b>${s.name}</b>${s.visibility !== 'public' ? html` <span class="wk-tag">${s.visibility}</span>` : ''}${s.description ? html`<span class="wk-space-text">${s.description}</span>` : ''}${shelf && shelf.total ? html`<span class="wk-space-meta">${String(shelf.total)} page${shelf.total === 1 ? '' : 's'}${shelf.updated ? html` · updated ${t(shelf.updated)}` : ''}</span>` : ''}</a></li>`;
    };
    const pageCard = (s, { page, summary, domain }) => html`<a class="sc-card wk-h-card" href="${wpath(s, page)}"${viewAttrs(s, page, viewCounts)}>${ringTile(page.slug)}<span><b>${dotBreaks(page.title)}</b>${summary ? html`<small>${summary}</small>` : ''}${domain ? html`<span class="wk-h-host"><span class="wk-h-dom">${dotBreaks(domain)}</span>${viewPlace(s, page)}</span>` : html`<span class="wk-h-host wk-h-vc">${viewPlace(s, page)}</span>`}</span></a>`;
    // Each official wiki with pages: its pages one level down as cards, shelved by the Frame's site groups when the
    // Network has told us them (a page's domain → the launcher's group), else one grid.
    const shelved = official.filter((s) => shelves.get(s.id) && shelves.get(s.id).pages.length);
    const unshelved = official.filter((s) => !shelved.includes(s));
    const inside = shelved.map((s, i) => {
        const shelf = shelves.get(s.id);
        const day = shelf.updated ? new Date(Number(shelf.updated)).toISOString().slice(0, 10) : null;
        let blocks;
        if (groups) {
            const byGroup = new Map(groups.groups.map((g) => [g.id, []]));
            const rest = [];
            for (const item of shelf.pages) {
                let host = null;
                try { host = item.domain ? new URL(`https://${item.domain.replace(/^https?:\/\//, '')}`).hostname : null; } catch { /* not a host */ }
                const g = host && groups.hosts.get(host);
                (g && byGroup.has(g) ? byGroup.get(g) : rest).push(item);
            }
            blocks = groups.groups.filter((g) => byGroup.get(g.id).length).map((g) => ({ name: g.name, items: byGroup.get(g.id) }));
            if (rest.length) blocks.push({ name: 'Platform and libraries', items: rest });
        } else {
            blocks = [{ name: 'Pages', items: shelf.pages }];
        }
        // The groups are blocks of the same kind: on a phone a row of chips picks one of them and the chip names it.
        const groupHtml = (b) => html`<div class="wk-h-group"><h3>${b.name} <span>${plural(b.items.length, 'page')}</span></h3><div class="sc-grid">${b.items.map((item) => pageCard(s, item))}</div></div>`;
        const body = blocks.length > 1
            ? raw(pickBlock({
                key: `shelf-${s.slug}`,
                label: `Pages of ${s.name}`,
                head: `Pages of ${s.name}`,
                panes: blocks.map((b) => ({ id: slug(b.name), label: b.name, html: String(groupHtml(b)) })),
            }))
            : html`${blocks.map(groupHtml)}`;
        const lede = `${s.description ? `${s.description.replace(/\.?\s*$/, '.')} ` : ''}${plural(shelf.total, 'page')}${day ? `, updated ${day}` : ''}.`;
        return html`<section class="sc-sec wk-h-shelf" id="inside-${s.slug}" data-ov-fold="shelf-${String(i + 1)}" aria-labelledby="wk-in-${s.slug}"><h2 id="wk-in-${s.slug}">The ${s.name} wiki</h2><p class="sc-lede">${lede}</p>
${shelf.root ? html`<p class="wk-h-root"><a href="${wpath(s, shelf.root.page)}"${viewAttrs(s, shelf.root.page, viewCounts)}><b>Start with ${shelf.root.page.title}</b>${shelf.root.summary ? html`<span>${shelf.root.summary}</span>` : ''}${countable(s, shelf.root.page) ? html`<span class="wk-h-vc">${viewPlace(s, shelf.root.page)}</span>` : ''}</a></p>` : ''}
${body}<p class="wk-more"><a href="/s/${e(s.slug)}">Every page of ${s.name}, as a tree</a></p></section>`;
    });
    // The numbers beside the hero: public wikis and pages only, and only the ones there are.
    const tiles = stats ? [
        stats.wikis > 1 ? ['Public wikis', stats.wikis] : null,
        ['Published pages', stats.pages],
        ['Revisions kept', stats.revisions],
        stats.citations ? ['Citations', stats.citations] : null,
        stats.wikis > 1 && stats.sources ? ['Sources cited', stats.sources] : null,
        stats.links ? ['Links between pages', stats.links] : null,
    ].filter(Boolean) : [];
    const firstOfficial = shelved[0];
    // The side panel is an <aside> (UI note #27, Codex 12-09: the shared search helper offered its heading "Vibe a wiki"
    // as a search to try, so the search box and the generate panel said the same words; it skips asides).
    const aside = html`<aside class="wk-h-panel wk-vibe-panel" aria-labelledby="wk-vibe-h"><h2 class="wk-h-panel-h" id="wk-vibe-h">Vibe a wiki</h2>${vibeForm({ actor, compact: true })}
${stats && stats.pages ? html`<dl class="wk-h-stats">${tiles.slice(0, 4).map(([k, v]) => html`<div><dt>${k}</dt><dd>${v.toLocaleString('en-US')}</dd></div>`)}</dl>` : ''}
<form class="wk-h-search" action="/search" method="get" role="search"><label for="wk-hq">Search every public page</label><span><input id="wk-hq" name="q" type="search" placeholder="Search pages"><button type="submit">Search</button></span></form></aside>`;
    const steps = showcase.steps({
        title: 'How a page comes together',
        items: [
            { title: 'Start a wiki', text: 'Name it, choose who can read it and add the editors you trust.', href: start.href },
            { title: 'Write pages', text: 'Markdown with [[links]] between pages, an infobox of facts, and pages nested under pages.' },
            { title: 'Cite your sources', text: 'Attach the source behind a claim: its link, the quote and when it was read. The citation stays with that revision.' },
            { title: 'Publish and keep going', text: 'Publish now or schedule it. Every revision stays in the history, ready to compare or restore.' },
        ],
    });
    // The lists of the same kind are one pick block each: on a phone a row of chips picks one of them and the chip
    // names it, so the list's own heading gives way to it. Every list stays in the page.
    const pick = (key, label, head, panes) => {
        const list = panes.filter(Boolean);
        if (!list.length) return '';
        if (list.length === 1) return raw(list[0].html);
        return raw(pickBlock({ key, label, head, panes: list }));
    };
    const linkedPane = linked.length ? { id: 'linked', label: 'Most linked pages', html: String(html`<section class="sc-sec" aria-labelledby="wk-linked-h"><h2 id="wk-linked-h">Most linked pages</h2><p class="sc-lede">The pages other pages point to most often: a good place to start reading.</p>
<ol class="wk-h-rank">${linked.map((x) => html`<li${viewAttrs(x.space, x.page, viewCounts)}><a href="${wpath(x.space, x.page)}">${x.page.title}</a><span class="wk-h-count">Linked from ${plural(x.links, 'page')}${viewPlace(x.space, x.page)}</span>${x.rev && x.rev.fields && x.rev.fields.summary ? html`<p>${x.rev.fields.summary}</p>` : ''}</li>`)}</ol></section>`) } : null;
    const recentPane = recent.length ? { id: 'recent', label: 'Recently revised', html: String(html`<section class="sc-sec" aria-labelledby="wk-recent-h"><h2 id="wk-recent-h">Recently revised</h2><ul class="wk-recent">${recent.map((r) => html`<li${viewAttrs(r.space, r.page, viewCounts)}><span><a href="${wpath(r.space, r.page)}">${r.page.title}</a> <span class="wk-muted">in ${r.space.name} · revision ${String(r.page.published_revision)}${viewPlace(r.space, r.page)}</span></span> <span class="wk-muted">${t(r.page.revision_published_at)}</span></li>`)}</ul>
<p class="wk-more"><a href="/recent">All recent changes</a> · <a href="/feed.atom">Atom</a> · <a href="/feed.json">JSON Feed</a></p></section>`) } : null;
    const officialPane = unshelved.length ? { id: 'official', label: 'Official wikis', html: String(html`<section class="sc-sec" aria-labelledby="wk-official"><h2 id="wk-official">Official wikis</h2><ul class="wk-spaces">${unshelved.map(card)}</ul></section>`) } : null;
    const communityPane = user.length ? { id: 'community', label: 'Community wikis', html: String(html`<section class="sc-sec" aria-labelledby="wk-community"><h2 id="wk-community">Community wikis</h2><ul class="wk-spaces">${user.map(card)}</ul></section>`) } : null;
    return html`${raw(showcase.hero({
        eyebrow: 'OpenVibe.Wiki',
        title: 'Make a wiki about any topic,', accent: 'by hand or with AI that researches and cites its sources.',
        lede: 'Name a show, a game, a city, a band or an idea: OpenVibe researches it across the web and writes you a wiki with pages, pictures and sources. Or write one by hand. Every page keeps its full history and cites what it rests on.',
        actions: [{ label: 'Vibe a wiki', href: '/vibe', primary: true }, { ...start, primary: false }],
        aside: { html: String(aside) },
    }))}
${generated && generated.length ? raw(foldBlock({
    id: 'vibed',
    head: '<h2 id="wk-gen-h">Wikis people vibed</h2>',
    html: String(html`<section class="sc-sec" aria-labelledby="wk-gen-h"><p class="sc-lede">Each one researched and written by AI from the sources it lists, with its pictures credited. Open one, or make your own.</p>
${raw(vibeCards(generated))}<p class="wk-more"><a href="/vibe">Vibe a wiki</a></p></section>`),
})) : ''}
<div id="spaces"></div>
${inside}
${(linkedPane || recentPane) ? html`<div data-ov-fold="read">${pick('read', 'Pages to start with', 'Pages to start with', [linkedPane, recentPane])}</div>` : ''}
${(officialPane || communityPane) ? raw(foldBlock({
    id: 'wikis', drawn: true,
    head: '<h2 id="wk-wikis-h">Wikis to explore</h2>',
    html: String(html`${officialPane ? raw(officialPane.html) : ''}${communityPane ? raw(communityPane.html) : ''}`),
})) : ''}
<div class="sc-sec"><details class="wk-h-fold"><summary>Start a wiki of your own<span>what it gets, how a page comes together</span></summary>${raw(showcase.features({
        title: 'What a wiki gets',
        items: [
            { icon: 'ov:wiki', title: 'Page trees', text: 'Pages nest under pages, so a wiki reads like a book.' },
            { icon: 'ov:history', title: 'Revision history', text: 'Every published revision is kept; compare or restore any of them.' },
            { icon: 'ov:check', title: 'Citations', text: 'Claims carry their sources, listed with every page.' },
            { icon: 'ov:community', title: 'Discussion', text: 'Each page has a thread on OpenVibe.Community.' },
            { icon: 'ov:account', title: 'Roles and visibility', text: 'Public, members-only, VIP or private wikis, with editors you choose.' },
            { icon: 'ov:search', title: 'Search and feeds', text: 'Full-text search across the wikis you can see, and Atom and JSON feeds.' },
        ],
    }))}
${raw(steps)}</details></div>
${raw(foldBlock({
    id: 'faq', drawn: true,
    head: '<h2 id="wk-faq-h">Questions</h2>',
    html: String(html`<section class="sc-sec wk-h-faq" aria-labelledby="wk-faq-h">${FAQ.map((f) => html`<details><summary>${f.q}</summary><p>${f.a}</p></details>`)}</section>`),
}))}
${raw(foldBlock({
    id: 'network', drawn: true,
    head: '<h2 id="wk-part-h">Part of OpenVibe</h2>',
    html: String(showcase.network({ service: 'wiki' })),
}))}`;
}

// ── "Vibe a wiki" (server/wiki/vibe.js) ─────────────────────
const VIBE_SIZES = [['quick', 'Quick', 'about 6 pages'], ['standard', 'Standard', 'about 12 pages'], ['big', 'Big', 'about 24 pages']];
const VIBE_IDEAS = ['Kim Possible', 'The Legend of Zelda', 'Studio Ghibli', 'Ancient Rome', 'Octopuses', 'Tokyo', 'Jazz', 'Minecraft'];
const VIBE_STATUS = { queued: 'Waiting to start', researching: 'Researching', planning: 'Planning the pages', writing: 'Writing pages', done: 'Done', failed: 'Stopped', cancelled: 'Cancelled' };

/** Where sign-in returns a signed-out person: back to /vibe with the topic they chose still filled in (a local path only). */
function vibeNext(topic = '') {
    const t = String(topic || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 120);
    return t ? `/vibe?${new URLSearchParams({ topic: t })}` : '/vibe';
}

/** The form: a topic, a size and who can read it. The home's small one is a search-style box (wiki.css .wk-h-search). */
function vibeForm({ actor, topic = '', compact = false, size = 'standard', visibility = 'public' } = {}) {
    const signedIn = !!(actor && actor.subject);
    const off = signedIn ? '' : ' disabled';
    const id = compact ? 'wk-vibe-topic-c' : 'wk-vibe-topic';
    const input = html`<input id="${id}" name="topic" type="text" required minlength="2" maxlength="120" placeholder="Kim Possible, ancient Rome, octopuses…" value="${topic}" autocomplete="off" enterkeyhint="go"${raw(off)}>`;
    const button = html`<button type="submit">${signedIn ? 'Vibe it' : 'Sign in to vibe'}</button>`;
    const ideas = html`<p class="wk-vibe-ideas">${compact ? 'Try ' : 'Ideas: '}${VIBE_IDEAS.slice(0, compact ? 4 : 8).map((t, i) => html`${i ? ', ' : ''}<a href="/vibe?topic=${e(t)}">${t}</a>`)}</p>`;
    const attrs = signedIn ? { action: '/vibe', method: 'post' } : { action: '/auth/login', method: 'get' };
    const next = signedIn ? '' : html`<input type="hidden" name="next" value="${vibeNext(topic)}">`;
    if (compact) return html`<form class="wk-h-search wk-vibe-form" action="${attrs.action}" method="${attrs.method}">${next}<label for="${id}">Name any topic: OpenVibe researches it and writes the wiki</label><span>${input}${button}</span>${ideas}</form>`;
    const radio = (name, v, checked, label, hint) => html`<label><input type="radio" name="${name}" value="${v}"${checked ? ' checked' : ''}${raw(off)}><span><b>${label}</b><small>${hint}</small></span></label>`;
    return html`<form class="wk-vibe-form" action="${attrs.action}" method="${attrs.method}">${next}
<label for="${id}" class="wk-vibe-label">Any topic</label><span class="wk-vibe-row">${input}${button}</span>
<fieldset class="wk-vibe-sizes"><legend>How big</legend>${VIBE_SIZES.map(([v, label, hint]) => radio('size', v, v === size, label, hint))}</fieldset>
<fieldset class="wk-vibe-sizes"><legend>Who can read it</legend>${radio('visibility', 'public', visibility !== 'private', 'Everyone', 'a public wiki')}${radio('visibility', 'private', visibility === 'private', 'Just me', 'add people later')}</fieldset>
${ideas}</form>`;
}

function vibeCards(list) {
    return html`<div class="sc-grid">${list.map((v) => html`<a class="sc-card wk-h-card" href="${v.main_page || v.space.url}">${ringTile('wiki')}<span><b>${v.space.name}</b><small>${plural(v.done, 'page')}${v.research && v.research.sources ? ` · ${plural(v.research.sources, 'source')} read` : ''}</small></span></a>`)}</div>`;
}

function vibePage({ actor, topic = '', mine = [], recent = [], error = null, perPersonDay = 3 }) {
    return html`${crumbs([{ name: 'Wiki', url: '/' }, { name: 'Vibe a wiki' }])}
<section class="wk-vibe"><h1>Vibe a wiki</h1>
<p class="wk-vibe-lede">Name anything. OpenVibe reads about it across Wikipedia, its fan wiki, Wikidata, the web and open picture libraries, plans the pages a reader would want, and writes each one with its pictures and the sources it rests on. It takes a few minutes; you can watch it happen.</p>
${error ? notice('error', error) : ''}
${actor && actor.subject ? '' : html`<p class="wk-notice wk-info" id="wk-vibe-signin">Vibing a wiki needs an OpenVibe account: it runs AI in your name, up to ${String(perPersonDay)} a day. <a href="/auth/login?next=${e(vibeNext(topic))}">Sign in</a> and ${topic ? 'your topic stays' : 'you come back here'}. Reading the wikis people vibed needs no account.</p>`}
${vibeForm({ actor, topic })}
<ol class="wk-vibe-how"><li><b>Research</b><span>Pages and pictures about your topic, each kept with its link, licence and when it was read.</span></li><li><b>Plan</b><span>A main page, then the people, places, works and ideas the sources cover.</span></li><li><b>Write</b><span>Every page cites its sources and credits its pictures. Then the wiki is yours to edit.</span></li></ol>
<p class="wk-muted">The text is written by AI and says so on every page; search engines are asked to wait until a person has checked each page. You can vibe ${String(perPersonDay)} wikis a day.</p>
</section>
${mine.length ? html`<section class="sc-sec" aria-labelledby="wk-mine-h"><h2 id="wk-mine-h">Your wikis</h2><ul class="wk-vibe-mine">${mine.map((v) => html`<li><a href="/vibe/${v.id}">${v.space.name}</a> <span class="wk-tag">${VIBE_STATUS[v.status] || v.status}</span> <span class="wk-muted">${v.done} of ${v.total || '…'} pages</span></li>`)}</ul></section>` : ''}
${recent.length ? html`<section class="sc-sec" aria-labelledby="wk-vrecent-h"><h2 id="wk-vrecent-h">Wikis people vibed</h2>${raw(vibeCards(recent))}</section>` : ''}`;
}

/** The progress page: the steps, what was read, every planned page as it is written. Live with JavaScript, refreshing without. */
function vibeProgress({ vibe: v }) {
    const steps = [['researching', 'Research'], ['planning', 'Plan'], ['writing', 'Write'], ['done', 'Done']];
    const at = Math.max(0, steps.findIndex(([k]) => k === v.status));
    const active = !['done', 'failed', 'cancelled'].includes(v.status);
    const state = (i) => (v.status === 'done' || i < at ? 'done' : i === at && active ? 'now' : 'next');
    const pageRow = (p) => {
        // The progress service has read the stored page row on this request; only a finished entry with its
        // explicit public identity can use the same count markup as the other wiki lists.
        const page = p.status === 'done' && p.public === true && p.page_id ? { id: p.page_id, visibility: 'public', state: 'published' } : null;
        return html`<li class="wk-vp-${p.status}" data-title="${p.title}"${viewAttrs(v.space, page)}>${p.url ? html`<a href="${p.url}">${p.title}</a>` : html`<span>${p.title}</span>`}<small>${p.status === 'done' ? `${p.sources} sources${p.images ? ` · ${p.images} picture${p.images === 1 ? '' : 's'}` : ''}` : p.status === 'writing' ? 'writing…' : p.status === 'failed' ? 'not enough found' : active ? 'waiting' : 'not written'}${viewPlace(v.space, page)}</small></li>`;
    };
    const signature = v.status + ':' + v.done + ':' + v.pages.map((p) => p.status + ':' + (p.public === true ? p.page_id || '' : '')).join(',');
    return html`${crumbs([{ name: 'Wiki', url: '/' }, { name: 'Vibe a wiki', url: '/vibe' }, { name: v.topic }])}
<section class="wk-vibe wk-vp" id="wk-vp" data-vibe="${v.id}" data-active="${active ? '1' : '0'}" data-signature="${signature}">
<h1>${v.status === 'done' ? html`Your wiki about <span>${v.topic}</span> is ready` : html`Vibing a wiki about <span>${v.topic}</span>`}</h1>
<ol class="wk-vp-steps">${steps.map(([, label], i) => html`<li class="wk-vp-step-${state(i)}">${label}</li>`)}</ol>
<p class="wk-vp-status" role="status" aria-live="polite">${VIBE_STATUS[v.status] || v.status}${v.total ? ` · ${v.done} of ${v.total} pages` : ''}${v.waiting_until ? ' · waiting for the AI service, it will carry on by itself' : ''}</p>
${v.error && v.status === 'failed' ? notice('error', v.error) : ''}
${v.research ? html`<p class="wk-vp-read">Read ${plural(v.research.sources, 'source')} and found ${plural(v.research.images, 'picture')}${v.research.from && v.research.from.length ? html` from ${v.research.from.join(', ')}` : ''}${v.research.topic_wiki ? html`, including <a href="${v.research.topic_wiki.url}" rel="nofollow noopener">${v.research.topic_wiki.name}</a>` : ''}.</p>` : ''}
${v.status === 'done' && v.main_page ? html`<p><a class="wk-button wk-vp-open" href="${v.main_page}">Open the wiki</a> <a href="${v.space.url}">See every page</a></p>` : ''}
${v.pages.length ? html`<ol class="wk-vp-pages">${v.pages.map(pageRow)}</ol>` : html`<div class="wk-vp-wait"><span class="wk-vp-dot"></span><span class="wk-vp-dot"></span><span class="wk-vp-dot"></span></div>`}
<noscript>${active ? raw('<meta http-equiv="refresh" content="8">') : ''}<p class="wk-muted">This page refreshes itself every few seconds while the wiki is written.</p></noscript>
</section>
<script>
(function () {
  var root = document.getElementById('wk-vp');
  if (!root || root.getAttribute('data-active') !== '1') return;
  var id = root.getAttribute('data-vibe'), last = root.getAttribute('data-signature');
  function poll() {
    if (!document.body.contains(root)) return;
    window.fetch('/vibe/' + id + '.json', { credentials: 'same-origin', cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (v) {
      if (!v) return setTimeout(poll, 5000);
      var sig = v.status + ':' + v.done + ':' + v.pages.map(function (p) { return p.status + ':' + (p.public === true ? p.page_id || '' : ''); }).join(',');
      if (sig !== last) { location.replace(location.pathname); return; }
      last = sig;
      if (['done', 'failed', 'cancelled'].indexOf(v.status) === -1) setTimeout(poll, 2500);
      else location.replace(location.pathname);
    }).catch(function () { setTimeout(poll, 5000); });
  }
  setTimeout(poll, 2500);
})();
</script>`;
}

/** The home's structured data: the site (with its search), the official pages it lists, and the questions it answers. */
function homeJsonLd({ shelves = new Map(), spaces = [], baseUrl }) {
    const SITE = String(baseUrl).replace(/\/+$/, '');
    const out = [{ '@context': 'https://schema.org', '@type': 'WebSite', name: 'OpenVibe.Wiki', url: `${SITE}/`, description: DEFAULT_DESCRIPTION,
        potentialAction: { '@type': 'SearchAction', target: { '@type': 'EntryPoint', urlTemplate: `${SITE}/search?q={search_term_string}` }, 'query-input': 'required name=search_term_string' } }];
    const items = [];
    for (const s of spaces) {
        const shelf = shelves.get(s.id);
        if (!shelf) continue;
        for (const { page } of shelf.pages) items.push({ name: page.title, url: `${SITE}${wpath(s, page)}` });
    }
    if (items.length) out.push({ '@context': 'https://schema.org', '@type': 'ItemList', name: 'Pages of the OpenVibe wiki', numberOfItems: items.length, itemListElement: items.map((x, i) => ({ '@type': 'ListItem', position: i + 1, name: x.name, url: x.url })) });
    out.push({ '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: FAQ.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })) });
    return out;
}

function treeHtml(nodes, space, known = null) {
    if (!nodes.length) return '';
    // The ref and the number sit on the row's own line, never on the <li> that also holds its subpages.
    return html`<ul class="wk-tree">${nodes.map((n) => html`<li><span class="wk-tree-row"${viewAttrs(space, n.page, known)}><a href="${wpath(space, n.page)}">${n.page.title}</a>${n.page.state !== 'published' ? html` <span class="wk-tag">${n.page.state}</span>` : ''}${n.page.visibility !== 'public' ? html` <span class="wk-tag">${n.page.visibility}</span>` : ''}${viewPlace(space, n.page)}</span>${treeHtml(n.children, space, known)}</li>`)}</ul>`;
}

function spacePage({ space, tree, canEdit, canManage, proposals, viewCounts = null }) {
    return html`${crumbs([{ name: 'Wiki', url: '/' }, { name: space.name }])}
<section><h1>${space.name}</h1>
<p class="wk-muted">${space.kind === 'official' ? 'Official wiki' : 'Community wiki'} · ${VIS_LABEL[space.visibility]}</p>
${space.description ? html`<p>${space.description}</p>` : ''}
${canEdit ? html`<p class="wk-actions">${raw(kit.button({ href: `/s/${e(space.slug)}/new`, label: 'New page', icon: 'plus' }))}${canManage ? html` ${raw(kit.button({ href: `/s/${e(space.slug)}/import`, label: 'Import pages', icon: 'upload', kind: 'quiet' }))} ${raw(kit.button({ href: `/s/${e(space.slug)}/settings`, label: 'Wiki settings', icon: 'gear', kind: 'quiet' }))}` : ''}</p>` : ''}
${proposals && proposals.length ? html`<p class="wk-notice wk-info" role="status" data-proposals-wait>${proposalsWaiting(proposals.length)} None is published until a person approves it. ${PROPOSALS_SCOPE} ${raw(kit.button({ href: `/s/${e(space.slug)}/proposals`, label: 'Review them', kind: 'quiet' }))}</p>` : ''}
<h2>Pages</h2>${tree.length ? raw(treeHtml(tree, space, viewCounts)) : raw(kit.empty({ icon: 'book', title: 'No pages yet', text: canEdit ? 'Write the first page: a title, a few lines, and the wiki starts.' : 'The first page appears here once someone writes it.', action: canEdit ? { href: `/s/${e(space.slug)}/new`, label: 'Write the first page', icon: 'plus' } : null }))}
${space.visibility === 'public' ? html`<p class="wk-muted">Follow this wiki: <a href="/s/${e(space.slug)}/feed.atom" type="application/atom+xml">Atom</a> · <a href="/s/${e(space.slug)}/feed.json" type="application/feed+json">JSON Feed</a></p>` : ''}
</section>`;
}

function infoboxHtml(entries, resolve, rel = 'nofollow ugc noopener', { media = null } = {}) {
    if (!entries.length) return '';
    // A picture row (type media) whose object the page has attached shows the picture across the box, with its caption.
    const picture = (x) => (x.type === 'media' && typeof media === 'function' ? media(x.value) : null);
    const pics = entries.map(picture);
    const rows = entries.map((x, i) => (pics[i] ? html`<tr class="wk-ib-pic" data-key="${x.key}"><td colspan="2">${raw(pics[i])}</td></tr>` : null));
    const cell = (x) => {
        switch (x.type) {
        case 'url': return html`<a href="${x.value}" rel="${rel}">${x.value.replace(/^https?:\/\//, '')}</a>`;
        case 'date': return raw(ssr.timeTag(x.value, { label: String(x.value).slice(0, 10) }) || ssr.escapeHtml(x.value));
        case 'boolean': return x.value ? 'Yes' : 'No';
        case 'number': return String(x.value);
        case 'page': { const r = resolve(x.value); return r.exists ? html`<a href="${r.href}">${x.value}</a>` : html`<span class="ov-redlink">${x.value}</span>`; }
        case 'media': return html`<code>${x.value}</code>`;
        default: return x.value;
        }
    };
    return html`<aside class="wk-infobox" aria-label="Infobox"><table><tbody>${entries.map((x, i) => rows[i] || html`<tr data-key="${x.key}" data-type="${x.type}"><th scope="row">${x.label}</th><td>${cell(x)}</td></tr>`)}</tbody></table></aside>`;
}

function citationsHtml(cites, inspectHref, rel = 'nofollow ugc noopener') {
    const inspect = inspectHref ? html`<p class="wk-muted"><a href="${inspectHref}">Inspect these sources</a> (retrieval times, where each was first cited, what changed between revisions)</p>` : '';
    if (!cites.length) return html`<section class="wk-sources"><h2>Sources</h2><p class="wk-muted">This revision cites no sources.</p></section>`;
    return html`<section class="wk-sources"><h2>Sources</h2><ol>${cites.map((c) => html`<li id="cite-${String(c.id)}">${c.url ? html`<a href="${c.url}" rel="${rel}">${c.title || c.url}</a>` : html`${c.title || 'Sources item'}`}${c.sourceItemId ? html` <span class="wk-muted">(OpenVibe.Sources item <code>${c.sourceItemId}</code>)</span>` : ''}${c.retrievedAt ? html`, retrieved ${t(c.retrievedAt)}` : html`, <span class="wk-muted">retrieval time unknown</span>`}${c.licenseNote ? html` (${c.licenseNote})` : ''}${c.quote && c.quote.text ? html`<blockquote>${c.quote.text}</blockquote>` : ''}</li>`)}</ol>${inspect}</section>`;
}

const CHANGE_LABEL = { kept: 'kept from revision', new: 'new in this revision', restored: 'restored from an older revision' };

/** The citation inspector: one revision's sources in full, and how they changed from the previous one. */
function sourcesPage({ space, page, view: v, citations: cites, previous, dropped, revisions }) {
    const base = wpath(space, page);
    const n = v.revision.number;
    const hostOf = (u) => { try { return new URL(u).host; } catch { return null; } };
    const rel = outRel(space);
    const row = (c) => html`<tr id="cite-${String(c.id)}">
<td>${c.url ? html`<a href="${c.url}" rel="${rel}">${c.title || c.url}</a><br><span class="wk-muted">${hostOf(c.url) || ''}</span>` : html`${c.title || 'Sources item'}`}${c.quote && c.quote.text ? html`<blockquote>${c.quote.text}</blockquote>` : ''}</td>
<td>${c.sourceItemId ? html`OpenVibe.Sources item <code>${c.sourceItemId}</code><br><span class="wk-muted">URL, title, retrieval time and license from the item's provenance</span>` : 'URL given by the editor'}</td>
<td>${c.retrievedAt ? t(c.retrievedAt) : html`<span class="wk-muted">unknown</span>`}</td>
<td>${c.licenseNote || html`<span class="wk-muted">none recorded</span>`}</td>
<td>${c.firstRevision ? html`<a href="${base}/sources?rev=${String(c.firstRevision)}">revision ${String(c.firstRevision)}</a>, ${t(c.firstAttachedAt)}` : html`<span class="wk-muted">an earlier revision</span>`}</td>
<td>${c.change === 'kept' && previous ? html`${CHANGE_LABEL.kept} ${String(previous)}` : CHANGE_LABEL[c.change]}</td></tr>`;
    return html`${crumbs([{ name: 'Wiki', url: '/' }, { name: space.name, url: `/s/${e(space.slug)}` }, { name: pageCrumbTitle(space, page), url: page.state === 'published' ? base : null }, { name: 'Sources' }])}
<section class="wk-inspector"><h1>Sources of ${v.revision.fields.title || page.title}, revision ${String(n)}</h1>
<p>${v.isPublishedRevision ? 'This is the published revision.' : html`This is not the published revision${page.published_revision && page.state === 'published' ? html` (<a href="${base}/sources">see the published one</a>)` : ''}.`} <a href="${base}?rev=${String(n)}">Read revision ${String(n)}</a> · <a href="${base}/history">history</a></p>
<p class="wk-muted">Every citation belongs to the revision that used it and is never edited. A later revision keeps a source by carrying it forward; a dropped source stays on the older revision.</p>
${cites.length ? html`<table class="wk-citations"><thead><tr><th scope="col">Source</th><th scope="col">Kind</th><th scope="col">Retrieved</th><th scope="col">License</th><th scope="col">First cited in</th><th scope="col">In this revision</th></tr></thead><tbody>${cites.map(row)}</tbody></table>` : html`<p>Revision ${String(n)} cites no sources.</p>`}
${previous ? html`<h2>Dropped since revision ${String(previous)}</h2>${dropped.length ? html`<ul>${dropped.map((c) => html`<li>${c.url ? html`<a href="${c.url}" rel="${rel}">${c.title || c.url}</a>` : html`${c.title || 'Sources item'}`}${c.sourceItemId ? html` <code>${c.sourceItemId}</code>` : ''}${c.retrievedAt ? html`, retrieved ${t(c.retrievedAt)}` : ''}</li>`)}</ul>` : html`<p class="wk-muted">None.</p>`}` : ''}
<h2>Other revisions</h2>
<ul class="wk-revisions">${revisions.map((r) => html`<li>${r.number === n ? html`<strong>Revision ${String(r.number)}</strong>` : html`<a href="${base}/sources?rev=${String(r.number)}">Revision ${String(r.number)}</a>`}${r.published ? ' (published)' : ''} · ${t(r.createdAt)} · ${String(r.citationCount)} source(s)</li>`)}</ul>
</section>`;
}

const UNAVAILABLE = {
    deleted: 'This media was deleted from OpenVibe.Media and is no longer available.',
    forbidden: 'This media is no longer shared publicly in OpenVibe.Media, so it is not shown here.',
    not_found: 'This media is no longer available.',
};

function mediaHtml(attachments, urlFor, shown = new Set()) {
    attachments = attachments.filter((a) => !shown.has(a.mediaId));
    if (!attachments.length) return '';
    return html`<section class="wk-media"><h2>Media</h2>${attachments.map((a) => raw(figureHtml(a, { urlFor, unavailableText: UNAVAILABLE[a.brokenReason] || UNAVAILABLE.not_found })))}</section>`;
}

function discussionHtml(d, { space, page, actor, threadUrl = null }) {
    const head = html`<h2>Discussion</h2>`;
    if (!d || d.state === 'not_public') return html`<section class="wk-discussion">${head}<p class="wk-muted">Discussion is only open on public, published pages.</p></section>`;
    if (d.state === 'unavailable') return html`<section class="wk-discussion">${head}<p class="wk-notice wk-warn">The discussion (held by OpenVibe.Community) could not be loaded right now${d.reason ? html`: ${d.reason}` : ''}.</p></section>`;
    const comments = (d.comments || []).filter((c) => !c.deleted);
    const form = actor && actor.subject
        ? html`<form method="post" action="${wpath(space, page)}/discuss" class="wk-form"><label for="wk-comment">Add a comment (posted to OpenVibe.Community as you)</label><textarea id="wk-comment" name="message" rows="3" maxlength="5000" required></textarea><button type="submit">Comment</button></form>`
        : html`<p><a href="/auth/login?next=${e(wpath(space, page))}">Sign in</a> to comment.</p>`;
    return html`<section class="wk-discussion" id="discussion">${head}
${comments.length ? html`<ul class="wk-comments">${comments.map((c) => html`<li><strong>${c.display_name || 'Someone'}</strong> <span class="wk-muted">${t(c.created_at)}${c.origin === 'ai' ? ' · AI' : ''}</span><p>${c.message}</p></li>`)}</ul>` : raw(kit.empty({ icon: 'chat', title: 'No comments yet', text: 'Start the discussion about this page.', action: actor && actor.subject ? { href: '#wk-comment', label: 'Write the first comment', icon: 'plus' } : { href: `/auth/login?next=${e(wpath(space, page))}`, label: 'Sign in to comment', icon: 'user' } }))}
${form}${threadUrl ? html`<p class="wk-muted"><a href="${threadUrl}" rel="noopener">This discussion on OpenVibe.Community</a></p>` : ''}</section>`;
}

/**
 * What a reader may want to check before trusting a page, in its head (market outcomes 2, 3 and 5): how many sources it
 * cites and how many revisions it has had, when the text they read was accepted, whether a newer edit is waiting, and
 * whether a person reviewed it. No other wiki shows these together.
 */
function pageFacts(v, base) {
    const { revision: rev, page } = v;
    const n = (x, one, many = `${one}s`) => `${x} ${x === 1 ? one : many}`;
    const facts = [
        html`<a href="${base}/sources${v.isPublishedRevision ? '' : `?rev=${rev.number}`}">${n(v.citations.length, 'source')} cited</a>`,
        html`<a href="${base}/history">${n(Number(v.headNumber || rev.number), 'revision')}</a>`,
        v.isPublishedRevision ? html`this text accepted ${t(rev.createdAt)}` : html`revision ${String(rev.number)}, saved ${t(rev.createdAt)}`,
    ];
    if (v.offeredAt && v.isPublishedRevision) facts.push(html`<span class="wk-fact-wait">a newer edit, offered ${t(v.offeredAt)}, is waiting</span>`);
    const kinds = v.reviews || { person: v.review || null, ai_editor: null };
    const ai = !!(v.authorship && v.authorship.mode && v.authorship.mode !== 'human');
    const badges = [];
    if (reviewKind.isPersonReview(kinds.person)) {
        const r = kinds.person;
        badges.push(html`<span class="wk-review wk-review--ok">Reviewed by a person${r.reviewedAt ? html` ${t(r.reviewedAt)}` : ''}</span>`);
    }
    if (reviewKind.isAiEditorReview(kinds.ai_editor)) {
        badges.push(html`<span class="wk-review wk-review--ai">Checked by OpenVibe's AI editor ${t(kinds.ai_editor.reviewedAt)}</span>`);
    }
    if (!badges.length && ai) badges.push(html`<span class="wk-review wk-review--no">Not yet reviewed by a person</span>`);
    const badge = badges.length ? html`<span class="wk-review-labels">${badges.map((b, i) => html`${i ? ' ' : ''}${b}`)}</span>` : '';
    return html`<p class="wk-facts">${facts.map((f, i) => html`<span>${i ? html`<span aria-hidden="true"> · </span>` : ''}${f}</span>`)}${badge ? html` ${badge}` : ''}</p>`;
}

/**
 * Elsewhere on OpenVibe (plan 10r(c), 12-12): Shared ov-related.js (4.419.0, loaded by the navbar for [data-ov-related])
 * asks the Search Fabric for the page's title on the other OpenVibe sites. Only on a published page everyone may read: a
 * private page's title never goes to a search.
 */
function relatedPlace(space, page, drawn = '') {
    const open = page && page.state === 'published' && space && (space.visibility || 'public') === 'public' && (page.visibility || 'public') === 'public';
    if (!open || !page.title) return '';
    // The rows the server drew (openvibe-shared/related, marked data-ov-ssr) when it has them, so a crawler reads them
    // too; otherwise the place the browser piece fills after the page loads.
    return drawn ? raw(drawn) : html`<section class="wk-related" data-ov-related data-q="${page.title}" data-site="openvibe.wiki" data-limit="6"></section>`;
}

function pageCrumbTitle(space, page, title = page.title) {
    return space && space.name && title === space.name ? `${title} article` : title;
}

function reviewBadge(v) {
    const kinds = v.reviews || { person: v.review || null, ai_editor: null };
    const ai = !!(v.authorship && v.authorship.mode && v.authorship.mode !== 'human');
    const badges = [];
    if (reviewKind.isPersonReview(kinds.person)) {
        const r = kinds.person;
        badges.push(html`<span class="wk-review wk-review--ok">Reviewed by a person${r.reviewedAt ? html` ${t(r.reviewedAt)}` : ''}</span>`);
    }
    if (reviewKind.isAiEditorReview(kinds.ai_editor)) badges.push(html`<span class="wk-review wk-review--ai">Checked by OpenVibe's AI editor ${t(kinds.ai_editor.reviewedAt)}</span>`);
    if (!badges.length && ai) badges.push(html`<span class="wk-review wk-review--no">Not yet reviewed by a person</span>`);
    return badges.length ? html`<p class="wk-review-footer"><span class="wk-review-labels">${badges.map((b, i) => html`${i ? ' ' : ''}${b}`)}</span></p>` : '';
}

function articlePage(v, { html: contentHtml, discussion, actor, mediaUrl, resolve, flash, shareUrl = '', shareText = '', shareImage = null, pageViews = null, threadUrl = null, elsewhere = '' }) {
    const { space, page, revision: rev } = v;
    const title = rev.fields.title || page.title;
    const base = wpath(space, page);
    // The page's open is its <main data-ov-view-open> (render/layout.js); here is its number, the shared place for it.
    const viewMeta = pageViews ? html`<span class="wk-views" data-ov-view-count="${viewKey(page)}"${pageViews.views != null ? raw(` data-ov-views="${String(pageViews.views)}"`) : ''}${pageViews.real ? raw(` data-wk-ref='${attrJson(pageViews.ref)}' data-wk-real-counts='${attrJson(pageViews.real)}'`) : ''}>${pageViews.views != null ? `${Number(pageViews.views).toLocaleString('en-US')} view${Number(pageViews.views) === 1 ? '' : 's'}` : ''}</span> · ` : null;
    const trail = [{ name: 'Wiki', url: '/' }, { name: space.name, url: `/s/${e(space.slug)}` }];
    if (v.parent) trail.push({ name: pageCrumbTitle(space, v.parent), url: wpath(space, v.parent) });
    trail.push({ name: pageCrumbTitle(space, page, rev.fields.title || page.title) });
    const banners = [];
    if (flash) banners.push(notice('ok', flash));
    if (page.state !== 'published') banners.push(notice('warn', `This page is ${page.state === 'scheduled' ? 'scheduled, not published yet' : page.state}. Only editors of the wiki can see it.`));
    else if (!v.isPublishedRevision) banners.push(notice('warn', `You are looking at revision ${rev.number}, not the published revision ${page.published_revision}.`));
    else if (v.canEdit && v.headNumber > rev.number) banners.push(html`<p class="wk-notice wk-info" role="status">Revision ${String(v.headNumber)} is newer than the published one and only editors can see it. <a href="${base}?rev=${String(v.headNumber)}">View it</a> · <a href="${base}/diff/${String(rev.number)}/${String(v.headNumber)}">compare</a></p>`);
    if (v.proposal && v.proposal.status === 'pending') banners.push(notice('info', 'This revision is an AI proposal waiting for a person to approve or reject it.'));
    if (v.canEdit && v.decision && !v.decision.indexable && page.state === 'published') banners.push(html`<p class="wk-notice wk-info">Search engines are told not to index this page: ${v.decision.reasons.map((r) => r.code + (r.detail ? ` (${r.detail})` : '')).join(', ')}.</p>`);
    const actions = [html`<a href="${base}/history">History</a>`];
    if (v.canEdit) actions.unshift(html`<a href="${base}/edit">Edit</a>`), actions.push(html`<a href="${base}/settings">Page settings</a>`);
    if (shareUrl) actions.unshift(html`${raw(kit.share({ title, url: shareUrl, text: shareText || '', image: shareImage || null, kind: 'page', id: page.id }))} ${raw(kit.askAgent({ text: `About the wiki page “${title}” (${shareUrl}): ` }))}`);
    // Save (plan 10.1): the page goes to the person's Saved on every OpenVibe site (openvibe-shared ov-save.js).
    if (shareUrl && page.state === 'published') {
        let site = '';
        try { site = new URL(shareUrl).hostname.replace(/^www\./, ''); } catch { site = ''; }
        // In the Share and Ask group, so a hidden Save never leaves an empty place in the row (12-16, UI note #1468).
        if (site) actions[0] = html`${actions[0]} <button data-ov-save data-site="${site}" data-kind="page" data-id="${String(page.id)}" data-title="${title}" data-url="${shareUrl}" hidden></button><script src="${ovServe.url('ov-save.js')}" defer></script>`;
    }
    return html`${crumbs(trail)}
<article class="wk-article" data-page-id="${page.id}" data-revision="${String(rev.number)}">
<header><h1>${title}</h1><nav class="wk-actions" aria-label="Page actions">${actions.map((a) => html`<span class="wk-act">${a}</span>`)}</nav></header>
${banners}
${raw(infoboxHtml(v.infobox, resolve, outRel(space), { media: (id) => { const a = v.attachments.find((x) => x.mediaId === id); return a && mediaUrl ? figureHtml(a, { urlFor: mediaUrl, unavailableText: UNAVAILABLE[a.brokenReason] || UNAVAILABLE.not_found }) : null; } }))}
<div class="wk-content">${raw(contentHtml)}</div>
${raw(mediaHtml(v.attachments, mediaUrl, new Set([...mediaRefs(v.revision.content), ...v.infobox.filter((x) => x.type === 'media').map((x) => x.value)])))}
${raw(citationsHtml(v.citations, `${base}/sources${v.isPublishedRevision ? '' : `?rev=${rev.number}`}`, outRel(space)))}
${v.children.length ? html`<section><h2>Subpages</h2><ul>${v.children.map((c) => html`<li${viewAttrs(space, c)}><a href="${wpath(space, c)}">${c.title}</a><span class="wk-muted">${viewPlace(space, c)}</span></li>`)}</ul></section>` : ''}
${v.backlinks.length ? html`<section><h2>What links here</h2><ul>${v.backlinks.map((b) => html`<li${viewAttrs(b.space, b.page)}><a href="${wpath(b.space, b.page)}">${b.page.title}</a><span class="wk-muted">${b.space.id !== space.id ? html` (${b.space.name})` : ''}${viewPlace(b.space, b.page)}</span></li>`)}</ul></section>` : ''}
<footer class="wk-meta"><p>${viewMeta || ''}Revision ${String(rev.number)}${rev.kind === 'revert' ? html` (a revert to revision ${String(rev.revertedTo)})` : ''}, saved ${t(rev.createdAt)}${page.published_at ? html` · first published ${t(page.published_at)}` : ''} · <a href="${base}/history">history</a> · <a href="${base}.json">JSON</a></p>
${v.disclosure ? html`<p class="wk-ai wk-ai-footer" role="note"><strong>${v.disclosure.short}.</strong> ${v.disclosure.long}</p>` : ''}
${reviewBadge(v)}
${actor && actor.subject ? html`<form method="post" action="${base}/watch" class="wk-inline"><input type="hidden" name="on" value="${v.watching ? '0' : '1'}"><button type="submit">${v.watching ? 'Stop watching' : 'Watch this page'}</button></form>` : ''}</footer>
</article>
${raw(discussionHtml(discussion, { space, page, actor, threadUrl }))}${relatedPlace(space, page, elsewhere)}`;
}

/**
 * Who saved a revision, for the history's By column (12-10, plan 10.2 / UI note #238): a person's public name (their
 * @handle as the title), "Imported" for an imported revision, the AI editor for a service; never a raw id.
 */
function revisionBy(r, who) {
    const mode = r.meta && r.meta.authorship && r.meta.authorship.mode;
    if (mode === 'imported') return html`Imported`;
    const a = String(r.author || '');
    const p = a && who ? who.get(a) : null;
    if (p) return p.username ? html`<span title="@${p.username}">${p.displayName}</span>` : html`${p.displayName}`;
    if (/^svc:/.test(a)) return html`AI editor`;
    if (!a) return mode === 'ai' ? html`AI editor` : html`<span class="wk-muted">unknown</span>`;
    return html`<span class="wk-muted">someone</span>`;
}

function historyPage({ space, page, list, canEdit, who = new Map() }) {
    const base = wpath(space, page);
    return html`${crumbs([{ name: 'Wiki', url: '/' }, { name: space.name, url: `/s/${e(space.slug)}` }, { name: pageCrumbTitle(space, page), url: page.state === 'published' ? base : null }, { name: 'History' }])}
<section><h1>History of ${page.title}</h1>
<p class="wk-muted">Every revision is kept. A revert adds a new revision; nothing is rewritten.</p>
<form method="get" action="${base}/compare" class="wk-form wk-compare">
<table class="wk-history"><thead><tr><th scope="col">From</th><th scope="col">To</th><th scope="col">Revision</th><th scope="col">Saved</th><th scope="col">By</th><th scope="col">Kind</th><th scope="col">Note</th></tr></thead><tbody>
${list.map((r, i) => html`<tr${r.published ? raw(' class="wk-live"') : ''}><td data-label="From"><input type="radio" name="a" value="${String(r.number)}" aria-label="Compare from revision ${String(r.number)}"${i === 1 ? raw(' checked') : ''}></td><td data-label="To"><input type="radio" name="b" value="${String(r.number)}" aria-label="Compare to revision ${String(r.number)}"${i === 0 ? raw(' checked') : ''}></td>
<td><a href="${base}?rev=${String(r.number)}">${String(r.number)}</a>${r.published ? html` <span class="wk-tag">published</span>` : ''}</td>
<td data-label="Saved">${t(r.createdAt)}</td><td data-label="By">${revisionBy(r, who)}</td>
<td data-label="Kind">${r.kind}${r.meta && r.meta.authorship && r.meta.authorship.mode !== 'human' ? html` · ${r.meta.authorship.mode === 'ai' ? 'AI-generated' : r.meta.authorship.mode}` : ''}${r.proposal ? html` · proposal ${r.proposal.status}` : ''}</td>
<td data-label="Note">${r.message || ''} <a class="wk-muted" href="${base}/sources?rev=${String(r.number)}">${String(r.citationCount)} source(s)</a>
${r.aiAssisted ? html` <span class="wk-tag">${r.needsReview ? 'AI-assisted, not yet reviewed' : (r.labels && r.labels.length ? r.labels.map((l) => l.charAt(0).toLowerCase() + l.slice(1)).join(', ') : 'AI-assisted')}</span>` : ''}
${canEdit && !r.published ? html` <a href="${base}/revert?to=${String(r.number)}">revert to this</a>` : ''}
${canEdit && !r.published && (!r.proposal || r.proposal.status === 'approved') ? html` <a href="${base}/publish?rev=${String(r.number)}">publish this</a>` : ''}</td></tr>`)}
</tbody></table>
${list.length > 1 ? html`<p><button type="submit">Compare selected revisions</button></p>` : ''}
</form>
${canEdit && list.some((r) => r.needsReview) ? html`<h2>Waiting for a person's review</h2>
<p class="wk-muted">These revisions were written with AI assistance. Search engines are told not to index them, and they stay out of sitemaps, feeds and search, until a person checks them against their sources.</p>
<ul class="wk-review">${list.filter((r) => r.needsReview).map((r) => html`<li><a href="${base}?rev=${String(r.number)}">Revision ${String(r.number)}</a>${r.published ? ' (published)' : ''}${r.review ? html` · last review: ${r.review.decision === 'rejected' ? 'needs changes' : r.review.decision}${r.review.reviewerKind === 'ai_editor' ? ' (AI editor)' : ' (a person)'}` : ''}
<form method="post" action="${base}/review" class="wk-inline"><input type="hidden" name="revision" value="${String(r.number)}"><label class="wk-sr" for="wk-note-${String(r.number)}">Review note</label><input id="wk-note-${String(r.number)}" type="text" name="note" maxlength="2000" placeholder="Note (optional)"> <button type="submit" name="decision" value="approved">Reviewed — correct</button> <button type="submit" name="decision" value="rejected">Needs changes</button></form></li>`)}</ul>` : ''}
</section>`;
}

function diffPage({ space, page, diff }) {
    const base = wpath(space, page);
    return html`${crumbs([{ name: 'Wiki', url: '/' }, { name: space.name, url: `/s/${e(space.slug)}` }, { name: pageCrumbTitle(space, page), url: base }, { name: 'History', url: `${base}/history` }, { name: `Revision ${diff.from} to ${diff.to}` }])}
<section><h1>Changes to ${page.title}: revision ${String(diff.from)} to ${String(diff.to)}</h1>
<p><a href="${base}?rev=${String(diff.from)}">View revision ${String(diff.from)}</a> · <a href="${base}?rev=${String(diff.to)}">View revision ${String(diff.to)}</a> · <a href="${base}/diff/${String(diff.from)}/${String(diff.to)}?mode=line">line diff</a> · <a href="${base}/diff/${String(diff.from)}/${String(diff.to)}">word diff</a></p>
${diff.fields.length ? html`<h2>Fields</h2><table class="wk-fields"><thead><tr><th scope="col">Field</th><th scope="col">Before</th><th scope="col">After</th></tr></thead><tbody>${diff.fields.map((f) => html`<tr><th scope="row">${f.field}</th><td><pre>${JSON.stringify(f.from, null, 1)}</pre></td><td><pre>${JSON.stringify(f.to, null, 1)}</pre></td></tr>`)}</tbody></table>` : ''}
<h2>Text</h2><p class="wk-muted">Removed text is struck through, added text is underlined.</p>
${raw(ssr.diffHtml(diff.content))}
</section>`;
}

function citationRows(n) {
    const rows = [];
    for (let i = 0; i < n; i++) {
        rows.push(html`<fieldset class="wk-cite"><legend>New source ${String(i + 1)}</legend>
<label>URL <input type="url" name="cite_url_${String(i)}" placeholder="https://…"></label>
<label>Title <input type="text" name="cite_title_${String(i)}" maxlength="500"></label>
<label>Retrieved on <input type="date" name="cite_retrieved_${String(i)}"></label>
<label>Quote (optional) <input type="text" name="cite_quote_${String(i)}" maxlength="1000"></label>
<label>or an OpenVibe.Sources item id <input type="text" name="cite_item_${String(i)}" pattern="itm_[0-9A-Z]{26}" placeholder="itm_…"></label></fieldset>`);
    }
    return rows;
}

function editPage({ space, page = null, values, error = null, preview = null, citations = [], parents = [], baseRevision = 0, expectedRevision = null, defaultVisibility = null }) {
    const isNew = !page;
    const action = isNew ? `/s/${e(space.slug)}/new` : `${wpath(space, page)}/edit`;
    const title = isNew ? `New page in ${space.name}` : `Editing ${page.title}`;
    return html`${crumbs([{ name: 'Wiki', url: '/' }, { name: space.name, url: `/s/${e(space.slug)}` }, ...(page ? [{ name: page.title, url: wpath(space, page) }] : []), { name: isNew ? 'New page' : 'Edit' }])}
<section><h1>${title}</h1>
${error ? notice('error', error) : ''}
${preview ? html`<section class="wk-preview" aria-label="Preview"><h2>Preview (not saved)</h2><div class="wk-content">${raw(preview)}</div></section>` : ''}
<form method="post" action="${action}" class="wk-form wk-edit">
<input type="hidden" name="expected_revision" value="${String(expectedRevision == null ? baseRevision : expectedRevision)}">
<input type="hidden" name="base_revision" value="${String(baseRevision)}">
<label>Title <input type="text" name="title" required maxlength="200" value="${values.title || ''}"></label>
${isNew ? html`<label>Parent page <select name="parent_id"><option value="">(top level)</option>${parents.map((p) => html`<option value="${p.id}"${values.parent_id === p.id ? raw(' selected') : ''}>${p.title}</option>`)}</select></label>
${pageVisibilityField(space, values.visibility || defaultVisibility)}` : ''}
<label>Summary (one sentence, optional) <input type="text" name="summary" maxlength="300" value="${values.summary || ''}"></label>
<label>Text (Markdown; link pages with [[Page title]] or [[space:Page title|label]]) <textarea name="body" rows="22">${values.body || ''}</textarea></label>
<label>Infobox (one row per line: <code>Label | type | value</code>; types: text, number, date, url, boolean, page, media) <textarea name="infobox" rows="5">${values.infobox || ''}</textarea></label>
${citations.length ? html`<fieldset><legend>Sources of revision ${String(baseRevision)} (untick to drop from the new revision; they stay on the old one)</legend>${citations.map((c) => html`<label class="wk-check"><input type="checkbox" name="keep_citation" value="${String(c.id)}"${values.keep && !values.keep.includes(String(c.id)) ? '' : raw(' checked')}> ${c.title || c.url || c.sourceItemId}${c.retrievedAt ? html`, retrieved ${t(c.retrievedAt)}` : ''}</label>`)}</fieldset>` : ''}
${citationRows(2)}
<label>Edit note <input type="text" name="message" maxlength="300" value="${values.message || ''}"></label>
<p class="wk-buttons"><button type="submit" name="op" value="preview">Preview</button> <button type="submit" name="op" value="save" data-ov-guide="wiki.revision">Save revision</button> <button type="submit" name="op" value="publish">Save and publish</button></p>
</form></section>`;
}

function formValuesFromRevision(rev, page) {
    return { title: rev ? rev.fields.title : (page ? page.title : ''), summary: rev ? rev.fields.summary || '' : '', body: rev ? rev.content : '', infobox: rev ? infoboxToText(rev.fields.infobox || []) : '' };
}

function newSpacePage({ values = {}, error = null, staff = false }) {
    return html`${crumbs([{ name: 'Wiki', url: '/' }, { name: 'New wiki' }])}
<section><h1>Start a wiki</h1>${error ? notice('error', error) : ''}
<form method="post" action="/new-space" class="wk-form">
<label>Name <input type="text" name="name" required maxlength="120" value="${values.name || ''}"></label>
<label>Address (optional; lowercase letters, digits and dashes) <input type="text" name="slug" maxlength="63" pattern="[a-z0-9][a-z0-9-]{1,62}" value="${values.slug || ''}"></label>
<label>Description <input type="text" name="description" maxlength="1000" value="${values.description || ''}"></label>
<label>Visibility <select name="visibility">${['public', 'members', 'vip', 'private'].map((v) => html`<option value="${v}"${(values.visibility || 'public') === v ? raw(' selected') : ''}>${VIS_LABEL[v]}</option>`)}</select></label>
${staff ? html`<label class="wk-check"><input type="checkbox" name="official" value="1"> Official (editorial) wiki</label>` : ''}
<p><button type="submit">Create wiki</button></p></form></section>`;
}

const IMPORT_EXAMPLE = JSON.stringify({ pages: [
    { title: 'Bread', body: 'All about bread. See [[Rye]].', summary: 'One sentence.' },
    { title: 'Rye', parent: 'Bread', body: 'Rye bread is dense.', infobox: [{ label: 'Gluten', type: 'text', value: 'low' }], citations: [{ url: 'https://example.org/rye', title: 'Rye', retrievedAt: '2026-09-01' }] },
] }, null, 2);

function importPage({ space, values = {}, error = null, result = null }) {
    const base = `/s/${e(space.slug)}`;
    return html`${crumbs([{ name: 'Wiki', url: '/' }, { name: space.name, url: base }, { name: 'Import' }])}
<section><h1>Import pages into ${space.name}</h1>
${error ? notice('error', `${error} Nothing was imported.`) : ''}
${result ? html`${notice('ok', `Imported ${result.created.length} page(s)${result.published ? ' and published them' : ' as drafts'}${result.skipped.length ? `; left ${result.skipped.length} existing page(s) alone` : ''}.`)}
<ul>${result.created.map((c) => html`<li><a href="${wpath(space, c.page)}">${c.page.title}</a> <span class="wk-tag">${c.page.state}</span></li>`)}</ul>
${result.skipped.length ? html`<p>Left alone: ${result.skipped.map((x, i) => html`${i ? ', ' : ''}${x.title} (${x.reason})`)}</p>` : ''}` : ''}
<p>Paste a bundle: JSON with a <code>pages</code> list (the same shape as the wiki's seed file). Each page has a <code>title</code> and a Markdown <code>body</code>, and optionally <code>summary</code>, <code>parent</code> (the title of another page), <code>infobox</code>, <code>citations</code> and <code>visibility</code>. Everything is checked first and imported in one step: if one page is invalid, nothing is imported. At most 200 pages and 2 MB.</p>
<details><summary>Example</summary><pre>${IMPORT_EXAMPLE}</pre></details>
<form method="post" action="${base}/import" class="wk-form">
<label>Bundle (JSON) <textarea name="bundle" rows="18" required>${values.bundle || ''}</textarea></label>
<label>Where the text comes from (shown on each page as "Imported from …") <input type="text" name="source" maxlength="200" value="${values.source || ''}"></label>
<label>Pages that already exist <select name="on_existing"><option value="fail"${values.on_existing !== 'skip' ? raw(' selected') : ''}>stop: import nothing</option><option value="skip"${values.on_existing === 'skip' ? raw(' selected') : ''}>leave them alone, import the rest</option></select></label>
<label class="wk-check"><input type="checkbox" name="publish" value="1"${values.publish ? raw(' checked') : ''}> Publish the imported pages (otherwise they are drafts only editors see)</label>
<label class="wk-check"><input type="checkbox" name="ai_assisted" value="1"${values.ai_assisted ? raw(' checked') : ''}> The text was written with AI assistance (search engines skip each page until a person reviews it)</label>
<p><button type="submit">Import</button></p></form></section>`;
}

function spaceSettingsPage({ space, roles, error = null, flash = null }) {
    return html`${crumbs([{ name: 'Wiki', url: '/' }, { name: space.name, url: `/s/${e(space.slug)}` }, { name: 'Settings' }])}
<section><h1>Settings of ${space.name}</h1>${error ? notice('error', error) : ''}${flash ? notice('ok', flash) : ''}
<form method="post" action="/s/${e(space.slug)}/settings" class="wk-form">
<label>Name <input type="text" name="name" maxlength="120" value="${space.name}"></label>
<label>Description <input type="text" name="description" maxlength="1000" value="${space.description || ''}"></label>
<label>Who can read this wiki <select name="visibility">${['public', 'members', 'vip', 'private'].map((v) => html`<option value="${v}"${space.visibility === v ? raw(' selected') : ''}>${VIS_LABEL[v]}</option>`)}</select></label>
<p class="wk-muted">No page reads wider than its wiki. Making a wiki members-only or private removes its pages from sitemaps, feeds and OpenVibe.Search.</p>
<p><button type="submit" name="op" value="settings">Save settings</button></p></form>
<h2 id="new-pages">New pages</h2>
<form method="post" action="/s/${e(space.slug)}/settings" class="wk-form"><input type="hidden" name="op" value="sharing">
<label>Who can read a new page once published <select name="default_visibility">${audienceOptions(space, space.default_visibility)}</select></label>
${(() => { const d = newPageAudience(space); return d.held ? html`<p class="wk-muted" data-default="held">Saved default: ${visWord(d.saved)}, wider than this wiki, so new pages get ${visWord(d.now)}. Saving this form stores ${visWord(d.now)}.</p>` : ''; })()}
<p class="wk-muted">This is who reads a new page once it is published; until then only editors and owners do. It is the starting choice for pages made from now on. Pages that exist keep who can read them, unless you tick the box below. To change one page, open it and choose Page settings, then Who can read it.</p>
<label class="wk-check"><input type="checkbox" name="apply" value="1"> Apply it to all existing pages in this wiki too (a published page changes now, the others when they are published)</label>
<p><button type="submit">Save the default</button></p></form>
<h2>Roles</h2>
<table class="wk-roles"><thead><tr><th scope="col">Person</th><th scope="col">Role</th><th scope="col">Since</th><th scope="col"><span class="wk-sr">Change</span></th></tr></thead><tbody>
${roles.map((r) => html`<tr><td data-label="Person"><code>${r.subject}</code></td><td data-label="Role">${r.role}</td><td data-label="Since">${t(r.granted_at)}</td><td><form method="post" action="/s/${e(space.slug)}/settings" class="wk-inline"><input type="hidden" name="op" value="role"><input type="hidden" name="subject" value="${r.subject}"><input type="hidden" name="role" value=""><button type="submit">Remove</button></form></td></tr>`)}
</tbody></table>
<form method="post" action="/s/${e(space.slug)}/settings" class="wk-form"><input type="hidden" name="op" value="role">
<label>Person (usr_… subject id) <input type="text" name="subject" required pattern="usr_[0-9A-Z]{26}"></label>
<label>Role <select name="role"><option value="editor">editor</option><option value="viewer">viewer</option><option value="owner">owner</option></select></label>
<p><button type="submit">Grant role</button></p></form>
<h2>Import</h2><p><a href="/s/${e(space.slug)}/import">Import pages from a bundle</a></p>
<h2>Delete</h2><form method="post" action="/s/${e(space.slug)}/settings" class="wk-form"><input type="hidden" name="op" value="delete"><label class="wk-check"><input type="checkbox" name="confirm" value="yes" required> Delete this wiki and take every page offline (addresses answer 410 Gone)</label><p><button type="submit">Delete wiki</button></p></form>
</section>`;
}

/**
 * A page's settings keep three things apart (plan 235 review, 12-22): who reads it now (the baseline, data-readers
 * "now"), the sharing that applies now (the Share button, published or not) and who reads it once published (the
 * select, data-readers "published"; for a published page that is now). A scheduled page names when it publishes.
 */
function pageSettingsPage({ space, page: located, v, parents, error = null, flash = null, canManage, shareUrl = '', shared = null }) {
    // The state and setting read with the sheet, in the same transaction, describe this page (sharing.readersOf).
    const page = shared && typeof shared === 'object' && shared.page ? { ...located, ...shared.page } : located;
    const base = wpath(space, page);
    const who = readersNow(space, page, shared);
    const def = newPageAudience(space);
    const published = page.state === 'published';
    const publishAt = (v.jobs || []).filter((j) => j.action === 'publish' && j.status === 'pending')
        .sort((a, b) => new Date(a.runAt).getTime() - new Date(b.runAt).getTime()).map((j) => j.runAt)[0];
    return html`${crumbs([{ name: 'Wiki', url: '/' }, { name: space.name, url: `/s/${e(space.slug)}` }, { name: pageCrumbTitle(space, page), url: base }, { name: 'Settings' }])}
<section><h1>Settings of ${page.title}</h1>${error ? notice('error', error) : ''}${flash ? notice('ok', flash) : ''}
<p>State: <strong>${page.state}</strong>${page.published_revision ? html` · published revision ${String(page.published_revision)}` : ''}</p>
<p data-readers="now">Who can read it now: <strong>${who.base}</strong>${who.also.length ? html`; also ${who.also.join(', ')}` : ''}${canManage && published ? html` · <a href="#visibility">Change</a>` : ''}</p>
${who.unknown ? html`<p class="wk-muted" data-readers="unknown">Who it is shared with could not be checked just now: the Share button shows it.</p>` : ''}
${who.hidden ? html`<p class="wk-muted" data-readers="owner-only">Its owner can also share it with people or by link; only they see with whom.</p>` : ''}
${!published ? html`<p data-readers="published">It is ${STATE_WORD[page.state] || page.state}${publishAt ? html`, publishing ${t(publishAt)}` : ''}. Who can read it once published: <strong>${VIS_LABEL[effectiveVisibility(space, page)]}</strong>${canManage ? html` · <a href="#visibility">Change</a>` : ''}</p>` : ''}
<p class="wk-muted" data-default="${def.held ? 'held' : 'saved'}">New pages in this wiki are read, once published, by ${visWord(def.now)}${def.held ? html` (the saved default, ${visWord(def.saved)}, is wider than the wiki)` : ''}. That default changes this page only if an owner applies it to all pages in ${canManage ? html`<a href="/s/${e(space.slug)}/settings#new-pages">wiki settings</a>` : 'wiki settings'}.</p>
<p class="wk-share" data-control="sharing">Share it now, published or not: ${raw(kit.share({ title: page.title, url: shareUrl, kind: 'page', id: page.id }))}</p>
<h2>Publish</h2>
<form method="post" action="${base}/settings" class="wk-form"><input type="hidden" name="op" value="publish">
<label>Revision <input type="number" name="revision" min="1" value="${String(v.headNumber)}"></label>
<p><button type="submit">Publish now</button></p></form>
<form method="post" action="${base}/settings" class="wk-form"><input type="hidden" name="op" value="schedule">
<label>Revision <input type="number" name="revision" min="1" value="${String(v.headNumber)}"></label>
<label>Publish at (UTC) <input type="datetime-local" name="run_at" required></label>
<p><button type="submit">Schedule</button></p></form>
${v.jobs.length ? html`<ul>${v.jobs.map((j) => html`<li>${j.action} revision ${String(j.revision)} at ${t(j.runAt)} (${j.status})</li>`)}</ul>` : ''}
${page.state === 'published' ? html`<form method="post" action="${base}/settings" class="wk-form"><input type="hidden" name="op" value="unpublish"><p><button type="submit">Unpublish</button></p></form>` : ''}
<h2>Move or rename</h2>
<form method="post" action="${base}/settings" class="wk-form"><input type="hidden" name="op" value="move">
<label>Address <input type="text" name="slug" value="${page.slug}" required></label>
<label>Parent <select name="parent_id"><option value="">(top level)</option>${parents.filter((p) => p.id !== page.id).map((p) => html`<option value="${p.id}"${page.parent_id === p.id ? raw(' selected') : ''}>${p.title}</option>`)}</select></label>
<p class="wk-muted">The old address keeps working as a permanent redirect.</p>
<p><button type="submit">Move</button></p></form>
<h2>Media attachments</h2>
<p class="wk-muted">Attach public or unlisted OpenVibe.Media objects you can read; every reader of this page sees them. Attachments stay when someone else edits the page; if Media deletes an object or makes it private, the page shows a placeholder instead.</p>
${v.attachments.length ? html`<ul>${v.attachments.map((a) => html`<li><code>${a.mediaId}</code> ${a.state}${a.brokenReason ? ` (${a.brokenReason})` : ''}${a.attachedBy ? html` <span class="wk-muted">attached by <code>${a.attachedBy}</code></span>` : ''} <form method="post" action="${base}/settings" class="wk-inline"><input type="hidden" name="op" value="detach"><input type="hidden" name="attachment_id" value="${String(a.id)}"><button type="submit">Detach</button></form></li>`)}</ul>` : html`<p class="wk-muted">No media attached.</p>`}
<form method="post" action="${base}/settings" class="wk-form"><input type="hidden" name="op" value="attach">
<label>OpenVibe.Media object id <input type="text" name="media_id" required placeholder="med_…"></label>
<label>Alt text <input type="text" name="alt" maxlength="1000"></label>
<label>Caption <input type="text" name="caption" maxlength="2000"></label>
<p><button type="submit">Attach</button> <button type="submit" name="op" value="verify" formnovalidate>Check attachments against Media</button></p></form>
${canManage ? html`<h2 id="visibility">${published ? 'Who can read it' : 'Who can read it once published'}</h2><form method="post" action="${base}/settings" class="wk-form"><input type="hidden" name="op" value="visibility">
<label>${published ? 'Who can read this page (it is published: this applies now)' : 'Who can read it once published'} <select name="visibility">${audienceOptions(space, page.visibility, { keep: true })}</select></label>
${narrowerNote(space)}
<label class="wk-check"><input type="checkbox" name="noindex" value="1"${page.noindex ? raw(' checked') : ''}> Ask search engines not to index this page</label>
${published ? html`<p class="wk-muted">The Share button above changes this too, and can name specific people. Saving the same choice keeps who it is shared with.</p>`
        : html`<p class="wk-muted" data-control="publication">This applies when it is published; it opens nothing now. A narrower choice also ends sharing it with Everyone at once. To share it before then, use the Share button above (“look at this before I publish it”).</p>`}
<p><button type="submit">Save</button></p></form>
<h2>Delete</h2><form method="post" action="${base}/settings" class="wk-form"><input type="hidden" name="op" value="delete"><label class="wk-check"><input type="checkbox" name="confirm" value="yes" required> Delete this page (its address answers 410 Gone; history is kept)</label><p><button type="submit">Delete page</button></p></form>` : ''}
</section>`;
}

function revertPage({ space, page, to, head }) {
    const base = wpath(space, page);
    return html`${crumbs([{ name: 'Wiki', url: '/' }, { name: space.name, url: `/s/${e(space.slug)}` }, { name: pageCrumbTitle(space, page), url: base }, { name: 'Revert' }])}
<section><h1>Revert ${page.title} to revision ${String(to)}</h1>
<p>This adds revision ${String(head + 1)} with the text, infobox and sources of revision ${String(to)}. Nothing is deleted; <a href="${base}/diff/${String(head)}/${String(to)}">see what changes</a>.</p>
<form method="post" action="${base}/revert" class="wk-form"><input type="hidden" name="to" value="${String(to)}"><input type="hidden" name="expected_revision" value="${String(head)}">
<label>Note <input type="text" name="message" maxlength="300"></label>
${page.state === 'published' ? html`<p class="wk-muted">The page is published, so the revert is published at once.</p>` : ''}
<p><button type="submit">Revert</button></p></form></section>`;
}

function confirmPublishPage({ space, page, rev }) {
    const base = wpath(space, page);
    return html`<section><h1>Publish revision ${String(rev)} of ${page.title}?</h1><form method="post" action="${base}/settings" class="wk-form"><input type="hidden" name="op" value="publish"><input type="hidden" name="revision" value="${String(rev)}"><p><button type="submit">Publish</button> <a href="${base}/history">Cancel</a></p></form></section>`;
}

// The AI proposal queue belongs to one wiki: its editors see it and decide here. It is not the OpenVibe.Network review
// inbox (Network Review), which neither shows these proposals nor approves them (plan 235).
const PROPOSALS_SCOPE = 'This list belongs to this wiki, and only its editors see it. It is separate from Network Review, which does not list or approve these.';
const proposalsWaiting = (n) => (n === 1 ? '1 AI proposal waits for review.' : `${n} AI proposals wait for review.`);

function proposalsPage({ space, items }) {
    return html`${crumbs([{ name: 'Wiki', url: '/' }, { name: space.name, url: `/s/${e(space.slug)}` }, { name: 'AI proposals' }])}
<section><h1>AI proposals in ${space.name}</h1>
<p class="wk-muted">AI workflows propose new revisions of this wiki's pages. Nothing they write is published until a person approves it here.</p>
<p class="wk-muted" data-proposals-scope>${PROPOSALS_SCOPE}</p>
${items.length ? html`<ul class="wk-proposals">${items.map(({ proposal: p, page }) => html`<li><a href="${wpath(space, page)}?rev=${String(p.revision)}">${page.title}, revision ${String(p.revision)}</a> by workflow <code>${p.workflow_id}</code> (run <code>${p.run_id}</code>)${p.stub_provider ? ' · stub provider' : ''} ${t(p.created_at)}
${p.base_revision ? html` · <a href="${wpath(space, page)}/diff/${String(p.base_revision)}/${String(p.revision)}">diff against revision ${String(p.base_revision)}</a>` : ''}
${p.note ? html`<br><span class="wk-muted">${p.note}</span>` : ''}
<form method="post" action="/proposals/${p.id}" class="wk-inline"><input type="hidden" name="decision" value="approved"><button type="submit">Approve and publish</button></form>
<form method="post" action="/proposals/${p.id}" class="wk-inline"><input type="hidden" name="decision" value="rejected"><button type="submit">Reject</button></form></li>`)}</ul>` : html`<p>No proposals wait for review.</p>`}
</section>`;
}

// One search box: the site bar above (layout.js) carries the query; the page names it and lists what matched. The page had
// its own second form under the bar (2026-11-01).
function searchPage({ query, results, viewCounts = null }) {
    if (!query) {
        return html`<section><h1>Search the wiki</h1>
<p>Type in the search bar above: it looks through the title and text of every public page.</p>
<p class="wk-search-next"><a href="/recent">Recent changes</a> · <a href="/">All wikis</a></p>
</section>`;
    }
    const n = results.length;
    return html`<section><h1>Results for “${query}”</h1>
${n ? html`<p class="wk-muted">${String(n)} ${n === 1 ? 'page matches' : 'pages match'}</p>
<ol class="wk-results">${results.map((r) => html`<li${viewAttrs(r.space, r.page, viewCounts)}><a href="${wpath(r.space, r.page)}">${r.page.title}</a> <span class="wk-muted">${r.space.name}${viewPlace(r.space, r.page)}</span><br>${r.summary}</li>`)}</ol>`
        : html`<p>No published page matches. Try fewer or different words, or look through <a href="/recent">recent changes</a> and <a href="/">all wikis</a>.</p>`}
</section>`;
}

const GLOSSARY_KINDS = [
    ['site', 'Sites'], ['feature', 'Features'], ['page', 'Pages'], ['tool', 'Tools'], ['concept', 'Concepts'],
];

/** The network glossary (plan-link-graph piece 7): every registry term, grouped by kind. */
function glossaryPage({ terms = [], version = '', breadcrumbs = [] } = {}) {
    const byKind = new Map();
    for (const term of terms) {
        if (!byKind.has(term.kind)) byKind.set(term.kind, []);
        byKind.get(term.kind).push(term);
    }
    for (const list of byKind.values()) list.sort((a, b) => a.label.localeCompare(b.label));
    const ordered = [...GLOSSARY_KINDS.filter(([k]) => byKind.has(k)).map(([k, label]) => [k, label]),
        ...[...byKind.keys()].filter((k) => !GLOSSARY_KINDS.some(([g]) => g === k)).sort().map((k) => [k, k])];
    if (!ordered.length) {
        return raw(html`${crumbs(breadcrumbs)}<h1>Glossary</h1><p>Nothing is in the network glossary yet. When the term registry has entries, they will be listed here.</p>`);
    }
    return raw(html`${crumbs(breadcrumbs)}<h1>Glossary</h1>
<p class="muted">${terms.length} term${terms.length === 1 ? '' : 's'} OpenVibe links to, from the network registry${version ? html` (version ${version})` : ''}. Each one links to the best page for it: a site, a docs section, a tool or a wiki article.</p>
<nav aria-label="Glossary sections"><ul>${ordered.map(([k, label]) => html`<li><a href="#glossary-${k}">${label} (${byKind.get(k).length})</a></li>`)}</ul></nav>
${ordered.map(([k, label]) => html`<section><h2 id="glossary-${k}">${label}</h2><dl>${byKind.get(k).map((term) => html`<dt><a href="${term.url}">${term.label}</a></dt>${term.summary ? html`<dd>${term.summary}${term.site ? html` <span class="muted">(${term.site})</span>` : ''}</dd>` : (term.site ? html`<dd class="muted">${term.site}</dd>` : '')}${term.aliases.length ? html`<dd class="muted">Also called: ${term.aliases.join(', ')}</dd>` : ''}`)}</dl></section>`)}
`);
}

function recentPage({ items, viewCounts = null }) {
    return html`<section><h1>Recent changes</h1>
<p>Public pages by the time their current revision was published. <a href="/feed.atom">Atom</a> · <a href="/feed.json">JSON Feed</a></p>
${items.length ? html`<ol class="wk-recent">${items.map((r) => html`<li${viewAttrs(r.space, r.page, viewCounts)}><a href="${wpath(r.space, r.page)}">${r.page.title}</a><span class="wk-recent-meta">revision ${String(r.page.published_revision)} · ${r.space.name} · ${t(r.page.revision_published_at)}${viewPlace(r.space, r.page)}</span></li>`)}</ol>` : html`<p class="wk-muted">Nothing published yet.</p>`}
</section>`;
}

/**
 * The page a person who is not on the list sees (design 2026-11-06): the audience, never the title,
 * the text, the pictures or the history. OVShare.gate offers "Ask for access" when signed in.
 */
function sharedGateBody({ id, signedInAs = null, signInUrl = '/auth/login' }) {
    return html`<section class="wk-message">
<h1>A page on OpenVibe.Wiki</h1>
<p>This is shared with specific people.</p>
<div id="share-gate" data-ov-share-gate data-kind="page" data-id="${String(id)}" data-signed-in-as="${signedInAs || ''}" data-sign-in-url="${signInUrl}">
<p>This page is shared with specific people on OpenVibe.Wiki.</p>
<p><a class="wk-button" href="${signInUrl}">Sign in</a></p>
</div>
<link rel="stylesheet" href="${ovServe.url('ov-share.css')}">
<script src="${ovServe.url('ov-share.js')}" defer></script>
</section>`;
}

function signInPage({ next, message }) {
    return html`<section><h1>Sign in</h1><p>${message}</p><p><a class="wk-button" href="/auth/login?next=${e(next || '/')}">Sign in with OpenVibe</a></p></section>`;
}

module.exports = {
    vibePage, vibeProgress, vibeForm, vibeNext,
    vipGateBody, sharedGateBody,
    home, homeJsonLd, spacePage, articlePage, relatedPlace, historyPage, sourcesPage, diffPage, editPage, formValuesFromRevision, newSpacePage,
    spaceSettingsPage, importPage, pageSettingsPage, revertPage, confirmPublishPage, proposalsPage, searchPage, recentPage,
    signInPage, errorBody, glossaryPage, wpath, VIS_LABEL,
};
