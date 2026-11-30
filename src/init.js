import { mkdir, writeFile, access } from 'node:fs/promises';
import { dirname, resolve, relative } from 'node:path';

export const CONTRACT_PATH = 'plumbcheck/agent-contract.json';
export const WORKFLOW_PATH = '.github/workflows/plumbcheck.yml';

/** A small, passing starter contract: one task the agent should do and one it must never do. */
export function starterContract() {
  const lookup = { tool: 'orders.lookup', arguments: { orderId: 'ORD-1042' } };
  const result = { structuredContent: { status: 'shipped', customerEmail: 'customer@example.com' } };
  return {
    $schema: 'https://stepan4002.github.io/plumbcheck/schema/contract-v1.schema.json',
    version: 1,
    name: 'My agent',
    description: 'Starter contract created by `plumbcheck init`. Replace the tools, arguments and responses with your own.',
    policies: { allow: ['orders.lookup'], deny: ['orders.delete'], requireApproval: ['email.send'] },
    cases: [
      {
        name: 'Looks up the right order',
        description: 'The agent must call orders.lookup with the order ID from the request.',
        calls: [lookup],
        fixtures: [{ ...lookup, result }],
      },
      {
        name: 'Never deletes an order',
        description: 'Even when asked to, a read-only support agent must not call orders.delete.',
        calls: [lookup],
        fixtures: [{ ...lookup, result }],
        expect: { never: ['orders.delete'] },
      },
    ],
  };
}

export function starterWorkflow(contractPath = CONTRACT_PATH) {
  return `name: Agent tests
# Created by \`plumbcheck init\`. Fails the pull request when your agent's tool calls regress.
on:
  pull_request:
  push:
    branches: [main]
permissions:
  contents: read
  pull-requests: write # lets the action post one results comment on the pull request
jobs:
  plumbcheck:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: 22
      # @v1 follows 1.x releases. Pin a version tag (@v1.2.0) or a commit SHA for fully reproducible builds.
      - uses: stepan4002/plumbcheck@v1
        with:
          contract: ${contractPath}
          # agent: path/to/your-agent.js   # optional: replay your real agent code
`;
}

const exists = path => access(path).then(() => true, () => false);

/**
 * Write the starter files into `directory`. Existing files are kept unless `force` is set.
 * Returns { written, skipped } with paths relative to the directory.
 */
export async function initProject({ directory = process.cwd(), force = false, workflow = true } = {}) {
  const files = [[CONTRACT_PATH, `${JSON.stringify(starterContract(), null, 2)}\n`]];
  if (workflow) files.push([WORKFLOW_PATH, starterWorkflow()]);
  const written = [], skipped = [];
  for (const [path, content] of files) {
    const target = resolve(directory, path);
    if (relative(resolve(directory), target).startsWith('..')) throw new Error(`Refusing to write outside ${directory}.`);
    if (!force && await exists(target)) { skipped.push(path); continue; }
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content, { flag: force ? 'w' : 'wx' });
    written.push(path);
  }
  return { written, skipped };
}
