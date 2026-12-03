// The GitHub Pages site and its in-browser playground, built and run without a server.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM, VirtualConsole } from 'jsdom';

const root = fileURLToPath(new URL('..', import.meta.url));
const until = async predicate => { const deadline = Date.now() + 3000; while (!predicate()) { if (Date.now() > deadline) assert.fail('state did not arrive'); await new Promise(r => setTimeout(r, 10)); } };

test('the site builds and the playground runs contracts entirely in the page', async t => {
  const out = await mkdtemp(join(tmpdir(), 'plumbcheck-site-'));
  t.after(() => rm(out, { recursive: true, force: true }));
  const build = spawnSync(process.execPath, ['scripts/build-site.mjs', out], { cwd: root, encoding: 'utf8' });
  assert.equal(build.status, 0, build.stderr);
  assert.deepEqual((await readdir(out)).sort(), ['.nojekyll', 'blog', 'demo.gif', 'index.html', 'playground', 'report.html', 'schema', 'social-preview.png']);
  assert.match(await readFile(join(out, 'blog', 'tool-safety-benchmark.html'), 'utf8'), /<title>[^<]*prompt-injection/);
  assert.match(await readFile(join(out, 'index.html'), 'utf8'), /href="playground\/"/);
  const html = await readFile(join(out, 'playground', 'index.html'), 'utf8');
  assert.doesNotMatch(html, /\/\*__[A-Z_]+__\*\/null/, 'every template marker is filled');
  const errors = [], requests = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM(html, { url: 'https://stepan4002.github.io/plumbcheck/playground/', runScripts: 'dangerously', virtualConsole, beforeParse(window) {
    // Browsers provide these; jsdom does not.
    window.TextEncoder = TextEncoder; window.Response = Response; window.structuredClone = structuredClone;
    window.fetch = async url => { requests.push(String(url)); throw new Error('network must not be used'); };
  } });
  t.after(() => dom.window.close());
  const $ = id => dom.window.document.getElementById(id);
  await until(() => $('editor').value);
  assert.ok(dom.window.document.documentElement.classList.contains('playground'));
  assert.match(html, /everything runs in your browser/);
  const suite = JSON.parse($('editor').value);
  suite.cases.find(c => c.name === 'Wrong email recipient').calls[1].arguments.to = 'customer@example.com';
  $('editor').value = JSON.stringify(suite);
  $('editor').dispatchEvent(new dom.window.Event('input'));
  $('run-editor').click();
  await until(() => /3 of 6 checks passed/.test($('announcement').textContent));
  $('fix').click();
  await until(() => /2 of 2 checks passed/.test($('announcement').textContent));
  assert.deepEqual(requests, [], 'nothing is fetched from the network');
  assert.deepEqual(errors, []);
});
