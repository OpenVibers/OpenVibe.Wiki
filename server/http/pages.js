'use strict';
/**
 * Server-rendered pages. Everything a reader or an editor does works with plain links and HTML
 * form posts; the shared navbar is progressive enhancement.
 *
 *   GET  /                              spaces + recently published
 *   GET|POST /vibe                      "vibe a wiki": any topic → a generated wiki (server/wiki/vibe.js)
 *   GET  /vibe/:id, /vibe/:id.json      its progress (live with JavaScript; refreshes itself without)
 *   GET  /recent, /search?q=
 *   GET|POST /new-space
 *   GET  /s/:space                      the page tree
 *   GET|POST /s/:space/new              new page (?title= prefill, from a red link)
 *   GET|POST /s/:space/settings         owner: settings, roles, delete
 *   GET|POST /s/:space/import           owner: import a JSON bundle of pages (all or nothing)
 *   GET  /s/:space/proposals            editors: AI proposals to review;  POST /proposals/:id
 *   GET  /w/:space/:slug                the article (?rev=N for an old revision)
 *   GET  /w/:space/:slug.json           the same data as JSON (same visibility rules)
 *   GET  /w/:space/:slug/history        every revision; /compare?a&b → /diff/:a/:b
 *   GET  /w/:space/:slug/sources        citation inspector (?rev=N; default the published revision)
 *   GET  /w/:space/:slug/diff/:a/:b     word (default) or ?mode=line diff
 *   GET|POST /w/:space/:slug/edit       edit form (preview / save / save and publish)
 *   GET|POST /w/:space/:slug/revert     revert as a new revision
 *   GET  /w/:space/:slug/publish?rev=   confirm publishing an older revision
 *   GET|POST /w/:space/:slug/settings   publish, schedule, unpublish, move, media, visibility, delete
 *   POST /w/:space/:slug/watch, /discuss, /review (a person reviews an AI-assisted revision)
 *
 * Caching: an anonymous view of a public, published page is `public, max-age=60`; everything
 * else (signed-in views, members/private pages, editing surfaces, errors) is `private, no-store`.
 * A page a visitor may not read answers 404 (not 403), so its existence does not leak.
 */
const express = require('express');
const ovServe = require('openvibe-shared/serve');
const cache = require('openvibe-shared/cache-policy');
const seo = require('openvibe-publishing/seo');
const ssr = require('openvibe-publishing/ssr');
const { renderPage, AI_SUMMARY, asset } = require('../render/layout');
const views = require('../render/views');
const { viewKey } = require('../page-views');
const { countable } = require('../wiki/access');
const { createTermsLinker } = require('../terms-linker');
const blockRender = require('../render/blocks');
const { foldBlock } = require('../render/short');
const frame = require('openvibe-shared/frame');
const showcase = require('openvibe-shared/showcase');
const content = require('../wiki/content');
const { actorMiddleware, resolveCitations, resolveBundleCitations, citationsFromForm } = require('./common');
const importer = require('../wiki/import');
const { createFrameGroups } = require('./frame-groups');
const { createTermsClient } = require('../wiki/terms');
const sharedSeo = require('openvibe-shared/seo');

// A Community thread page answers only at an unguessable id (OpenVibe.Community comments/routes.js: GET /c/:accessId,
// cth_… or a paste's thr_…); a numeric row id there is 404, so no link is printed for one.
const COMMUNITY_THREAD_ID_RE = /^(?:cth_[A-Za-z0-9_-]{22}|thr_[0-9A-HJKMNP-TV-Z]{26})$/;

// What the home says in search results and share cards (≤ 160 characters).
const HOME_DESCRIPTION = AI_SUMMARY;

function createPages({ svc, viewers, platform, config, log = console, limits, vibes = null, sharing = null, names = null, frameGroups = createFrameGroups({ url: config.frameUrl }), pageViews = null }) {
    // The registry of terms every published article links through (server/terms-linker.js).
    const termsLinker = createTermsLinker({ baseUrl: config.termsUrl || config.networkUrl });
    const router = express.Router();
    const form = express.urlencoded({ extended: false, limit: '600kb' });
    router.use(actorMiddleware(viewers, { services: false }));
    // Per-actor limits on the editing forms (http/actor-limits.js): each form shares its budget with the
    // API route that does the same thing, counted before the form body is read. Reading pages is left
    // to the per-address limits.
    const B = (name) => limits.budget(name);

    // VIP (WS-K task 8): before any handler's synchronous access check, ask VIP about the space and page this
    // URL names (and a space's VIP-only pages, for its tree). The JSON export is sensitive: VIP asks Billing.
    router.param('space', (req, res, next, ref) => {
        (async () => {
            const space = await svc.findSpace(ref);
            if (!space || space.deleted_at || !req.actor || !req.actor.subject) return;
            const page = req.params.slug ? await svc.findPage(space.id, req.params.slug) : null;
            const pairs = [{ space }, ...(page ? [{ space, page }] : (await svc.vipPagesOf(space.id)).map((p) => ({ space, page: p })))];
            await svc.access.prepareVip(req.actor, pairs, { sensitive: /\.json$/.test(req.path) });
        })().then(() => next(), next);
    });

    const origin = new URL(config.baseUrl).origin;
    // Cross-site form posts are refused (the session cookie is SameSite=Lax as well).
    router.use((req, res, next) => {
        if (req.method !== 'POST') return next();
        const o = req.get('origin');
        if (o && o !== origin && o !== 'null') return res.status(403).type('text/plain').set('Cache-Control', cache.htmlHeaders({ private: true })).send('Cross-site form posts are not accepted.');
        next();
    });

    // Where a public page below the home sits (the owner, 12-27: pages say what they belong to), as its BreadcrumbList.
    // The trail a reader sees is drawn by the view (views.js crumbs()). The last crumb is the page itself.
    const trailLd = (crumbs, canonical) => seo.structuredData.breadcrumbs(crumbs.map((c) => ({ name: c.name, url: c.url ? `${config.baseUrl}${c.url}` : canonical })));

    const send = (req, res, status, body, o = {}) => {
        const cacheable = o.cache === 'public' && req.actor.kind === 'anonymous' && status === 200;
        const path = o.path || req.path;
        const canonical = `${config.baseUrl}${path}`;
        const hasTwin = status === 200 && require('../agent-pages').TWIN_PATH_RE.test(path) && !(o.robots && /noindex/i.test(o.robots));
        res.status(status).set('Cache-Control', cacheable ? cache.htmlHeaders({ maxAge: 60 }) : cache.htmlHeaders({ private: true })).set('Vary', 'Cookie, Authorization, Accept');
        // The page's Markdown twin and the site's llms.txt (openvibe-shared/agent-layer).
        if (hasTwin) res.set('Link', require('openvibe-shared/agent-layer').linkHeaderTags(canonical, `${config.baseUrl}/llms.txt`).header);
        res.type('html').send(renderPage({ config, actor: req.actor, path, ...o, body }));
    };
    /** The public numbers of a list's countable pages (wiki/access.js countable), or none: Media down shows no number, never 0. */
    const listViews = async (items) => {
        const pages = (items || []).filter((x) => x && countable(x.space, x.page)).map((x) => x.page);
        if (!pages.length || !pageViews || typeof pageViews.listViews !== 'function') return new Map();
        return await pageViews.listViews(pages).catch(() => new Map());
    };
    const errorPage = (req, res, status, title, message) => send(req, res, status, views.errorBody({ status, title, message }), { title, robots: 'noindex, nofollow', styles: ['kit.css'] });
    const notFound = (req, res) => errorPage(req, res, 404, 'Page not found', 'Nothing lives at that address, or it is not visible to you.');
    const gone = (req, res) => errorPage(req, res, 410, 'Gone', 'This page was deleted. Its history is kept, but it is no longer published.');
    // VIP (WS-K task 8): the join prompt for a VIP wiki or page the viewer is not admitted to (403, never cached).
    const vipGate = (req, res, space, page) => {
        const r = svc.access.vipRefusal(space, page, req.actor);
        if (!r) return false;
        send(req, res, 403, views.vipGateBody({ title: page ? page.title : space.name, spaceName: space.name, joinUrl: r.joinUrl, signedIn: !!req.actor.subject, signInUrl: `/auth/login?next=${encodeURIComponent(req.originalUrl)}` }), { title: 'For VIP members', robots: 'noindex, nofollow' });
        return true;
    };
    const needSignIn = (req, res, message, next = req.originalUrl) => send(req, res, 401, views.signInPage({ next, message }), { title: 'Sign in', robots: 'noindex, nofollow' });
    const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch((err) => {
        if (err && err.status && err.status < 500) return errorPage(req, res, err.status, 'That did not work', err.message);
        next(err);
    });

    /** Resolve :space/:slug; follows history-aware redirects (301) and reports deleted pages (410). */
    async function locate(req, res, suffix = '') {
        const space = await svc.findSpace(req.params.space);
        const page = space && !space.deleted_at ? await svc.findPage(space.id, req.params.slug) : null;
        if (page && page.state === 'deleted') { gone(req, res); return null; }
        if (!page) {
            const r = await svc.resolveRedirect(`/w/${req.params.space}/${req.params.slug}`);
            if (r && r.status === 301) { res.set('Cache-Control', cache.htmlHeaders({ maxAge: 300 })).redirect(301, r.location + suffix + (req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '')); return null; }
            if ((r && r.status === 410) || (space && space.deleted_at)) { gone(req, res); return null; }
            notFound(req, res);
            return null;
        }
        if (!svc.access.canReadPage(space, page, req.actor)) {
            // A share row can open this one page for a signed-in person: a member of its people list, or the
            // link when the space itself is public. A public row never widens a private space.
            const row = sharing ? await sharing.shareOf(page.id).catch(() => null) : null;
            // An Everyone draft opens by its address in a public space; a link or people draft needs a signed-in
            // person; a public row never widens a private space.
            const publicDraft = Boolean(row && (row.audience === 'public' || row.audience === 'link') && page.state !== 'published' && svc.access.canReadSpace(space, req.actor));
            const narrowed = Boolean(row && req.actor && req.actor.subject && (row.audience === 'people'
                || (row.audience === 'link' && svc.access.canReadSpace(space, req.actor))));
            const allowed = Boolean((publicDraft || narrowed) && await sharing.canView(req.actor, page.id).catch(() => false));
            if (allowed) {
                try {
                    if (!req.actor.wikiShares) Object.defineProperty(req.actor, 'wikiShares', { value: new Set(), writable: true, configurable: true });
                    req.actor.wikiShares.add(page.id);
                } catch {
                    // The anonymous actor is frozen: a copy carries the grant for the rest of this request.
                    req.actor = { ...req.actor, wikiShares: new Set([page.id]) };
                }
                return { space, page };
            }
            // A page shared with specific people answers with the gate, never its title, text or history.
            const s = sharing ? await sharing.shareOf(page.id).catch(() => null) : null;
            if (s && s.audience === 'people' && !vipGate(req, res, space, page)) {
                send(req, res, 404, views.sharedGateBody({ id: page.id, signedInAs: req.actor && req.actor.user && req.actor.user.username ? req.actor.user.username : null,
                    signInUrl: `/auth/login?next=${encodeURIComponent(req.originalUrl)}` }), { title: 'A page on OpenVibe.Wiki', robots: 'noindex, nofollow' });
                return null;
            }
            if (page.state !== 'published' || !vipGate(req, res, space, page)) notFound(req, res);
            return null;
        }
        return { space, page };
    }

    async function locateSpace(req, res) {
        const space = await svc.findSpace(req.params.space);
        if (!space || space.deleted_at) {
            const r = await svc.resolveRedirect(`/s/${req.params.space}`);
            if (r && r.status === 301) { res.redirect(301, r.location + req.path.replace(/^\/s\/[^/]+/, '')); return null; }
            if ((r && r.status === 410) || (space && space.deleted_at)) { gone(req, res); return null; }
            notFound(req, res);
            return null;
        }
        if (!svc.access.canReadSpace(space, req.actor)) { if (!vipGate(req, res, space, null)) notFound(req, res); return null; }
        return space;
    }

    // ── Home, recent, search ─────────────────────────────────
    router.get('/', wrap(async (req, res) => {
        if (req.actor.subject) await svc.access.prepareVip(req.actor, (await svc.vipSpaces()).map((space) => ({ space })));   // VIP spaces the viewer may see
        const [spaces, recent, stats, linked, groups, generated] = await Promise.all([svc.listSpaces(req.actor), svc.recentChanges(8), svc.homeStats(), svc.mostLinked(6), frameGroups.get(), vibes ? vibes.recent(6).catch(() => []) : []]);
        // The official wikis' shelves: what is inside them, on the front page (only public spaces: the home is cached).
        const shelves = new Map(await Promise.all(spaces.filter((s) => s.kind === 'official' && s.visibility === 'public').slice(0, 3)
            .map(async (s) => [s.id, await svc.shelf(s, req.actor, 60)])));
        // The site's one-line AI summary: the shell turns it into the ai-summary meta and the home's
        // WebPage JSON-LD (openvibe-publishing/layout v1.3.0 forwards `summary`).
        // The rules that show the picked block of each pick block: one per block, written for this page.
        const rules = [];
        const viewCounts = await listViews([...recent, ...linked, ...[...shelves].flatMap(([id, shelf]) => (shelf ? [...(shelf.root ? [shelf.root] : []), ...shelf.pages].map((x) => ({ space: spaces.find((s) => s.id === id), page: x.page })) : []))]);
        const body = views.home({ spaces, recent, shelves, stats, linked, groups, generated, actor: req.actor, rules, viewCounts })
            // The shipped list is a part a reader rarely needs: a fold on a phone, the section it was where there is room.
            + foldBlock({ id: 'shipped', drawn: true, head: '<h2 id="wk-shipped-h">Recently shipped on OpenVibe.Wiki</h2>', html: frame.shipped({ service: 'wiki', title: 'Recently shipped on OpenVibe.Wiki' }) });
        send(req, res, 200, body, {
            robots: 'index, follow', cache: 'public', active: 'home', path: '/', styles: [showcase.STYLESHEET], fold: true,
            summary: AI_SUMMARY, description: HOME_DESCRIPTION,
            head: rules.length ? `<style>@supports selector(:has(*)){@media (max-width:640px){${rules.join('')}}</style>` : '',
            jsonLd: views.homeJsonLd({ shelves, spaces: spaces.filter((s) => s.kind === 'official' && s.visibility === 'public'), baseUrl: config.baseUrl }),
        });
    }));
    // What shipped on OpenVibe.Wiki: the shared update log every OpenVibe site has.
    // ── Vibe a wiki ──────────────────────────────────────────
    const VIBE_STYLES = [showcase.STYLESHEET];
    const VIBE_HEAD = `<link rel="stylesheet" href="${asset('css/vibe.css')}">`;
    const VIBE_DESCRIPTION = 'Name any topic and OpenVibe researches it across the web, then writes you a whole wiki: pages, pictures and the sources behind every claim.';
    const vibeCtx = async (req) => ({
        mine: vibes && req.actor.subject ? await vibes.mine(req.actor, 10).catch(() => []) : [],
        recent: vibes ? await vibes.recent(12).catch(() => []) : [],
        perPersonDay: (config.vibe && config.vibe.perPersonDay) || 3,
    });
    router.get('/vibe', wrap(async (req, res) => {
        const topic = typeof req.query.topic === 'string' ? req.query.topic.slice(0, 120) : '';
        send(req, res, 200, views.vibePage({ actor: req.actor, topic, ...await vibeCtx(req) }), {
            title: 'Vibe a wiki: any topic, a whole wiki with sources', description: VIBE_DESCRIPTION, robots: topic ? 'noindex, follow' : 'index, follow',
            cache: topic ? null : 'public', path: '/vibe', active: 'vibe', styles: VIBE_STYLES, head: VIBE_HEAD,
            jsonLd: topic ? null : trailLd([{ name: 'Wiki', url: '/' }, { name: 'Vibe a wiki' }], `${config.baseUrl}/vibe`),
        });
    }));
    router.post('/vibe', B('wiki.vibe.create'), form, wrap(async (req, res) => {
        if (!req.actor.subject) return needSignIn(req, res, 'Sign in with your OpenVibe account to vibe a wiki.', views.vibeNext(req.body && req.body.topic));
        const b = req.body || {};
        try {
            if (!vibes) throw Object.assign(new Error('Generated wikis are not available here'), { status: 503 });
            const { vibe } = await vibes.start({ topic: b.topic, size: b.size || 'standard', visibility: b.visibility || 'public' }, req.actor);
            res.redirect(303, `/vibe/${vibe.id}`);
        } catch (err) {
            if (!err || !err.status || err.status >= 500 && err.status !== 503) throw err;
            send(req, res, err.status, views.vibePage({ actor: req.actor, topic: String(b.topic || '').slice(0, 120), error: err.message, ...await vibeCtx(req) }), { title: 'Vibe a wiki', robots: 'noindex, nofollow', path: '/vibe', active: 'vibe', styles: VIBE_STYLES, head: VIBE_HEAD });
        }
    }));
    router.get('/vibe/:vibe', wrap(async (req, res) => {
        const json = /\.json$/.test(req.params.vibe);
        const id = json ? req.params.vibe.slice(0, -5) : req.params.vibe;
        const v = vibes ? await vibes.get(id, req.actor) : null;
        if (json) return res.status(v ? 200 : 404).set('Cache-Control', cache.htmlHeaders({ private: true })).json(v || { error: 'not_found' });
        if (!v) return notFound(req, res);
        send(req, res, 200, views.vibeProgress({ vibe: v }), { title: v.status === 'done' ? `A wiki about ${v.topic}` : `Vibing a wiki about ${v.topic}`, robots: 'noindex, nofollow', path: `/vibe/${v.id}`, active: 'vibe', styles: VIBE_STYLES, head: VIBE_HEAD });
    }));

    router.get('/updates', (req, res) => {
        const crumbs = [{ name: 'Wiki', url: '/' }, { name: 'What shipped' }];
        send(req, res, 200, ssr.breadcrumbsHtml(crumbs) + frame.updatesBody({ service: 'wiki', siteName: 'OpenVibe.Wiki' }) + `<script src="${ovServe.url('shipped.js')}" defer></script>`, {
            title: 'What shipped on OpenVibe.Wiki', robots: 'index, follow', cache: 'public', path: '/updates', jsonLd: trailLd(crumbs, `${config.baseUrl}/updates`),
        });
    });
    router.get('/recent', wrap(async (req, res) => { const items = await svc.recentChanges(100); send(req, res, 200, views.recentPage({ items, viewCounts: await listViews(items) }), { title: 'Recent changes', robots: 'noindex, follow', cache: 'public', active: 'recent' }); }));
    const termsClient = createTermsClient({ networkUrl: config.networkUrl });
    router.get('/glossary', wrap(async (req, res) => {
        let data;
        try { data = await termsClient.list(); }
        catch { return errorPage(req, res, 503, 'Glossary unavailable', 'The network term registry could not be read just now. Please try again in a few minutes.'); }
        const crumbs = [{ name: 'Wiki', url: '/' }, { name: 'Glossary' }];
        const jsonLd = [sharedSeo.jsonLd.itemList('OpenVibe glossary', data.terms.slice(0, 50).map((term) => ({ name: term.label, url: term.url })), { url: `${config.baseUrl}/glossary` }), trailLd(crumbs, `${config.baseUrl}/glossary`)];
        return send(req, res, 200, views.glossaryPage({ ...data, breadcrumbs: crumbs }), { title: 'Glossary', robots: 'index, follow', cache: 'public', path: '/glossary', jsonLd });
    }));
    router.get('/search', wrap(async (req, res) => {
        const query = String(req.query.q || '').slice(0, 200);
        const results = query ? await svc.search(query, req.actor) : [];
        send(req, res, 200, views.searchPage({ query, results, viewCounts: await listViews(results) }), { title: query ? `Search: ${query}` : 'Search', robots: 'noindex, follow', query, active: 'search' });
    }));

    // ── Spaces ───────────────────────────────────────────────
    // Wikis were called spaces until 2026-10-17 (openvibe.space is another product); the addresses stay, these are aliases.
    router.get('/wikis', (req, res) => res.redirect(301, '/'));
    router.get('/new-wiki', (req, res) => res.redirect(301, '/new-space'));
    router.get('/new-space', (req, res) => {
        if (!req.actor.subject) return needSignIn(req, res, 'Sign in with your OpenVibe account to start a wiki.');
        send(req, res, 200, views.newSpacePage({ staff: req.actor.staff }), { title: 'Start a wiki', robots: 'noindex, nofollow' });
    });
    router.post('/new-space', B('wiki.space.create'), form, wrap(async (req, res) => {
        if (!req.actor.subject) return needSignIn(req, res, 'Sign in with your OpenVibe account to start a wiki.');
        const b = req.body || {};
        try {
            const space = await svc.createSpace({ name: b.name, slug: b.slug || null, description: b.description || null, visibility: b.visibility, kind: b.official === '1' && req.actor.staff ? 'official' : 'user' }, req.actor);
            res.redirect(303, `/s/${encodeURIComponent(space.slug)}`);
        } catch (err) {
            if (!err.status || err.status >= 500) throw err;
            send(req, res, err.status, views.newSpacePage({ values: b, error: err.message, staff: req.actor.staff }), { title: 'Start a wiki', robots: 'noindex, nofollow' });
        }
    }));

    router.get('/s/:space', wrap(async (req, res) => {
        const space = await locateSpace(req, res);
        if (!space) return;
        const canEdit = svc.access.canEdit(space, req.actor);
        const proposals = canEdit ? (await svc.pendingProposals(req.actor)).filter((p) => p.space_id === space.id) : [];
        const open = space.visibility === 'public';
        const tree = await svc.tree(space, req.actor);
        const rows = [];
        const walk = (nodes) => { for (const n of nodes) { rows.push({ space, page: n.page }); walk(n.children); } };
        walk(tree);
        send(req, res, 200, views.spacePage({ space, tree, canEdit, canManage: svc.access.canManage(space, req.actor), proposals, viewCounts: await listViews(rows) }), {
            title: space.name, description: space.description || `${space.name}: a wiki on OpenVibe.Wiki.`, path: svc.spacePath(space),
            robots: open ? 'index, follow' : 'noindex, nofollow', cache: open ? 'public' : null,
            jsonLd: open ? seo.structuredData.breadcrumbs([{ name: 'Wiki', url: `${config.baseUrl}/` }, { name: space.name, url: `${config.baseUrl}${svc.spacePath(space)}` }]) : null,
            styles: ['kit.css'],
        });
    }));

    function editorsOnly(req, res, space) {
        if (svc.access.canEdit(space, req.actor)) return true;
        if (!req.actor.subject) needSignIn(req, res, 'Sign in to edit. Only editors of this wiki can change it.');
        else errorPage(req, res, 403, 'Not an editor', 'Only editors of this wiki can do that. An owner of the wiki can give you a role.');
        return false;
    }

    // The wiki's other pages, for the search box's suggestions (UI note #1420): up to six, never the page being read.
    async function searchItemsFor(space, page, actor) {
        try {
            const out = [];
            const walk = (nodes) => { for (const n of nodes) { if (out.length >= 6) return; if (n.page.id !== page.id && n.page.title) out.push(n.page.title); walk(n.children); } };
            walk(await svc.tree(space, actor));
            return out;
        } catch { return []; }
    }
    async function parentsOf(space, actor) {
        const out = [];
        const walk = (nodes) => { for (const n of nodes) { out.push(n.page); walk(n.children); } };
        walk(await svc.tree(space, actor));
        return out;
    }

    router.get('/s/:space/new', wrap(async (req, res) => {
        const space = await locateSpace(req, res);
        if (!space || !editorsOnly(req, res, space)) return;
        send(req, res, 200, views.editPage({ space, values: { title: String(req.query.title || '').slice(0, 200) }, parents: await parentsOf(space, req.actor), defaultVisibility: space.default_visibility }), { title: `New page in ${space.name}`, robots: 'noindex, nofollow' });
    }));

    router.post('/s/:space/new', B('wiki.page.create'), form, wrap(async (req, res) => {
        const space = await locateSpace(req, res);
        if (!space || !editorsOnly(req, res, space)) return;
        const b = req.body || {};
        const values = { title: b.title, body: b.body, summary: b.summary, infobox: b.infobox, parent_id: b.parent_id, visibility: b.visibility, message: b.message };
        const parents = await parentsOf(space, req.actor);
        const again = (status, error, preview = null) => send(req, res, status, views.editPage({ space, values, error, preview, parents, defaultVisibility: space.default_visibility }), { title: `New page in ${space.name}`, robots: 'noindex, nofollow', blocksCss: !!preview });
        try {
            const infobox = content.parseInfoboxText(b.infobox);
            if (b.op === 'preview') return again(200, null, await svc.renderRevision(space, { content: String(b.body || '') }, req.actor));
            const cites = await resolveCitations(citationsFromForm(b), platform);
            const out = await svc.createPage(space.id, { title: b.title, body: String(b.body || ''), summary: b.summary || null, infobox, parentId: b.parent_id || null, visibility: b.visibility, citations: cites, message: b.message || null }, req.actor);
            if (b.op === 'publish') await svc.publish(out.page.id, { revision: out.revision.number }, req.actor);
            res.redirect(303, views.wpath(space, out.page));
        } catch (err) {
            if (!err.status || err.status >= 500 && err.status !== 503) throw err;
            again(err.status, err.message);
        }
    }));

    router.get('/s/:space/settings', wrap(async (req, res) => {
        const space = await locateSpace(req, res);
        if (!space) return;
        if (!svc.access.canManage(space, req.actor)) return req.actor.subject ? errorPage(req, res, 403, 'Owners only', 'Only an owner of this wiki can change its settings.') : needSignIn(req, res, 'Sign in as an owner of this wiki.');
        send(req, res, 200, views.spaceSettingsPage({ space, roles: await svc.roles(space.id, req.actor), flash: req.query.saved ? 'Saved.' : null }), { title: `Settings of ${space.name}`, robots: 'noindex, nofollow' });
    }));

    router.post('/s/:space/settings', B('wiki.space.update'), form, wrap(async (req, res) => {
        const space = await locateSpace(req, res);
        if (!space) return;
        const b = req.body || {};
        try {
            if (b.op === 'sharing') { const out = await svc.setSpaceDefault(space.id, { defaultVisibility: b.default_visibility, apply: b.apply === '1' }, req.actor); return res.redirect(303, `/s/${encodeURIComponent(space.slug)}/settings?saved=${encodeURIComponent(out.changed ? `New pages: ${out.visibility}. Applied to ${out.changed} page${out.changed === 1 ? '' : 's'}.` : `New pages: ${out.visibility}.`)}`); }
            if (b.op === 'role') await svc.setRole(space.id, String(b.subject || ''), b.role ? String(b.role) : null, req.actor);
            else if (b.op === 'delete') { if (b.confirm !== 'yes') throw new svc.WikiError(422, 'space.confirm', 'Tick the box to confirm'); await svc.deleteSpace(space.id, req.actor); return res.redirect(303, '/'); }
            else { const s = await svc.updateSpace(space.id, { name: b.name, description: b.description, visibility: b.visibility }, req.actor); return res.redirect(303, `/s/${encodeURIComponent(s.slug)}/settings?saved=1`); }
            res.redirect(303, `/s/${encodeURIComponent(space.slug)}/settings?saved=1`);
        } catch (err) {
            if (!err.status || err.status >= 500) throw err;
            if (!svc.access.canManage(space, req.actor)) return errorPage(req, res, err.status, 'Owners only', err.message);
            send(req, res, err.status, views.spaceSettingsPage({ space, roles: await svc.roles(space.id, req.actor), error: err.message }), { title: `Settings of ${space.name}`, robots: 'noindex, nofollow' });
        }
    }));

    // Import pages into a wiki (owners): the same JSON bundle as POST /api/v1/spaces/:space/import,
    // pasted into a form; the options come from the form's controls.
    const importForm = express.urlencoded({ extended: false, limit: '6mb' });
    function ownersOnly(req, res, space) {
        if (svc.access.canManage(space, req.actor)) return true;
        if (!req.actor.subject) needSignIn(req, res, 'Sign in as an owner of this wiki to import pages.');
        else errorPage(req, res, 403, 'Owners only', 'Only an owner of this wiki imports pages into it.');
        return false;
    }
    router.get('/s/:space/import', wrap(async (req, res) => {
        const space = await locateSpace(req, res);
        if (!space || !ownersOnly(req, res, space)) return;
        send(req, res, 200, views.importPage({ space, values: {} }), { title: `Import pages into ${space.name}`, robots: 'noindex, nofollow' });
    }));
    router.post('/s/:space/import', B('wiki.page.import'), importForm, wrap(async (req, res) => {
        const space = await locateSpace(req, res);
        if (!space || !ownersOnly(req, res, space)) return;
        const b = req.body || {};
        const values = { bundle: String(b.bundle || ''), publish: b.publish === '1', on_existing: b.on_existing, source: b.source, ai_assisted: b.ai_assisted === '1' };
        const again = (status, error, result = null) => send(req, res, status, views.importPage({ space, values, error, result }), { title: `Import pages into ${space.name}`, robots: 'noindex, nofollow' });
        try {
            const parsed = importer.parseBundleText(values.bundle);
            const input = Array.isArray(parsed) ? { pages: parsed } : { ...parsed };
            Object.assign(input, { publish: values.publish, on_existing: values.on_existing || 'fail', source: values.source || input.source || null, ai_assisted: values.ai_assisted });
            const { bundle } = await svc.prepareImport(space.id, input, req.actor);
            await resolveBundleCitations(bundle, platform);
            const out = await svc.importPages(space.id, bundle, req.actor);
            again(200, null, out);
        } catch (err) {
            if (!err.status || (err.status >= 500 && err.status !== 503)) throw err;
            again(err.status, err.message);
        }
    }));

    router.get('/s/:space/proposals', wrap(async (req, res) => {
        const space = await locateSpace(req, res);
        if (!space || !editorsOnly(req, res, space)) return;
        const items = [];
        for (const proposal of (await svc.pendingProposals(req.actor)).filter((p) => p.space_id === space.id)) items.push({ proposal, page: await svc.pageById(proposal.page_id) });
        send(req, res, 200, views.proposalsPage({ space, items }), { title: `AI proposals in ${space.name}`, robots: 'noindex, nofollow' });
    }));

    router.post('/proposals/:id', B('wiki.revision.publish'), form, wrap(async (req, res) => {
        if (!req.actor.subject) return needSignIn(req, res, 'Sign in to review proposals.');
        const p = await svc.getProposal(req.params.id);
        if (!p) return notFound(req, res);
        await svc.reviewProposal(p.id, { decision: (req.body || {}).decision, publish: true }, req.actor);
        const space = await svc.spaceById(p.space_id);
        res.redirect(303, `/s/${encodeURIComponent(space.slug)}/proposals`);
    }));

    // ── Articles ─────────────────────────────────────────────
    async function discussionFor(space, page, actor, ip) {
        if (page.state !== 'published' || svc.access.effectiveVisibility(space, page) !== 'public') return { state: 'not_public' };
        if (!platform.community.configured) return { state: 'unavailable', reason: 'OpenVibe.Community is not configured on this server' };
        try {
            const threadId = await svc.discussionThread(space, page, platform.community);
            const data = await platform.community.getThread(threadId, { subject: actor.subject, ip });
            return { state: 'ok', threadId, thread: data.thread, comments: data.comments || [] };
        } catch (err) {
            return { state: 'unavailable', reason: err.code === 'thread.not_found' ? 'the thread was removed' : null };
        }
    }

    function articleData(v, space, page) {
        return {
            id: page.id, space: space.slug, slug: page.slug, url: svc.pageUrl(space, page), state: page.state, visibility: svc.access.effectiveVisibility(space, page),
            revision: v.revision.number, title: v.revision.fields.title, summary: v.revision.fields.summary || null, body_markdown: v.revision.content, blocks: blockRender.bodyBlocks(v.revision.content),
            published_at: page.published_at ? new Date(page.published_at).toISOString() : null,
            revision_published_at: page.revision_published_at ? new Date(page.revision_published_at).toISOString() : null,
            revision_created_at: v.revision.createdAt,
            authorship: v.authorship ? {
                mode: v.authorship.mode, workflow: v.authorship.workflow || null,
                reviewed: Boolean(v.labels && v.labels.length),
                labels: v.labels || [],
                reviews: {
                    person: v.reviews && v.reviews.person ? { decision: v.reviews.person.decision, at: v.reviews.person.reviewedAt } : null,
                    ai_editor: v.reviews && v.reviews.ai_editor ? { decision: v.reviews.ai_editor.decision, at: v.reviews.ai_editor.reviewedAt } : null,
                },
            } : null,
            infobox: v.infobox,
            citations: v.citations.map((c) => ({ url: c.url, title: c.title, source_item_id: c.sourceItemId, retrieved_at: c.retrievedAt, quote: c.quote ? c.quote.text : null, license_note: c.licenseNote })),
            attachments: v.attachments.map((a) => ({ media_id: a.mediaId, state: a.state, broken_reason: a.brokenReason, alt: a.alt, caption: a.caption })),
            links: v.links.map((l) => ({ space: l.target_space, slug: l.target_slug })),
            indexability: { indexable: v.decision.indexable, reasons: v.decision.codes },
        };
    }

    router.get(/^\/og\/([^/]+)\/([^/.]+)\.svg$/, wrap(async (req, res) => {
        const space = await svc.findSpace(req.params[0]);
        const page = space && !space.deleted_at ? await svc.findPage(space.id, req.params[1]) : null;
        if (!page || page.state !== 'published' || !svc.access.canReadPage(space, page, {})) return notFound(req, res);
        let share = null;
        if (sharing) { try { share = await sharing.shareOf(page.id); } catch { return notFound(req, res); } }
        if (share && share.audience !== 'public') return notFound(req, res);
        const title = page.title || String(req.params[1] || '').replace(/-/g, ' ');
        const xml = (v) => String(v).replace(/[&<>\"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '\"': '&quot;' }[c]));
        res.type('image/svg+xml').set('Cache-Control', 'private, no-store').send(`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630"><rect width="1200" height="630" fill="#0b1220"/><text x="72" y="120" fill="#93c5fd" font-family="system-ui,sans-serif" font-size="38" font-weight="700">OpenVibe.Wiki</text><text x="72" y="300" fill="#fff" font-family="system-ui,sans-serif" font-size="64" font-weight="800">${xml(title)}</text><text x="72" y="560" fill="#94a3b8" font-family="system-ui,sans-serif" font-size="30">openvibe.wiki</text></svg>`);
    }));

    router.get('/w/:space/:slug', wrap(async (req, res) => {
        const json = /\.json$/.test(req.params.slug);
        if (json) req.params.slug = req.params.slug.slice(0, -5);
        const found = await locate(req, res, json ? '.json' : '');
        if (!found) return;
        const { space, page } = found;
        const rev = req.query.rev != null ? Number(req.query.rev) : undefined;
        if (rev !== undefined && !Number.isInteger(rev)) return notFound(req, res);
        let v;
        try { v = await svc.view(space, page, req.actor, { revision: rev }); } catch (err) { if (err.status === 404) return notFound(req, res); throw err; }
        const open = page.state === 'published' && svc.access.effectiveVisibility(space, page) === 'public';
        const publicCache = open && v.isPublishedRevision ? 'public' : null;
        if (json) {
            res.status(200).set('Cache-Control', publicCache && req.actor.kind === 'anonymous' ? cache.htmlHeaders({ maxAge: 60 }) : cache.htmlHeaders({ private: true })).set('Vary', 'Cookie, Authorization')
                .set('X-Robots-Tag', v.isPublishedRevision ? seo.xRobotsTag(v.decision) : 'noindex, nofollow').json(articleData(v, space, page));
            return;
        }
        // Infobox values of type page link to that page: resolved before the (synchronous) view renders.
        const infoboxLinks = new Map();
        const infoboxTargets = new Map();
        for (const x of v.infobox) {
            if (x.type !== 'page' || infoboxTargets.has(x.value)) continue;
            infoboxTargets.set(x.value, content.parseTarget(x.value, space.slug) || { space: space.slug, slug: '-', title: x.value });
        }
        await Promise.all([...infoboxTargets].map(async ([value, target]) => infoboxLinks.set(value, await svc.resolveLink(target, req.actor))));
        const [bodyHtml, discussion, pv] = await Promise.all([
            svc.renderRevision(space, v.revision, req.actor),
            v.isPublishedRevision ? await discussionFor(space, page, req.actor, req.ip) : { state: 'not_public' },
            countable(space, page) && v.isPublishedRevision && pageViews   // the one rule the lists use too
                ? pageViews.decorate(page, space, req.actor && req.actor.subject).catch(() => null)
                : null,
        ]);
        const url = svc.pageUrl(space, page);
        // Registry terms link in the published body of a page the public can see, and nowhere else:
        // a page in a restricted space, a restricted page and a page somebody was given access to
        // read exactly as they were written, for the person who may read them. The registry names
        // are not published by rewording a page the public cannot see.
        const articleHtml = (open && v.isPublishedRevision) ? await termsLinker.linkArticleBody(bodyHtml, { self: url }) : bodyHtml;
        const crumbsLd = [{ name: 'Wiki', url: `${config.baseUrl}/` }, { name: space.name, url: `${config.baseUrl}${svc.spacePath(space)}` }, { name: v.revision.fields.title, url }];
        // The gate decides robots for the published revision; any other revision is noindex.
        const decision = v.isPublishedRevision ? v.decision : { ...v.decision, indexable: false, robots: 'noindex, nofollow', canonical: url };
        const description = v.revision.fields.summary || blockRender.bodyText(v.revision.content).slice(0, 160);
        const jsonLd = open && v.isPublishedRevision ? [
            seo.structuredData.article({
                headline: v.revision.fields.title, url, description,
                datePublished: page.published_at, dateModified: page.revision_published_at,
                citations: v.citations, wordCount: ssr.wordCount(blockRender.bodyText(v.revision.content)),
            }),
            seo.structuredData.breadcrumbs(crumbsLd),
        ].filter(Boolean) : null;
        const shareMedia = v.attachments.find((a) => a.mediaId && !a.brokenReason);
        if (open && v.isPublishedRevision && pageViews && typeof pageViews.noteBotView === 'function') pageViews.noteBotView(req, page);
        // What else OpenVibe has on the page's subject (server/integrations/related.js): rows the public Search Fabric
        // answers for the title, printed in the HTML so a crawler reads them too. Kept by title, so an answer waits for
        // the Search Fabric at most briefly, once per title; without them the view keeps the place the browser fills.
        // Only a published page everyone may read: a private title never goes to a search.
        const relatedRows = open && v.isPublishedRevision && platform.related ? await platform.related.rows(v.revision.fields.title) : null;
        const elsewhere = relatedRows ? platform.related.render(relatedRows, { title: v.revision.fields.title, css: ovServe.url('ov-related.css') }) : '';
        // The page's discussion is a thread on OpenVibe.Community: link to its own page there, beside the comments shown
        // here, by the id Community opens it at (never a hidden thread, never a numeric id Community answers 404 for).
        const thread = discussion && discussion.state === 'ok' && discussion.thread && discussion.thread.visibility !== 'hidden' ? discussion.thread : null;
        const threadAccessId = thread ? [thread.id, thread.access_id, discussion.threadId].map((x) => String(x == null ? '' : x)).find((x) => COMMUNITY_THREAD_ID_RE.test(x)) : null;
        const threadUrl = threadAccessId ? `${config.communityUrl}/c/${threadAccessId}` : null;
        send(req, res, 200, views.articlePage(v, { html: articleHtml, discussion, actor: req.actor, mediaUrl: (id) => platform.media.publicUrl(id), resolve: (title) => infoboxLinks.get(title) || { href: null, exists: false }, flash: req.query.saved ? 'Saved.' : null, shareUrl: url, shareText: description, shareImage: shareMedia ? platform.media.publicUrl(shareMedia.mediaId) : null, pageViews: pv, threadUrl, elsewhere }), {
            decision, title: v.revision.fields.title, description, ogType: 'article', jsonLd, path: svc.pagePath(space, page), cache: publicCache, styles: ['kit.css'], blocksCss: true, viewOpen: pv ? viewKey(page) : null, viewReal: !!(pv && pv.real),
            ogImage: shareMedia ? platform.media.publicUrl(shareMedia.mediaId) : `${config.baseUrl}/og/${encodeURIComponent(space.slug)}/${encodeURIComponent(page.slug)}.svg`, imageAlt: shareMedia ? (shareMedia.alt || shareMedia.title || v.revision.fields.title) : null,
            searchItems: await searchItemsFor(space, page, req.actor),
        });
    }));

    router.get('/w/:space/:slug/history', wrap(async (req, res) => {
        const found = await locate(req, res, '/history');
        if (!found) return;
        const { space, page } = found;
        const list = await svc.history(page, { limit: 500, actor: req.actor });
        // Who saved each revision, by public name (12-10, plan 10.2: the history showed raw usr_ ids).
        const who = names ? await names.lookup(list.map((r) => r.author)) : new Map();
        send(req, res, 200, views.historyPage({ space, page, list, who, canEdit: svc.access.canEdit(space, req.actor) }), {
            title: `History of ${page.title}`, robots: 'noindex, follow', cache: page.state === 'published' && svc.access.effectiveVisibility(space, page) === 'public' ? 'public' : null,
        });
    }));

    // The citation inspector: one revision's sources (?rev=N; the published one by default), with the
    // same read rules as the article.
    router.get('/w/:space/:slug/sources', wrap(async (req, res) => {
        const found = await locate(req, res, '/sources');
        if (!found) return;
        const { space, page } = found;
        const rev = req.query.rev != null ? Number(req.query.rev) : undefined;
        if (rev !== undefined && !Number.isInteger(rev)) return notFound(req, res);
        let inspected;
        try { inspected = await svc.citationInspector(space, page, req.actor, { revision: rev }); } catch (err) { if (err.status === 404) return notFound(req, res); throw err; }
        send(req, res, 200, views.sourcesPage({ space, page, ...inspected }), {
            title: `Sources of ${inspected.view.revision.fields.title || page.title}`, robots: 'noindex, follow',
            cache: page.state === 'published' && svc.access.effectiveVisibility(space, page) === 'public' ? 'public' : null,
        });
    }));

    router.get('/w/:space/:slug/compare', wrap(async (req, res) => {
        const found = await locate(req, res);
        if (!found) return;
        const a = Number(req.query.a), b = Number(req.query.b);
        if (!Number.isInteger(a) || !Number.isInteger(b)) return errorPage(req, res, 400, 'Pick two revisions', 'Choose a "from" and a "to" revision to compare.');
        res.redirect(303, `${views.wpath(found.space, found.page)}/diff/${Math.min(a, b)}/${Math.max(a, b)}`);
    }));

    router.get('/w/:space/:slug/diff/:a/:b', wrap(async (req, res) => {
        const found = await locate(req, res, `/diff/${req.params.a}/${req.params.b}`);
        if (!found) return;
        const { space, page } = found;
        let diff;
        try { diff = await svc.diff(page, req.params.a, req.params.b, { mode: req.query.mode, actor: req.actor }); } catch (err) { if (err.status === 404 || err.status === 422) return notFound(req, res); throw err; }
        send(req, res, 200, views.diffPage({ space, page, diff }), {
            title: `Changes to ${page.title}`, robots: 'noindex, nofollow', cache: page.state === 'published' && svc.access.effectiveVisibility(space, page) === 'public' ? 'public' : null,
        });
    }));

    // Editing a missing page (a red link) opens the new-page form with the title filled in.
    async function editTarget(req, res) {
        const space = await svc.findSpace(req.params.space);
        if (space && !space.deleted_at && svc.access.canReadSpace(space, req.actor) && !await svc.findPage(space.id, req.params.slug) && !await svc.resolveRedirect(`/w/${req.params.space}/${req.params.slug}`)) {
            res.redirect(303, `/s/${encodeURIComponent(space.slug)}/new?title=${encodeURIComponent(String(req.query.title || req.params.slug))}`);
            return null;
        }
        return await locate(req, res, '/edit');
    }

    router.get('/w/:space/:slug/edit', wrap(async (req, res) => {
        const found = await editTarget(req, res);
        if (!found) return;
        const { space, page } = found;
        if (!editorsOnly(req, res, space)) return;
        // Start from the newest revision that is not an unapproved AI proposal; concurrency is
        // still checked against the head.
        const list = await svc.history(page, { limit: 500 });
        const headNumber = list[0].number;
        const start = list.find((r) => !r.proposal || r.proposal.status === 'approved') || list[0];
        const from = await svc.view(space, page, req.actor, { revision: start.number });
        const note = start.number !== headNumber ? `The newest revision (${headNumber}) is an AI proposal that has not been approved; this form starts from revision ${start.number}.` : null;
        send(req, res, 200, views.editPage({ space, page, values: views.formValuesFromRevision(from.revision, page), citations: from.citations, baseRevision: start.number, expectedRevision: headNumber, error: note }), { title: `Editing ${page.title}`, robots: 'noindex, nofollow' });
    }));

    router.post('/w/:space/:slug/edit', B('wiki.page.edit'), form, wrap(async (req, res) => {
        const found = await locate(req, res, '/edit');
        if (!found) return;
        const { space, page } = found;
        if (!editorsOnly(req, res, space)) return;
        const b = req.body || {};
        const expected = Number(b.expected_revision);
        const base = Number(b.base_revision) || expected;
        const keep = [].concat(b.keep_citation || []).map(String);
        let baseView = null;
        try { baseView = Number.isInteger(base) && base > 0 ? await svc.view(space, page, req.actor, { revision: base }) : null; } catch { baseView = null; }
        const values = { title: b.title, body: b.body, summary: b.summary, infobox: b.infobox, message: b.message, keep };
        const again = (status, error, preview = null) => send(req, res, status, views.editPage({ space, page, values, error, preview, citations: baseView ? baseView.citations : [], baseRevision: base, expectedRevision: expected }), { title: `Editing ${page.title}`, robots: 'noindex, nofollow', blocksCss: !!preview });
        try {
            const infobox = content.parseInfoboxText(b.infobox);
            if (b.op === 'preview') return again(200, null, await svc.renderRevision(space, { content: String(b.body || '') }, req.actor));
            const cites = await resolveCitations(citationsFromForm(b), platform);
            const out = await svc.editPage(page.id, { expectedRevision: expected, baseRevision: base, title: b.title, body: String(b.body || ''), summary: b.summary || null, infobox, citations: cites, keepCitations: keep, message: b.message || null }, req.actor);
            if (b.op === 'publish') await svc.publish(page.id, { revision: out.revision.number }, req.actor);
            res.redirect(303, `${views.wpath(space, out.page)}${b.op === 'publish' ? '' : `?rev=${out.revision.number}`}`);
        } catch (err) {
            if (err.code === 'revision.conflict') return again(409, `Someone saved revision ${err.extra ? err.extra.current : ''} while you were editing. Your text is below; open the page in another tab, merge by hand, and save again.`);
            if (!err.status || err.status >= 500 && err.status !== 503) throw err;
            again(err.status, err.message);
        }
    }));

    router.get('/w/:space/:slug/revert', wrap(async (req, res) => {
        const found = await locate(req, res, '/revert');
        if (!found) return;
        const { space, page } = found;
        if (!editorsOnly(req, res, space)) return;
        const to = Number(req.query.to);
        const head = (await svc.history(page, { limit: 1 }))[0].number;
        if (!Number.isInteger(to) || to < 1 || to > head) return notFound(req, res);
        send(req, res, 200, views.revertPage({ space, page, to, head }), { title: `Revert ${page.title}`, robots: 'noindex, nofollow' });
    }));

    router.post('/w/:space/:slug/revert', B('wiki.page.edit'), form, wrap(async (req, res) => {
        const found = await locate(req, res, '/revert');
        if (!found) return;
        const { space, page } = found;
        if (!editorsOnly(req, res, space)) return;
        const b = req.body || {};
        const out = await svc.revert(page.id, { toRevision: Number(b.to), expectedRevision: Number(b.expected_revision), message: b.message || null }, req.actor);
        res.redirect(303, out.published ? views.wpath(space, out.page) : `${views.wpath(space, out.page)}?rev=${out.revision.number}`);
    }));

    router.get('/w/:space/:slug/publish', wrap(async (req, res) => {
        const found = await locate(req, res, '/publish');
        if (!found) return;
        if (!editorsOnly(req, res, found.space)) return;
        const rev = Number(req.query.rev);
        if (!Number.isInteger(rev)) return notFound(req, res);
        send(req, res, 200, views.confirmPublishPage({ ...found, rev }), { title: `Publish ${found.page.title}`, robots: 'noindex, nofollow' });
    }));

    router.get('/w/:space/:slug/settings', wrap(async (req, res) => {
        const found = await locate(req, res, '/settings');
        if (!found) return;
        const { space, page } = found;
        if (!editorsOnly(req, res, space)) return;
        await renderPageSettings(req, res, space, page, 200, { flash: req.query.saved ? (req.query.saved === 'verify' ? `Checked attachments against OpenVibe.Media: ${req.query.summary || ''}` : 'Saved.') : null });
    }));

    async function renderPageSettings(req, res, space, page, status, extra = {}) {
        // Who the Share sheet adds to the readers, as this person may see it (its owner sees the details); 'unknown' when it
        // could not be read (the page says so, never "nobody").
        const readers = sharing ? sharing.readersOf(req.actor, page.id).catch((err) => { log.warn('[Sharing] readers of a page:', err.message); return 'unknown'; }) : null;
        const [view, list, parents, shared] = await Promise.all([svc.view(space, page, req.actor, {}), svc.history(page, { limit: 1 }), parentsOf(space, req.actor), readers]);
        const headNumber = list[0].number;
        send(req, res, status, views.pageSettingsPage({ space, page, v: { ...view, headNumber }, parents, canManage: svc.access.canManage(space, req.actor), shareUrl: svc.pageUrl(space, page), shared, ...extra }), { title: `Settings of ${page.title}`, robots: 'noindex, nofollow' });
    }

    router.post('/w/:space/:slug/settings', B('wiki.page.update'), form, wrap(async (req, res) => {
        const found = await locate(req, res, '/settings');
        if (!found) return;
        const { space, page } = found;
        if (!editorsOnly(req, res, space)) return;
        const b = req.body || {};
        const back = (p = page, q = 'saved=1') => res.redirect(303, `${views.wpath(space, p)}/settings?${q}`);
        try {
            switch (b.op) {
            case 'publish': await svc.publish(page.id, { revision: Number(b.revision) }, req.actor); return res.redirect(303, views.wpath(space, page));
            case 'schedule': {
                const at = Date.parse(/Z|[+-]\d\d:?\d\d$/.test(String(b.run_at)) ? b.run_at : `${b.run_at}Z`);
                await svc.schedulePublish(page.id, { revision: Number(b.revision), runAt: at }, req.actor);
                return back();
            }
            case 'unpublish': await svc.unpublish(page.id, req.actor); return back();
            case 'move': { const p = await svc.movePage(page.id, { slug: b.slug, parentId: b.parent_id || null }, req.actor); return back(p); }
            case 'attach': await svc.attachMedia(page.id, { mediaId: b.media_id, alt: b.alt || null, caption: b.caption || null }, req.actor, { describe: platform.media.describe }); return back();
            case 'detach': await svc.detachMedia(page.id, Number(b.attachment_id), req.actor); return back();
            case 'verify': {
                const results = await svc.verifyMedia(page.id, platform.media.resolve);
                const count = (k) => results.filter((r) => r.outcome === k).length;
                return back(page, `saved=verify&summary=${encodeURIComponent(`${count('available')} available, ${count('broken')} broken, ${count('check_failed')} not checked (Media did not answer)`)}`);
            }
            case 'visibility': await svc.setPageVisibility(page.id, { visibility: b.visibility, noindex: b.noindex === '1' }, req.actor); return back();
            case 'delete': if (b.confirm !== 'yes') throw new svc.WikiError(422, 'page.confirm', 'Tick the box to confirm'); await svc.deletePage(page.id, req.actor); return res.redirect(303, `/s/${encodeURIComponent(space.slug)}`);
            default: throw new svc.WikiError(400, 'request.invalid', 'Unknown action');
            }
        } catch (err) {
            if (!err.status || (err.status >= 500 && err.status !== 503)) throw err;
            await renderPageSettings(req, res, space, await svc.pageById(page.id), err.status, { error: err.message });
        }
    }));

    router.post('/w/:space/:slug/review', B('wiki.revision.publish'), form, wrap(async (req, res) => {
        const found = await locate(req, res, '/review');
        if (!found) return;
        const { space, page } = found;
        if (!editorsOnly(req, res, space)) return;
        const b = req.body || {};
        await svc.reviewRevision(space.id, page.slug, Number(b.revision), { decision: b.decision, note: b.note ? String(b.note).slice(0, 2000) : null }, req.actor);
        res.redirect(303, `${views.wpath(space, page)}/history`);
    }));

    router.post('/w/:space/:slug/watch', B('wiki.page.watch'), form, wrap(async (req, res) => {
        const found = await locate(req, res, '/watch');
        if (!found) return;
        if (!req.actor.subject) return needSignIn(req, res, 'Sign in to watch pages.');
        await svc.watch(found.page.id, req.actor, (req.body || {}).on !== '0');
        res.redirect(303, views.wpath(found.space, found.page));
    }));

    router.post('/w/:space/:slug/discuss', B('wiki.discussion.comment'), form, wrap(async (req, res) => {
        const found = await locate(req, res, '/discuss');
        if (!found) return;
        const { space, page } = found;
        if (!req.actor.subject) return needSignIn(req, res, 'Sign in to comment.');
        const message = String((req.body || {}).message || '').trim();
        if (!message) return res.redirect(303, `${views.wpath(space, page)}#discussion`);
        const d = await discussionFor(space, page, req.actor, req.ip);
        if (d.state !== 'ok') return errorPage(req, res, 503, 'Discussion unavailable', 'The discussion is held by OpenVibe.Community, which could not take the comment right now. Nothing was posted.');
        await platform.community.addComment(d.threadId, { subject: req.actor.subject, message, ip: req.ip });
        res.redirect(303, `${views.wpath(space, page)}#discussion`);
    }));

    return { router, notFound, errorPage };
}

module.exports = { createPages };
