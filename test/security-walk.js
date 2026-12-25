'use strict';
/**
 * What the Wiki hands the shared route walker (openvibe-sdk/testing crawlRoutes) in the security suites.
 * The walker lists the routes of an Express app, but two parts of this app answer behind one plain
 * function that no walker can see into: the Share API (openvibe-sdk/share, behind its path gate) and the
 * agent layer (openvibe-shared/agent-layer: the manifest, the MCP card and the Markdown twins). Their
 * addresses are written here, and `walkable(app)` puts them in front of the app as routes that only pass
 * the request on, so the walker asks them like any other route and the app itself answers.
 * Not a test itself (no .test.js); test/security-walk.test.js says the wiring holds.
 */
const express = require('express');

const pass = (req, res, next) => next();

/** The addresses the walker cannot see, as route templates, by method. */
const OPAQUE = {
    get: [
        '/api/v1/shared-with-me',
        '/api/v1/share/people',
        '/api/v1/page/:id/share',
        '/api/v1/page/:id/share/requests',
        '/api/v1/page/:id/share/transfer',
        '/.well-known/agent.json',
        '/.well-known/mcp.json',
        '/.well-known/mcp',
        '/index.md',
        '/s/:space.md',
        '/w/:space/:slug.md',
    ],
    put: ['/api/v1/page/:id/share'],
    post: [
        '/api/v1/page/:id/share/requests',
        '/api/v1/page/:id/share/requests/:request/dismiss',
        '/api/v1/page/:id/share/transfer',
        '/api/v1/page/:id/share/transfer/accept',
        '/api/v1/page/:id/share/transfer/decline',
        '/api/v1/page/:id/share/transfer/cancel',
    ],
};

/** Addresses nothing lives at: the app's own not-found answers are read too. */
const PROBES = ['/api/nope', '/nope/nope', '/.env'];

/** The booted app (h.app) with the opaque routes and the probes in front of it. */
function walkable(app) {
    const view = express.Router();
    for (const [method, paths] of Object.entries(OPAQUE)) for (const p of paths) view[method](p, pass);
    view.get(PROBES, pass);
    // The app behind a wrapper that shows the walker its stack: the walker reads `.router` of what it
    // descends into, and an Express 4 app throws on that (the deprecated app.router).
    const inner = (req, res, next) => app.handle(req, res, next);
    inner.stack = app._router.stack;
    view.use(inner);
    return view;
}

module.exports = { walkable, OPAQUE, PROBES };
