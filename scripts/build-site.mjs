// Builds the GitHub Pages site into dist/site: landing page, sample report,
// contract schema and the in-browser playground (the real Studio UI with the
// engine bundled; no server). Used by .github/workflows/pages.yml.
import { build } from 'esbuild';
import { mkdir, readFile, writeFile, copyFile, cp, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runSuite } from '../src/runner.js';
import { toHtml } from '../src/report.js';
import { loadExamples } from '../src/studio.js';
import { version } from '../src/version.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = resolve(root, process.argv[2] ?? 'dist/site');
await rm(out, { recursive: true, force: true });
await mkdir(resolve(out, 'playground'), { recursive: true });
await mkdir(resolve(out, 'schema'), { recursive: true });

const bundle = await build({ entryPoints: [resolve(root, 'playground/engine.js')], bundle: true, write: false, format: 'iife', globalName: 'PlumbCheckEngine', platform: 'browser', target: 'es2022', minify: true, alias: { 'node:util': resolve(root, 'src/portable-util.js') }, legalComments: 'none' });
const engine = bundle.outputFiles[0].text;
const examples = await loadExamples();
const initial = await runSuite(examples.regression);
const shim = await readFile(resolve(root, 'playground/shim.js'), 'utf8');
const safeJson = value => JSON.stringify(value).replace(/</g, '\u003c');

let page = (await toHtml(initial)).replace('data-studio="false"', 'data-studio="true"');
const banner = `<section class="playground-banner" aria-label="About this playground"><div><strong>PlumbCheck playground</strong> · everything runs in your browser. Edit the contract, press <b>Run this contract</b>, break an argument and watch the evidence change.</div><div class="playground-actions"><a class="button" href="https://github.com/stepan4002/plumbcheck#quick-start">Install: npx plumbcheck init</a><a class="button" href="https://github.com/stepan4002/plumbcheck">GitHub ★</a></div></section>`;
const style = `<style>.playground-banner{display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;padding:12px 16px;margin-bottom:16px;border-radius:12px;border:1px solid var(--border);background:var(--accent-soft);color:var(--accent-text);font-size:13.5px}.playground-actions{display:flex;gap:8px;flex-wrap:wrap}.playground .studio-only[data-tour="builder"],.playground [data-view="workspace"],.playground #welcome,.playground #local-note{display:none!important}</style>`;
// Function replacers: minified code contains `$'`-style sequences that string replacements would expand.
const inline = code => code.replace(/<\/script/gi, '<\/script');
const swap = (html, marker, text) => { if (!html.includes(marker)) throw new Error(`Template marker missing: ${marker}`); return html.replace(marker, () => text); };
page = swap(page, '</head>', `${style}\n<meta name="description" content="Try PlumbCheck in your browser: write a tool-call contract for an AI agent and see which calls pass, fail or get blocked.">\n</head>`);
page = swap(page, '<main id="main">', `<main id="main">\n${banner}`);
page = swap(page, '<script type="application/json" id="report-data">', `<script>${inline(engine)}</script>\n<script>window.__PLUMBCHECK_EXAMPLES__ = ${safeJson(examples)};</script>\n<script>${inline(shim)}</script>\n<script type="application/json" id="report-data">`);
page = swap(page, '<title>PlumbCheck — Test the work. Trust the agent.</title>', `<title>PlumbCheck playground · v${version}</title>`);
await writeFile(resolve(out, 'playground/index.html'), page);
await writeFile(resolve(out, 'report.html'), await toHtml(initial));
await copyFile(resolve(root, 'schema/contract-v1.schema.json'), resolve(out, 'schema/contract-v1.schema.json'));
await copyFile(resolve(root, 'docs/images/demo.gif'), resolve(out, 'demo.gif'));
await copyFile(resolve(root, 'docs/images/social-preview.png'), resolve(out, 'social-preview.png'));
await copyFile(resolve(root, 'site/index.html'), resolve(out, 'index.html'));
await cp(resolve(root, 'site/blog'), resolve(out, 'blog'), { recursive: true });
await writeFile(resolve(out, '.nojekyll'), '');
console.log(`Site → ${out} (playground ${Math.round(page.length / 1024)} KB, engine ${Math.round(engine.length / 1024)} KB)`);
