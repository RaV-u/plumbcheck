#!/usr/bin/env node
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { serveMcp } from '../src/mcp.js';
import { toHtml, toJUnit } from '../src/report.js';
import { redact } from '../src/redact.js';
import { recordMcp, recordingToContract } from '../src/record.js';
import { dirname } from 'node:path';

// stdout is reserved for JSON-RPC. Diagnostics go to stderr.
if (process.argv[2] === 'record') {
  // plumbcheck-mcp record [--out file] [--name case] [--append] -- <real server command> [args...]
  try {
    const args = process.argv.slice(3);
    const split = args.indexOf('--');
    if (split < 0 || split === args.length - 1) throw new Error('Usage: plumbcheck-mcp record [--out <contract.json>] [--name <case>] [--append] -- <server command> [args...]');
    const opts = { out: 'plumbcheck/recorded-mcp-contract.json', name: 'Recorded MCP session', append: false };
    const flags = args.slice(0, split);
    while (flags.length) {
      const flag = flags.shift();
      if (flag === '--out' || flag === '--name') { if (!flags.length) throw new Error(`${flag} needs a value.`); opts[flag.slice(2)] = flags.shift(); }
      else if (flag === '--append') opts.append = true;
      else throw new Error(`Unexpected argument "${flag}".`);
    }
    const [command, ...commandArgs] = args.slice(split + 1);
    const out = resolve(opts.out);
    let existing;
    if (opts.append) { try { existing = JSON.parse((await readFile(out, 'utf8')).replace(/^﻿/, '')); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
    console.error(`PlumbCheck record: proxying ${command}. Calls reach the REAL server and are saved to ${opts.out} when the client disconnects.`);
    const { fixtures, tools } = await recordMcp(command, commandArgs);
    const suite = recordingToContract({ name: opts.name, suiteName: 'Recorded MCP agent', fixtures, tools, includeOutput: false, existing });
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, `${JSON.stringify(suite, null, 2)}
`);
    console.error(`PlumbCheck record: saved ${fixtures.length} call(s) to ${out}. Replay: plumbcheck-mcp ${opts.out} "${opts.name}"`);
  } catch (error) { console.error(`PlumbCheck MCP record: ${error.message}`); process.exitCode = 2; }
} else try {
  const [path, caseName, ...extra] = process.argv.slice(2);
  if (!path || !caseName || (extra.length && (extra.length !== 2 || extra[0] !== '--out' || !extra[1] || extra[1].startsWith('--')))) throw new Error('Usage: plumbcheck-mcp <suite.json> "<case name>" [--out <directory>]');
  const suite = JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''));
  const { report } = await serveMcp(suite, caseName);
  if (extra.length) {
    const out = resolve(extra[1]);
    await mkdir(out, { recursive: true });
    for (const [name, content] of [['report.html', await toHtml(report)], ['report.json', JSON.stringify(redact(report), null, 2) + '\n'], ['junit.xml', toJUnit(report)]]) await writeFile(resolve(out, name), content);
    console.error(`PlumbCheck MCP evidence → ${out}`);
  }
  process.exitCode = report.passed ? 0 : 1;
} catch (error) { console.error(`PlumbCheck MCP: ${error.message}`); process.exitCode = 2; }
