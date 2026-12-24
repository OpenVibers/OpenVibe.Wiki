'use strict';
/**
 * OpenVibe.Wiki configuration. load(env) is pure so tests build their own config; the process
 * entry calls load() with process.env after dotenv.
 */

function list(value, fallback) {
    return String(value == null || value === '' ? fallback : value).split(',').map((s) => s.trim()).filter(Boolean);
}
const trim = (u) => String(u || '').replace(/\/+$/, '');
const int = (v, d) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; };

function load(env = process.env) {
    const nodeEnv = env.NODE_ENV || 'development';
    const isProduction = nodeEnv === 'production';
    const port = int(env.PORT, 4800);
    const baseUrl = trim(env.BASE_URL || (isProduction ? 'https://openvibe.wiki' : `http://localhost:${port}`));
    const networkUrl = trim(env.OV_NETWORK_URL || 'https://openvibe.network');
    // The term registry the article linker reads (public, unauthenticated); empty means Network.
    const termsUrl = trim(env.WIKI_TERMS_URL || '');
    return {
        serviceId: 'wiki',
        nodeEnv,
        isProduction,
        port,
        host: env.HOST || '127.0.0.1',
        baseUrl,
        trustProxy: env.TRUST_PROXY != null && env.TRUST_PROXY !== '' ? Number(env.TRUST_PROXY) : 2,
        // Per-actor limits (server/http/actor-limits.js, roadmap WS-R task 4): the API reads one caller
        // may make per minute and per hour. Edits, publishing and settings set tighter numbers there.
        limits: {
            minute: Math.max(1, int(env.WIKI_LIMITS_MINUTE, 120)),
            hour: Math.max(1, int(env.WIKI_LIMITS_HOUR, 3000)),
        },
        // PostgreSQL (ADR-035): DATABASE_URL serves (PgBouncer), DATABASE_DIRECT_URL migrates (owner role).
        db: { url: env.DATABASE_URL || '', directUrl: env.DATABASE_DIRECT_URL || '' },
        valkey: { url: env.VALKEY_URL || '', prefix: env.VALKEY_PREFIX || 'ov:wiki:' },

        // Identity: OpenVibe.Network signs user JWTs (SSO) and service tokens (client credentials).
        networkUrl,
        termsUrl,
        networkInternalUrl: trim(env.OV_NETWORK_INTERNAL_URL || 'http://127.0.0.1:4000'),
        networkIssuer: trim(env.OV_NETWORK_ISSUER || networkUrl),
        // The Frame's site groups (the launcher's "Watch & stream", "Build & automate", …) shelve the official wiki's
        // product pages on the home (server/http/frame-groups.js). Read from the Network in production; WIKI_FRAME_URL
        // sets another address, and an empty value turns it off (one flat shelf).
        frameUrl: env.WIKI_FRAME_URL != null ? trim(env.WIKI_FRAME_URL) : isProduction ? `${trim(env.OV_NETWORK_INTERNAL_URL || 'http://127.0.0.1:4000')}/api/chrome` : '',
        networkPublicKey: env.OV_NETWORK_PUBLIC_KEY ? String(env.OV_NETWORK_PUBLIC_KEY).replace(/\\n/g, '\n') : null,
        // A browser's user JWT is accepted when its aud contains one of these.
        userAudiences: list(env.WIKI_USER_AUDIENCES, 'openvibe.wiki,openvibe.network'),
        // Service tokens presented to this API must be minted for this audience.
        audience: 'openvibe.wiki',

        // OAuth client `wiki` (browser sign-in) and service principal `svc:wiki` (same credentials).
        oauth: {
            clientId: env.OV_OAUTH_CLIENT_ID || 'wiki',
            clientSecret: env.OV_OAUTH_CLIENT_SECRET || '',
            redirectUri: env.OV_OAUTH_REDIRECT_URI || `${baseUrl}/auth/callback`,
            scope: 'profile theme',
        },
        cookies: { secure: env.COOKIE_SECURE ? env.COOKIE_SECURE === 'true' : isProduction },
        // Request analytics (openvibe-sdk analytics.forService, server/app.js): off unless ANALYTICS_INGEST_URL is set, with a
        // 32-byte ANALYTICS_VISITOR_KEY and the client secret; never on in a restore drill (WIKI_DRILL=1).
        analytics: { ingestUrl: env.ANALYTICS_INGEST_URL || '', visitorKey: env.ANALYTICS_VISITOR_KEY || '' },
        drill: /^(1|true|yes|on)$/i.test(String(env.WIKI_DRILL || '').trim()),

        // Other services (all optional: each integration degrades to an explicit failure state).
        eventsUrl: trim(env.EVENTS_URL || ''),
        eventsRelayIntervalMs: int(env.EVENTS_RELAY_INTERVAL_MS, 2000),
        // OpenVibe.Events → Wiki (ADR-033 account export and deletion, server/wiki/account-data.js): the secret(s) that
        // sign a delivery to POST /internal/events (comma-separated for rotation, 32+ characters each). Unset: the route
        // answers 503 and no subscription is created at boot.
        eventsSecrets: String(env.WIKI_EVENTS_SECRET || '').split(',').map((x) => x.trim()).filter(Boolean),
        communityUrl: trim(env.OV_COMMUNITY_URL || 'https://openvibe.community'),
        communityInternalUrl: trim(env.OV_COMMUNITY_INTERNAL_URL || ''),
        sourcesInternalUrl: trim(env.OV_SOURCES_INTERNAL_URL || ''),
        mediaInternalUrl: trim(env.OV_MEDIA_INTERNAL_URL || ''),
        mediaPublicUrl: trim(env.OV_MEDIA_URL || 'https://openvibe.media'),
        // Owner real Wiki view counts stay off until Media's svc:wiki gate (direct + mixed-service reads) is deployed.
        viewsReal: env.WIKI_VIEWS_REAL === '1',
        // Media namespace (app) Wiki's attachments live in, checked with media.object.read.
        mediaApp: env.WIKI_MEDIA_APP || 'wiki',
        // OpenVibe.Pics' public gallery: the licensed pictures the wiki's image task tries after Commons and Openverse.
        picsUrl: trim(env.OV_PICS_URL || 'https://openvibe.pics'),
        // "Vibe a wiki" (server/wiki/vibe.js): OpenVibe.AI researches and writes; these bound how many and how big.
        aiInternalUrl: trim(env.OV_AI_INTERNAL_URL || ''),
        vibe: {
            perPersonDay: int(env.WIKI_VIBE_PER_PERSON_DAY, 3),
            perDay: int(env.WIKI_VIBE_PER_DAY, 30),
            concurrency: Math.max(1, int(env.WIKI_VIBE_CONCURRENCY, 2)),
            intervalMs: int(env.WIKI_VIBE_INTERVAL_MS, 5000),
            // How long in all a job may wait for a busy OpenVibe.AI (429) before it stops and says so.
            maxWaitMs: Math.max(1, int(env.WIKI_VIBE_MAX_WAIT_HOURS, 24)) * 3600 * 1000,
            pages: { quick: int(env.WIKI_VIBE_PAGES_QUICK, 6), standard: int(env.WIKI_VIBE_PAGES_STANDARD, 12), big: int(env.WIKI_VIBE_PAGES_BIG, 24) },
        },
        mediaVerifyIntervalMs: int(env.WIKI_MEDIA_VERIFY_INTERVAL_MS, 6 * 60 * 60 * 1000),

        // OpenVibe.VIP: who may read a VIP space or page (server/integrations/vip.js, WS-K task 8).
        vip: {
            internalUrl: trim(env.OV_VIP_INTERNAL_URL || 'http://127.0.0.1:4620'),
            publicUrl: trim(env.OV_VIP_URL || 'https://openvibe.vip'),
            timeoutMs: int(env.WIKI_VIP_TIMEOUT_MS, 2000),
            ttlMs: int(env.WIKI_VIP_CACHE_TTL_MS, 30_000),
            denyTtlMs: int(env.WIKI_VIP_CACHE_DENY_TTL_MS, 10_000),
            unavailableTtlMs: int(env.WIKI_VIP_CACHE_UNAVAILABLE_TTL_MS, 2_000),
        },

        // Scheduled publication worker.
        scheduleIntervalMs: int(env.WIKI_SCHEDULE_INTERVAL_MS, 15000),
        // Sharing delivery/expiry worker (openvibe-sdk/share): flush queued share.* events and notifications.
        sharingIntervalMs: Math.max(10, int(env.WIKI_SHARING_INTERVAL_MS, 15000)),
        workerId: env.WIKI_WORKER_ID || `wiki-${process.pid}`,

        // IndexNow (openvibe-shared/indexnow): with a key, search engines are told the moment a
        // public, indexable page appears, changes or leaves the index (the key file is served at
        // /<key>.txt). Unset: off — nothing is mounted and nothing is sent.
        indexnow: { key: String(env.INDEXNOW_KEY || '').trim() },

        // The indexability gate policy for wiki pages (openvibe-publishing/seo).
        gate: {
            minWords: int(env.WIKI_GATE_MIN_WORDS, 80),
            requireSources: env.WIKI_GATE_REQUIRE_SOURCES ? env.WIKI_GATE_REQUIRE_SOURCES === 'true' : true,
            minSources: int(env.WIKI_GATE_MIN_SOURCES, 1),
        },
    };
}

module.exports = { load };
