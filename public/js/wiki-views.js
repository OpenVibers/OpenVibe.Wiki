/* OpenVibe.Wiki page views: opens a page in OpenVibe.Media's one view store and enhances the server-rendered count
   with the shared eye/sheet (openvibe-shared/ov-views.js). Only published public pages carry [data-wk-open-ref]. */
(function () {
  'use strict';
  var openedKey = null;
  function parse(el, name) {
    try { return JSON.parse(el.getAttribute(name) || 'null'); } catch (e) { return null; }
  }
  function run() {
    var root = document.querySelector('[data-wk-open-ref]');
    if (!root) return;
    var ref = parse(root, 'data-wk-open-ref');
    if (!ref) return;
    var api = window.OpenVibeViews;
    if (!api) return;
    var key = ref.service + ':' + ref.kind + ':' + ref.id;
    if (openedKey !== key) {
      openedKey = key;
      if (typeof api.open === 'function') { try { api.open(ref); } catch (e) { /* counting is optional */ } }
    }
    var el = root.querySelector('[data-wk-view-count]');
    if (!el || typeof api.countEl !== 'function') return;
    var viewsAttr = el.getAttribute('data-wk-views');
    var real = parse(el, 'data-wk-real-counts');
    // Real numbers only come from the server-verified owner render; the browser never asks Media for real stats.
    if (viewsAttr != null) {
      var counts = { views: Number(viewsAttr) };
      if (real) counts.real = real;
      try { api.countEl(el, ref, counts); } catch (e) { /* keep the server number */ }
      return;
    }
    if (typeof api.counts === 'function') {
      api.counts([ref]).then(function (map) {
        var c = map && map[key];
        if (c) { try { api.countEl(el, ref, c); } catch (e) { /* keep the server number */ } }
      });
    }
  }
  var tries = 0;
  function start() {
    if (!document.querySelector('[data-wk-open-ref]')) return;
    if (window.OpenVibeViews) { tries = 0; run(); return; }
    if (tries++ < 40) setTimeout(start, 150);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
  document.addEventListener('ov:boost:load', function () { tries = 0; start(); });
  // Shared tears its page-open timers and listeners down on pagehide: restart tracking when history restores the page.
  if (typeof window.addEventListener === 'function') {
    window.addEventListener('pageshow', function (e) {
      if (e && e.persisted) { openedKey = null; tries = 0; start(); }
    });
  }
})();
