// Builds the `plumbcheck` Python package source tree into dist/python (then
// `python -m build dist/python` makes the sdist and wheel). The package carries the
// fixture MCP server bundled into one file, so `pip install plumbcheck` needs only
// Node.js 22+ on PATH: no npm install. Used by .github/workflows/pypi.yml.
import { build } from 'esbuild';
import { mkdir, readFile, writeFile, copyFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = resolve(root, process.argv[2] ?? 'dist/python');
const { version, description } = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
const pkg = resolve(out, 'plumbcheck');

await rm(out, { recursive: true, force: true });
await mkdir(resolve(pkg, '_server', 'bin'), { recursive: true });
await mkdir(resolve(pkg, '_server', 'web'), { recursive: true });

// One-file server. report.js reads ../web/index.html next to it, so keep that layout.
await build({
  entryPoints: [resolve(root, 'bin/plumbcheck-mcp.js')], outfile: resolve(pkg, '_server/bin/plumbcheck-mcp.mjs'),
  bundle: true, platform: 'node', format: 'esm', target: 'node22', legalComments: 'none',
  banner: { js: "import { createRequire as __plumbcheckRequire } from 'node:module'; const require = __plumbcheckRequire(import.meta.url);" },
});
await copyFile(resolve(root, 'web/index.html'), resolve(pkg, '_server/web/index.html'));
await writeFile(resolve(pkg, '_server/package.json'), JSON.stringify({ type: 'module', private: true }) + '\n');

const adapter = await readFile(resolve(root, 'adapters/python/plumbcheck.py'), 'utf8');
if (!adapter.includes(`__version__ = "${version}"`)) throw new Error(`adapters/python/plumbcheck.py is not at ${version}. Run npm run version:set first.`);
await writeFile(resolve(pkg, '__init__.py'), adapter);
await writeFile(resolve(pkg, 'frameworks.py'), '"""Alias of plumbcheck_frameworks: `from plumbcheck.frameworks import replay_tools`."""\nfrom plumbcheck_frameworks import *  # noqa: F401,F403\nfrom plumbcheck_frameworks import __all__  # noqa: F401\n');
await writeFile(resolve(pkg, 'py.typed'), '');
await copyFile(resolve(root, 'adapters/python/plumbcheck_frameworks.py'), resolve(out, 'plumbcheck_frameworks.py'));
await copyFile(resolve(root, 'adapters/python/README.md'), resolve(out, 'README.md'));
await copyFile(resolve(root, 'LICENSE'), resolve(out, 'LICENSE'));

await writeFile(resolve(out, 'pyproject.toml'), `[build-system]
requires = ["setuptools>=77"]
build-backend = "setuptools.build_meta"

[project]
name = "plumbcheck"
version = "${version}"
description = ${JSON.stringify(`${description} Python client and agent-framework adapters.`)}
readme = "README.md"
license = "MIT"
license-files = ["LICENSE"]
requires-python = ">=3.9"
dependencies = []
keywords = ["ai", "agents", "ai-agents", "llm", "testing", "agent-testing", "tool-calling", "function-calling", "prompt-injection", "mcp", "langchain", "langgraph", "crewai", "autogen", "pydantic-ai", "openai-agents", "smolagents", "llamaindex"]
classifiers = [
  "Development Status :: 5 - Production/Stable",
  "Intended Audience :: Developers",
  "Programming Language :: Python :: 3",
  "Topic :: Software Development :: Testing",
  "Topic :: Software Development :: Testing :: Mocking",
  "Topic :: Scientific/Engineering :: Artificial Intelligence",
  "Operating System :: OS Independent",
]

[project.urls]
Homepage = "https://github.com/stepan4002/plumbcheck"
Documentation = "https://github.com/stepan4002/plumbcheck/blob/main/docs/FRAMEWORKS.md"
Changelog = "https://github.com/stepan4002/plumbcheck/blob/main/CHANGELOG.md"
Issues = "https://github.com/stepan4002/plumbcheck/issues"
Playground = "https://stepan4002.github.io/plumbcheck/playground/"

[tool.setuptools]
packages = ["plumbcheck"]
py-modules = ["plumbcheck_frameworks"]
include-package-data = false

[tool.setuptools.package-data]
plumbcheck = ["py.typed", "_server/package.json", "_server/bin/*.mjs", "_server/web/*.html"]
`);
console.log(`Python package source for plumbcheck ${version} written to ${out}`);
