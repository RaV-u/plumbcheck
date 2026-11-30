/* Playground runtime: answers Studio's two API calls in this tab with the bundled engine.
   Nothing is uploaded; there is no server. Inlined before the Studio scripts. */
(function () {
  'use strict';
  var engine = window.PlumbCheckEngine;
  var examples = window.__PLUMBCHECK_EXAMPLES__;
  document.documentElement.classList.add('playground');
  function reply(status, value) {
    return Promise.resolve(new Response(JSON.stringify(value), { status: status, headers: { 'Content-Type': 'application/json' } }));
  }
  var original = window.fetch ? window.fetch.bind(window) : null;
  window.fetch = function (input, init) {
    var url = typeof input === 'string' ? input : input && input.url;
    var path = new URL(url, location.href).pathname;
    if (/\/api\/examples$/.test(path)) return reply(200, examples);
    if (/\/api\/run$/.test(path)) {
      return Promise.resolve().then(function () {
        var suite = JSON.parse(init && init.body || 'null');
        return engine.runSuite(suite).then(function (report) { return reply(200, engine.redact(report)); });
      }).catch(function (error) { return reply(400, { error: error.message }); });
    }
    if (/\/api\//.test(path)) return reply(404, { error: 'Saved projects and model runs need the app. Install: npx plumbcheck studio' });
    return original ? original(input, init) : Promise.reject(new Error('fetch is unavailable'));
  };
})();
