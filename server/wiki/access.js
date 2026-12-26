'use strict';
/**
 * Who may do what in a space. One place, used by the pages, the API and the event fan-out.
 *
 * Actors (server/auth/viewer.js):
 *   { kind: 'anonymous' }
 *   { kind: 'user', subject: 'usr_…'|null, staff }             Network SSO (browser or Bearer)
 *   { kind: 'service', service: 'svc:x', claims, subject }     service token; acts for X-OV-Subject if given
 *   { kind: 'system', service: 'svc:wiki' }                    this service's own workers and seed
 *
 * Space visibility: public (anyone), members (any signed-in OpenVibe account), vip (the space owner's
 * OpenVibe.VIP members, plus anyone with a role in the space), private (only subjects holding a role in
 * the space). A page's own visibility can only narrow its space's.
 *
 * VIP (roadmap WS-K task 8): the decision is VIP's (../integrations/vip.js), made per resource: the page
 * when the page itself is VIP-only, else its space. It is asynchronous, so routes resolve it BEFORE they
 * render: prepareVip(actor, [{ space, page? }]) asks VIP (cached; `sensitive` asks authoritatively) and
 * records the answers on the actor (actor.vipAllowed, actor.vipDenied). The synchronous checks below then
 * read them. Anything not prepared is not readable (fail closed), so VIP content never leaks into a list,
 * a link preview or a feed that did not ask.
 * Roles are read the same way (PostgreSQL, ADR-035): loadRoles(actor) reads every role the actor's subject holds
 * (one query, cached on the actor as actor.wikiRoles) before any check, so the checks stay synchronous and a
 * filter over pages never sees a promise. A check on an actor whose roles were not loaded throws (a bug, never
 * a silent refusal or grant). The service loads them at the top of every method that takes an actor.
 * Roles: owner (everything, incl. roles and settings), editor (write revisions, publish, revert,
 * review AI proposals), viewer (read a private space). Network staff (admin, global_mod) act as
 * owner of official spaces; they get no silent access to user spaces.
 * A service acting for a person gets that person's rights (and must hold the route's capability);
 * a service acting as itself reads public content only and writes nothing that needs a person.
 */
const RANK = { public: 0, members: 1, vip: 2, private: 3 };
const VISIBILITIES = ['public', 'members', 'vip', 'private'];

/** The VIP resource a 'vip' read is decided on: the page when it is VIP-only itself, else its space. */
function vipResource(space, page) {
    return page && page.visibility === 'vip' ? { type: 'page', id: page.id } : { type: 'space', id: space.id };
}
const vipKey = (space, page) => { const r = vipResource(space, page); return `${r.type}:${r.id}`; };

function strictest(a, b) { return RANK[a] >= RANK[b] ? a : b; }

function effectiveVisibility(space, page) {
    return page ? strictest(space.visibility, page.visibility) : space.visibility;
}

/**
 * The one rule for which pages are counted and show a view number (the article, every list and the search): a
 * published page that everyone may read. A members, VIP, private or link-only page, a draft and a deleted wiki say
 * nothing, to anyone (page-views.js, render/views.js).
 */
function countable(space, page) {
    return !!(space && page && page.id != null && !space.deleted_at && page.state === 'published' && effectiveVisibility(space, page) === 'public');
}

function createAccess(db, { vip = null } = {}) {
    const rolesOfSubject = db.prepare('SELECT space_id, role FROM wiki_permissions WHERE subject = ?');
    const rolesOfSpace = db.prepare('SELECT subject, role FROM wiki_permissions WHERE space_id = ?');

    /**
     * The pages this actor may read because somebody shared that one page with them (openvibe-sdk/share):
     * its owner, a member of its people list, or anybody when the row says public/link. Loaded with the
     * roles, so canReadPage stays synchronous and a tree filter never races an ACL write.
     */
    async function loadShares(actor) {
        if (!actor || !actor.subject || actor.wikiShares) return actor;
        const subject = JSON.stringify({ type: /^gst_/.test(String(actor.subject)) ? 'guest' : 'user', id: actor.subject });
        // A public/link row only counts inside a public space: a page can narrow its space's audience, never widen it.
        const rows = await db.many(`SELECT resource_id FROM shares
                WHERE service = 'wiki' AND kind = 'page' AND owner_subject = $1::jsonb
            UNION SELECT resource_id FROM share_members
                WHERE service = 'wiki' AND kind = 'page' AND subject = $1::jsonb AND (expires_at IS NULL OR expires_at > now())
            UNION SELECT sh.resource_id FROM shares sh
                JOIN wiki_pages p ON p.id = sh.resource_id
                JOIN wiki_spaces s ON s.id = p.space_id
                WHERE sh.service = 'wiki' AND sh.kind = 'page' AND sh.audience IN ('public','link') AND s.visibility = 'public'`, [subject]);
        Object.defineProperty(actor, 'wikiShares', { value: new Set(rows.map((r) => r.resource_id)), writable: true, configurable: true, enumerable: false });
        return actor;
    }

    /** Read (or re-read with fresh: true) every role the actor holds; idempotent and cheap to call again. */
    async function loadRoles(actor, { fresh = false } = {}) {
        if (!actor || actor.kind === 'system' || !actor.subject) return actor;
        if (actor.wikiRoles && !fresh) return actor;
        const rows = await rolesOfSubject.all(actor.subject);
        Object.defineProperty(actor, 'wikiRoles', { value: new Map(rows.map((r) => [r.space_id, r.role])), writable: true, configurable: true, enumerable: false });
        return actor;
    }

    /** Actors for subjects of one space (watchers), with that space's roles already loaded. */
    async function subjectActors(space) {
        const roles = new Map((await rolesOfSpace.all(space.id)).map((r) => [r.subject, r.role]));
        return (subject) => {
            const a = { kind: 'user', subject, staff: false };
            Object.defineProperty(a, 'wikiRoles', { value: new Map(roles.has(subject) ? [[space.id, roles.get(subject)]] : []), enumerable: false });
            return a;
        };
    }

    /** 'owner' | 'editor' | 'viewer' | null */
    function role(space, actor) {
        if (!actor || !space) return null;
        if (actor.kind === 'system') return 'owner';
        const subject = actor.subject || null;
        if (actor.kind === 'user' && actor.staff && space.kind === 'official') return 'owner';
        if (!subject) return null;
        if (space.owner === subject) return 'owner';
        if (!actor.wikiRoles) throw new Error('wiki access: roles not loaded for this actor (await access.loadRoles(actor) first)');
        return actor.wikiRoles.get(space.id) || null;
    }

    function isPerson(actor) { return !!(actor && actor.subject && /^usr_/.test(actor.subject)); }

    function canReadVisibility(space, visibility, actor, page = null) {
        if (!actor) return visibility === 'public';
        if (actor.kind === 'system') return true;
        if (visibility === 'public') return true;
        if (visibility === 'members') return !!actor.subject || role(space, actor) != null;
        if (visibility === 'vip') return role(space, actor) != null || !!(actor.vipAllowed && actor.vipAllowed.has(vipKey(space, page)));
        return role(space, actor) != null;
    }

    const api = {
        VISIBILITIES,
        role,
        loadRoles,
        loadShares,
        subjectActors,
        isPerson,
        effectiveVisibility,
        canReadSpace(space, actor) {
            if (!space || space.deleted_at) return false;
            return canReadVisibility(space, space.visibility, actor);
        },
        /** Published content of a page (drafts and history of unpublished pages need canEdit). */
        canReadPage(space, page, actor) {
            if (!space || space.deleted_at || !page || page.state === 'deleted') return false;
            // A share row for this one page opens it before the space's own visibility: that is what
            // "share this page with @x" means, and for a draft it is the only way in.
            if (actor && actor.wikiShares && actor.wikiShares.has(page.id)) return true;
            if (!canReadVisibility(space, effectiveVisibility(space, page), actor, page)) return false;
            if (page.state === 'published') return true;
            return api.canEdit(space, actor);
        },
        canEdit(space, actor) {
            if (!space || space.deleted_at) return false;
            const r = role(space, actor);
            return r === 'owner' || r === 'editor';
        },
        canManage(space, actor) {
            if (!space || space.deleted_at) return false;
            return role(space, actor) === 'owner';
        },
        /**
         * Ask VIP, before rendering, about every VIP space or page in `pairs` ([{ space, page? }]) the actor
         * cannot already read through a role. Answers land on the actor: vipAllowed (Set of 'space:<id>' /
         * 'page:<id>') and vipDenied (Map key → reason, for the join prompt). At most 50 questions per call;
         * the rest stay unreadable. sensitive: VIP asks Billing directly (never cached).
         */
        async prepareVip(actor, pairs, { sensitive = false } = {}) {
            if (!actor || actor.kind === 'system') return;
            const todo = new Map();
            for (const { space, page = null } of pairs || []) {
                if (!space || space.deleted_at || effectiveVisibility(space, page) !== 'vip') continue;
                if (role(space, actor) != null) continue;
                const key = vipKey(space, page);
                if (!sensitive && actor.vipAllowed && actor.vipAllowed.has(key)) continue;
                if (!todo.has(key) && todo.size < 50) todo.set(key, { space, resource: vipResource(space, page) });
            }
            if (!todo.size) return;
            actor.vipAllowed = actor.vipAllowed || new Set();
            actor.vipDenied = actor.vipDenied || new Map();
            await Promise.all([...todo].map(async ([key, { space, resource }]) => {
                const d = vip ? await vip.decide({ subject: actor.subject || null, space, resource, sensitive }) : { allow: false, reason: 'vip_not_configured' };
                if (d.allow) { actor.vipAllowed.add(key); actor.vipDenied.delete(key); } else { actor.vipAllowed.delete(key); actor.vipDenied.set(key, d.reason || 'denied'); }
            }));
        },
        /** Why a VIP read was refused (the join prompt), or null when it was not a VIP refusal. */
        vipRefusal(space, page, actor) {
            if (!space || effectiveVisibility(space, page) !== 'vip' || !actor || role(space, actor) != null) return null;
            if (actor.vipAllowed && actor.vipAllowed.has(vipKey(space, page))) return null;
            return { reason: (actor.vipDenied && actor.vipDenied.get(vipKey(space, page))) || (actor.subject ? 'denied' : 'not_signed_in'),
                owner: space.owner || null, joinUrl: vip ? vip.joinUrl(space.owner || null) : null };
        },
        /** Would this subject (a watcher) be allowed to read the page? Staff status is not known here. actorFor comes from subjectActors(space). */
        subjectCanRead(space, page, subject, actorFor) {
            return api.canReadPage(space, page, actorFor(subject));
        },
    };
    return api;
}

module.exports = { createAccess, effectiveVisibility, countable, strictest, vipResource, VISIBILITIES, RANK };
