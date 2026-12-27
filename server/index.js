'use strict';
/**
 * OpenVibe.Wiki entry point.
 *
 *   node server/index.js            (systemd: openvibe-wiki.service, port 4800)
 *
 * start() is also what the tests use: it takes a config (server/config.js load()) plus injectable
 * clock/fetch/log/keys, and returns handles to every part. Workers (scheduled publication, the
 * Events outbox relay, the Media attachment check) run only when asked (`workers: true`).
 */
const { createIndexNow } = require('openvibe-shared/indexnow');
const { gracefulStop, createHttpTelemetry } = require('openvibe-sdk/service');
const { createPgTelemetrySink, startTelemetryRetention } = require('openvibe-sdk/telemetry');
const { load } = require('./config');
const { openDb, migrate, createStores } = require('./db');
const { createPlatform } = require('./integrations/platform');
const { createWikiService } = require('./wiki/service');
const { createSharing, describeRef } = require('./sharing');
const { createVibes } = require('./wiki/vibe');
const { createKeyStore } = require('./auth/keys');
const { createViewerResolver } = require('./auth/viewer');
const { createApp } = require('./app');
const accountDataLib = require('./wiki/account-data');
const { createNetworkSender, startSubscriptions } = require('openvibe-sdk/account-data');

/**
 * The process stop (openvibe-sdk/service, plan T1): the job timers and the Events outbox relay stop taking new
 * work, then the HTTP server drains (in-flight requests get 8 s), then the database and Valkey close — today's
 * order. Past the 10 s deadline the process exits 0, as the hand-rolled timer did. `closeDb` is false when a
 * test handed in its own database (start's `givenDb`), which stays open. `exit` and `signals` are injectable
 * so a test can watch the stop and no test process installs signal handlers.
 */
function createLifecycle({ server, db, valkey = null, platform, timers = [], telemetry = null, retention = null, traffic = null, closeDb = true, exit, signals, log, extra = [] } = {}) {
    return gracefulStop({
        name: 'Wiki', server, log, drainMs: 8000, deadlineMs: 10000, deadlineExitCode: 0, exit, signals,
        stop: [
            () => timers.forEach(clearInterval),
            () => platform.outbox.stop(),
            ...extra,
        ],
        close: [
            async () => { if (retention) await retention.stop(); if (telemetry) await telemetry.stop(); },
            () => { if (closeDb) return db.close(); },
            () => { if (valkey) return valkey.close(); },
            // Last: the requests drained above are counted too (forService bounds it to 1 s).
            () => traffic?.stop(),
        ],
    });
}

async function start({ config, db: givenDb = null, now = () => Date.now(), fetchImpl = globalThis.fetch, tokens = null, imageFetch = null, publicKey = null, log = console, telemetrySink = null, listen = true, workers = listen, rateLimits = true, limitsNow = null, indexnow: givenIndexNow = null, signals = false, exit = () => {}, accountSend: givenSend = null } = {}) {
    config = config || load();
    // PostgreSQL (ADR-035): migrate on the owner's direct connection, then serve on the pooled runtime role.
    // Tests hand in a migrated database of their own (test/db-helper.js).
    const db = givenDb || openDb(config, { log });
    if (!givenDb) await migrate(config, { serving: db, log });
    const stores = createStores(db, { now });
    // IndexNow (openvibe-shared/indexnow): created once at boot from INDEXNOW_KEY. Unset → off, nothing
    // mounted and nothing sent; a test or a drill injects its own (a spy, or the module's own no-key
    // state) through `indexnow`, and the outbound POST goes through `fetchImpl`, this process's stub.
    // A set-but-invalid key (the module refuses anything but 8–128 hex/alnum) is a configuration
    // mistake, not a reason to leave the wiki down: warn and run with IndexNow off, exactly as unset.
    let indexnow = givenIndexNow;
    if (!indexnow) {
        const logIndexNow = (...a) => (log.warn || console.warn)(...a);
        try {
            indexnow = createIndexNow({ host: config.baseUrl, key: config.indexnow.key, fetch: fetchImpl, log: logIndexNow });
        } catch (err) {
            logIndexNow(`[Wiki] ${err.message} — IndexNow is off until INDEXNOW_KEY is fixed`);
            indexnow = createIndexNow({ host: config.baseUrl, key: '', fetch: fetchImpl, log: logIndexNow });
        }
    }
    // Valkey (ADR-035): shared, never-authoritative state (per-actor limit counters). Optional.
    const valkey = config.valkey.url ? require('openvibe-sdk/valkey').createValkey({ url: config.valkey.url, prefix: config.valkey.prefix, log }) : null;
    const platform = createPlatform({ config, db, fetchImpl, tokens, now, log });
    // Sharing (openvibe-sdk/share): the shares row next to each page, members, transfers and the one access check.
    const sharing = createSharing({ db, config, outbox: platform.outbox, now, fetchImpl, log });
    const svc = createWikiService({ db, stores, outbox: platform.outbox, config, community: platform.community, vip: platform.vip, now, log, indexnow, sharing });
    // "Vibe a wiki" (server/wiki/vibe.js): generated wikis, researched and written through OpenVibe.AI.
    const vibes = createVibes({ db, svc, platform, config, now, log, ...(imageFetch ? { fetchImg: imageFetch } : {}) });
    const reconciled = await svc.reconcileIndex();
    if (reconciled.sent) log.log(`[Wiki] re-sent ${reconciled.sent} Search document(s) whose indexability changed`);
    const keys = createKeyStore({ config, fetchImpl, log, publicKey });
    keys.ensure().catch(() => {});
    const viewers = createViewerResolver({ keys, config });
    // Account export and deletion (ADR-033): the table map over the service, and the sender to Network's internal routes
    // with Wiki's own client-credentials token (a test hands in a stand-in).
    const accountData = accountDataLib.create({ db, svc, log });
    const accountSend = givenSend || (config.oauth.clientSecret
        ? createNetworkSender({ networkInternalUrl: config.networkInternalUrl, clientId: config.oauth.clientId, clientSecret: config.oauth.clientSecret, fetch: fetchImpl })
        : null);
    // Request telemetry (openvibe-sdk/service, plan T1): one aggregated sample per route template, method and status
    // class each flush, stored in this service's telemetry_samples table (app.js mounts the middleware). With workers
    // on, a one-minute tick writes each interval (the collector has no timer of its own) and the table keeps 14 days.
    const telemetry = createHttpTelemetry({ service: 'wiki', sink: telemetrySink || createPgTelemetrySink({ db, log }), skipPrefixes: ['/shared'], intervalMs: 60_000 });
    let retention = null;
    const app = createApp({ config, telemetry, svc, viewers, platform, keys, db, valkey, log, rateLimits, fetchImpl, limitsNow, indexnow, accountData, accountSend, vibes, sharing });

    const timers = [];
    if (workers) {
        timers.push(setInterval(() => { telemetry.flush().catch(() => {}); }, 60_000));
        retention = startTelemetryRetention({ db, log, olderThanDays: 14 });
        let scheduling = false;
        timers.push(setInterval(async () => {
            if (scheduling) return;
            scheduling = true;
            try {
                const out = await svc.runSchedule();
                for (const j of out.failed) log.warn(`[Wiki] scheduled ${j.action} of ${j.entityId} r${j.revision} failed: ${j.lastError}`);
            } catch (err) { log.warn(`[Wiki] schedule worker: ${err.message}`); } finally { scheduling = false; }
        }, config.scheduleIntervalMs));
        if (platform.media.configured) {
            timers.push(setInterval(() => svc.verifyAllMedia(platform.media.resolve).catch((err) => log.warn(`[Wiki] media check: ${err.message}`)), config.mediaVerifyIntervalMs));
        }
        // Sharing delivery queue and member/transfer expiry (openvibe-sdk/share): send queued share.* events and
        // recipient notifications, and expire grants even when nobody is editing.
        let sharingBusy = false;
        timers.push(setInterval(async () => {
            if (sharingBusy) return;
            sharingBusy = true;
            try { await sharing.work(); }
            catch (err) { log.warn(`[Wiki] sharing worker: ${err.message}`); }
            finally { sharingBusy = false; }
        }, config.sharingIntervalMs));
        if (platform.eventsConfigured) platform.outbox.start();
        if (platform.ai.configured && platform.media.configured) vibes.startWorker();
        // The AI editor (server/wiki/ai-editor.js, 12-15): three AI-written pages every ten minutes, checked against their
        // quoted sources; an approval indexes the page.
        if (platform.ai.configured) {
            const editor = require('./wiki/ai-editor').createAiEditor({ svc, platform, log, fetchImpl });
            let checking = false;
            const check = async () => {
                if (checking) return;
                checking = true;
                try { await editor.sweep(); } catch (err) { log.warn(`[Wiki] AI editor: ${err.message}`); }
                finally { checking = false; }
            };
            void check();
            timers.push(setInterval(check, 60 * 1000));
        }
        timers.push(setInterval(() => platform.outbox.refreshCounts().catch(() => {}), 30 * 1000));
        // wiki.projects on Network (Contracts 0.41.0): people whose spaces or roles changed, every minute.
        const projects = require('./integrations/projects-module').createProjectsModule({ db, config, tokens: platform.tokenClient, fetchImpl, now, log });
        if (projects.enabled) timers.push(setInterval(() => projects.drain().catch((err) => log.warn(`[Wiki] wiki.projects: ${err.message}`)), 60 * 1000));
        for (const t of timers) if (t.unref) t.unref();
    }

    let server = null;
    let subscriptions = null;
    if (listen) {
        // Socket activation (2026-10-31): systemd's .socket unit holds the listener across restarts, so a deploy
        // queues requests in the kernel instead of answering 502. Without the socket unit, the usual listen.
        const socketActivated = process.env.LISTEN_FDS === '1' && Number(process.env.LISTEN_PID) === process.pid;
        await new Promise((resolve) => { server = app.listen(...(socketActivated ? [{ fd: 3 }] : [config.port, config.host]), resolve); });
        server.keepAliveTimeout = 65000;
        log.log(`[Wiki] ${config.nodeEnv} on http://${config.host}:${config.port} (public ${config.baseUrl})`);
        // The two account subscriptions at OpenVibe.Events, created when missing; off without EVENTS_URL,
        // WIKI_EVENTS_SECRET or the client secret.
        subscriptions = startSubscriptions({
            eventsUrl: config.eventsUrl, endpoint: `http://127.0.0.1:${config.port}/internal/events`, secret: (config.eventsSecrets || [])[0],
            networkInternalUrl: config.networkInternalUrl, clientId: config.oauth.clientId, clientSecret: config.oauth.clientSecret, fetch: fetchImpl, log,
        });
    }

    const lifecycle = createLifecycle({ server, db, telemetry, retention, traffic: app.locals.traffic, valkey, platform, timers, closeDb: !givenDb, signals, exit, log, extra: [() => { if (subscriptions) subscriptions.stop(); }, () => vibes.stopWorker()] });

    async function stop() {
        return lifecycle.stop('stop');
    }
    return { app, db, telemetry, svc, stores, platform, keys, viewers, server, config, indexnow, timers, lifecycle, stop, vibes, sharing };
}

module.exports = { start, createLifecycle };

if (require.main === module) {
    require('dotenv').config();
    start({ signals: true, exit: (code) => process.exit(code) }).catch((err) => {
        console.error('[Wiki] failed to start:', err);
        process.exit(1);
    });
}
