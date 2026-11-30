// Framework adapters without the frameworks: shape detection and result handling.
// The real frameworks are exercised in compat/frameworks and compat/python.
import test from 'node:test';
import assert from 'node:assert/strict';
import { detectFramework, replayTools, toolResultValue, toolsAsClient } from '../src/adapters.js';

const client = { calls: [], async callTool(request) { this.calls.push(request); return { structuredContent: { ok: request.name } }; } };

test('tools are recognised by shape and keep their collection shape when wrapped', async () => {
  const ai = { description: 'x', inputSchema: {}, execute: async () => 'live' };
  const oa = { type: 'function', name: 'b', invoke: async () => 'live', parameters: {} };
  assert.equal(detectFramework(ai), 'ai-sdk');
  assert.equal(detectFramework(oa), 'openai-agents');
  assert.equal(detectFramework({ foo: 1 }), null);
  const record = replayTools({ a: ai }, client);
  assert.deepEqual(Object.keys(record), ['a']);
  assert.deepEqual(await record.a.execute({ q: 1 }), { ok: 'a' });
  const [wrapped] = replayTools([oa], client);
  assert.deepEqual(await wrapped.invoke({}, '{"q":2}'), { ok: 'b' });
  assert.deepEqual(client.calls, [{ name: 'a', arguments: { q: 1 } }, { name: 'b', arguments: { q: 2 } }]);
  assert.throws(() => replayTools([{ name: 'x', foo: 1 }], client), /not from a supported framework/);
  assert.throws(() => replayTools([{ foo: 1 }], client), /Cannot determine/);
  assert.throws(() => replayTools([ai], {}), /callTool/);
});

test('MCP-shaped results are unwrapped, errors throw, plain values pass through', () => {
  assert.deepEqual(toolResultValue({ structuredContent: { s: 1 }, content: [] }), { s: 1 });
  assert.deepEqual(toolResultValue({ content: [{ type: 'text', text: '{"s":2}' }] }), { s: 2 });
  assert.equal(toolResultValue({ content: [{ type: 'text', text: 'plain' }] }), 'plain');
  assert.throws(() => toolResultValue({ isError: true, content: [{ type: 'text', text: 'nope' }] }), /nope/);
  assert.deepEqual(toolResultValue({ status: 'shipped' }), { status: 'shipped' });
});

test('toolsAsClient runs the real tools by name', async () => {
  const real = toolsAsClient({ lookup: { description: 'x', inputSchema: {}, execute: async args => ({ live: args.id }) } });
  assert.deepEqual(await real.callTool({ name: 'lookup', arguments: { id: 7 } }), { live: 7 });
  await assert.rejects(real.callTool({ name: 'missing', arguments: {} }), /Unknown tool/);
});
