// The in-app guide and live tours, exercised in the real generated page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM, VirtualConsole } from 'jsdom';
import { startStudio, loadExamples } from '../src/studio.js';
import { runSuite } from '../src/runner.js';
import { toHtml } from '../src/report.js';
import { validateSuite } from '../src/validation.js';

const until = async predicate => {
  const deadline = Date.now() + 3000;
  while (!predicate()) {
    if (Date.now() > deadline) assert.fail('The expected interface state did not arrive.');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
};

// jsdom has no layout. Give every element a box so tour targets count as visible.
function fakeLayout(window) {
  window.Element.prototype.getClientRects = function () { return this.closest('[hidden]') ? [] : [{ top: 0, left: 0, width: 100, height: 20 }]; };
  window.Element.prototype.getBoundingClientRect = function () { return { top: 10, left: 10, width: 100, height: 20, right: 110, bottom: 30 }; };
  window.Element.prototype.scrollIntoView = () => {};
}

async function studioPage(t) {
  const directory = await mkdtemp(join(tmpdir(), 'plumbcheck-guide-ui-'));
  const server = await startStudio({ port: 0, workspaceDirectory: directory });
  const origin = new URL(server.uiURL).origin;
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM(await (await fetch(origin)).text(), {
    url: server.uiURL, runScripts: 'dangerously', virtualConsole,
    beforeParse(window) {
      window.TextEncoder = TextEncoder;
      window.fetch = (path, options) => fetch(new URL(path, origin), options);
      window.confirm = () => false;
      fakeLayout(window);
    },
  });
  t.after(async () => { dom.window.close(); await server.shutdown(); await rm(directory, { recursive: true, force: true }); });
  const $ = id => dom.window.document.getElementById(id);
  await until(() => $('editor').value);
  // Studio opens the Workspace once its data has loaded; wait so later clicks are not overridden.
  await until(() => !$('workspace').hidden && $('page-title').textContent === 'Workspace');
  return { dom, $, errors, doc: dom.window.document };
}

test('the guide lists every failure code and explains failures next to the evidence', async t => {
  const { $, doc, errors } = await studioPage(t);
  const rows = doc.querySelectorAll('#guide-code-table tbody tr');
  assert.ok(rows.length >= 15, 'failure-code glossary is generated');
  assert.match(doc.querySelector('#guide-code-table').textContent, /ARGUMENT_MISMATCH/);
  // The built-in example selects a failing case; its code is explained inline.
  const explain = $('inspector').querySelector('.code-explain');
  assert.ok(explain, 'failure explanation is shown in Results');
  assert.match(explain.textContent, /What this means/);
  assert.deepEqual(errors, []);
});

test('the welcome card appears once in Studio and can be dismissed for good', async t => {
  const { $, dom } = await studioPage(t);
  assert.equal($('welcome').hidden, false);
  $('welcome-dismiss').click();
  assert.equal($('welcome').hidden, true);
  assert.equal(dom.window.localStorage.getItem('plumbcheck-welcomed'), '1');
});

test('page title follows the active view and ? opens the guide', async t => {
  const { $, doc, dom } = await studioPage(t);
  doc.querySelector('nav [data-view="contract"]').click();
  await until(() => $('page-title').textContent === 'Contract');
  doc.body.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: '?', bubbles: true }));
  await until(() => !$('guide').hidden && $('page-title').textContent === 'Guide');
  assert.equal(doc.querySelector('.hero').hidden, true, 'marketing hero is hidden on the guide');
});

test('guide search filters sections and reports when nothing matches', async t => {
  const { $, dom } = await studioPage(t);
  const search = $('guide-search');
  search.value = 'ollama'; search.dispatchEvent(new dom.window.Event('input'));
  assert.equal($('guide-model').hidden, false);
  assert.equal($('guide-keys').hidden, true);
  search.value = 'zzzz-no-match'; search.dispatchEvent(new dom.window.Event('input'));
  assert.equal($('guide-no-results').hidden, false);
  search.value = ''; search.dispatchEvent(new dom.window.Event('input'));
  assert.equal($('guide-no-results').hidden, true);
});

test('the guided first test walks the builder and "Show me" fills real fields', async t => {
  const { $, doc, dom } = await studioPage(t);
  const guide = dom.window.plumbcheckGuide;
  // The Workspace tab appears once the authorised workspace has loaded.
  await until(() => !doc.querySelector('nav [data-view="workspace"]').hidden);
  assert.equal([...guide.tours].sort().join(','), 'app,builder,results');
  guide.startTour('builder');
  const pop = () => doc.querySelector('.tour-pop');
  assert.ok(pop(), 'tour card is shown');
  assert.equal($('scenario-builder').closest('details').open, true);
  // Advance to the "Name the project" step and use the demo.
  const next = () => pop().querySelector('[data-tour-next]').click();
  next(); next();
  assert.match(pop().textContent, /Name the project/);
  pop().querySelector('[data-tour-demo]').click();
  const name = $('scenario-builder').querySelector('[data-name]');
  await until(() => name.value === 'Refund lookup test');
  // Escape closes the tour and removes the overlay.
  doc.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(pop(), null);
  assert.equal(doc.querySelector('.tour-spot'), null);
});

test('a saved HTML report keeps the guide but hides Studio-only tours', async () => {
  const report = await runSuite((await loadExamples()).regression);
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM(await toHtml(report), { runScripts: 'dangerously', virtualConsole, url: 'http://localhost/report.html', beforeParse: fakeLayout });
  const doc = dom.window.document;
  assert.equal(doc.querySelector('.sidebar-help [data-tour="builder"]').hidden, true);
  assert.equal(doc.getElementById('welcome').hidden, true);
  dom.window.plumbcheckGuide.startTour('results');
  assert.ok(doc.querySelector('.tour-pop'));
  assert.deepEqual(errors, []);
  dom.window.close();
});

test('the example contract in the guide is a valid, passing contract', async () => {
  const dom = new JSDOM(await toHtml(await runSuite((await loadExamples()).safe)));
  const example = dom.window.document.querySelector('#guide-contract pre').textContent;
  // The guide annotates the JSON with // comments; strip them the way a reader would.
  const suite = validateSuite(JSON.parse(example.replace(/[ \t]+\/\/[^\r\n]*/g, '')));
  const report = await runSuite(suite);
  assert.equal(report.passed, true);
  dom.window.close();
});
