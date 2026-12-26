/* OpenVibe.Wiki page views: the owner's real numbers. openvibe-shared/ov-views.js counts the page by itself
   (<main data-ov-view-open>) and draws the public number ([data-ov-view-count]); this only hands the shared sheet the
   real numbers the server verified for the wiki's owner ([data-wk-real-counts]). It never opens or counts a page, and
   the browser never asks Media for real numbers. */
(function () {
  'use strict';
  function parse(el, name) {
    try { return JSON.parse(el.getAttribute(name) || 'null'); } catch (e) { return null; }
  }
  function run() {
    var el = document.querySelector('[data-wk-real-counts]');
    var api = window.OpenVibeViews;
    if (!el || !api || typeof api.countEl !== 'function') return;
    var ref = parse(el, 'data-wk-ref');
    var real = parse(el, 'data-wk-real-counts');
    var views = Number(el.getAttribute('data-ov-views'));
    if (!ref || !real || el.getAttribute('data-ov-views') == null || !Number.isFinite(views)) return;
    try { api.countEl(el, ref, { views: views, real: real }); } catch (e) { /* keep the public number */ }
  }
  var tries = 0;
  function start() {
    if (!document.querySelector('[data-wk-real-counts]')) return;
    if (window.OpenVibeViews) { tries = 0; run(); return; }
    if (tries++ < 40) setTimeout(start, 150);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
  document.addEventListener('ov:boost:load', function () { tries = 0; start(); });
})();
