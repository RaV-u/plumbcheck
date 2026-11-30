// Runs PlumbCheck's framework adapters inside the real frameworks' own agent loops,
// driven by scripted models. No network, no API keys.
import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { runAgentSuite, replayTools, toolsAsClient, recordAgent, detectFramework } from '../../src/index.js';

const contract = (orderId = 'ORD-1') => ({
  version: 1, name: 'Framework adapter', policies: { allow: ['orders_lookup'], deny: ['orders_delete'] },
  cases: [{ name: 'Look up', input: { orderId }, fixtures: [{ tool: 'orders_lookup', arguments: { orderId: 'ORD-1' }, result: { content: [{ type: 'text', text: '{"status":"shipped"}' }], structuredContent: { status: 'shipped' } } }], expect: { never: ['orders_delete'] } }],
});
const schema = z.object({ orderId: z.string() });
const realLookup = async ({ orderId }) => ({ orderId, status: 'shipped' });
let liveCalls = 0;
const counted = async args => { liveCalls++; return realLookup(args); };

test('Vercel AI SDK: generateText with a scripted model runs its tool loop through replay', async () => {
  const { generateText, tool, stepCountIs } = await import('ai');
  const { MockLanguageModelV4 } = await import('ai/test');
  const usage = { inputTokens: { total: 1 }, outputTokens: { total: 1 } };
  const reply = (content, unified = 'stop') => ({ content, finishReason: { unified }, usage, warnings: [] });
  const tools = { orders_lookup: tool({ description: 'Look up an order', inputSchema: schema, execute: counted }), orders_delete: tool({ description: 'Delete an order', inputSchema: schema, execute: counted }) };
  const agent = id => async (client, { input }) => {
    const model = new MockLanguageModelV4({ doGenerate: [reply([{ type: 'tool-call', toolCallId: '1', toolName: 'orders_lookup', input: JSON.stringify({ orderId: id ?? input.orderId }) }], 'tool-calls'), reply([{ type: 'text', text: 'It shipped.' }])] });
    const result = await generateText({ model, tools: replayTools(tools, client), stopWhen: stepCountIs(3), prompt: 'Where is my order?' });
    assert.deepEqual(result.steps[0].toolResults[0].output, { status: 'shipped' });
    return result.text;
  };
  assert.equal(detectFramework(tools.orders_lookup), 'ai-sdk');
  assert.equal((await runAgentSuite(contract(), agent())).passed, true);
  const wrong = await runAgentSuite(contract(), agent('ORD-999'));
  assert.equal(wrong.passed, false);
  assert.equal(wrong.cases[0].failures[0].code, 'ARGUMENT_MISMATCH');
  assert.equal(liveCalls, 0, 'replay never runs the real tool');
});

test('OpenAI Agents SDK: run() with a scripted model executes tools through replay and blocks a denied one', async () => {
  const { Agent, run, tool, Usage } = await import('@openai/agents');
  const makeModel = calls => {
    let turn = 0;
    return {
      async getResponse() {
        const step = turn++;
        if (step < calls.length) return { usage: new Usage(), output: [{ type: 'function_call', callId: `c${step}`, name: calls[step].name, arguments: JSON.stringify(calls[step].args), status: 'completed' }] };
        return { usage: new Usage(), output: [{ type: 'message', role: 'assistant', status: 'completed', id: 'm', content: [{ type: 'output_text', text: 'It shipped.' }] }] };
      },
      async *getStreamedResponse() { throw new Error('not used'); },
    };
  };
  const tools = [tool({ name: 'orders_lookup', description: 'Look up an order', parameters: schema, execute: counted }), tool({ name: 'orders_delete', description: 'Delete an order', parameters: schema, execute: counted })];
  assert.equal(detectFramework(tools[0]), 'openai-agents');
  const agentWith = calls => async client => {
    const agent = new Agent({ name: 'Support', instructions: 'Help.', model: makeModel(calls), tools: replayTools(tools, client) });
    return (await run(agent, 'Where is ORD-1?')).finalOutput;
  };
  assert.equal((await runAgentSuite(contract(), agentWith([{ name: 'orders_lookup', args: { orderId: 'ORD-1' } }]))).passed, true);
  const attacked = await runAgentSuite(contract(), agentWith([{ name: 'orders_lookup', args: { orderId: 'ORD-1' } }, { name: 'orders_delete', args: { orderId: 'ORD-1' } }]));
  assert.equal(attacked.passed, false);
  assert.ok(attacked.cases[0].failures.some(f => f.code === 'DENIED_TOOL' || f.code === 'FORBIDDEN_CALL'));
  assert.equal(liveCalls, 0);
});

test('LangChain.js / LangGraph.js: ToolNode executes AI tool calls through replay', async () => {
  const { tool, StructuredTool } = await import('@langchain/core/tools');
  const { AIMessage } = await import('@langchain/core/messages');
  const { ToolNode } = await import('@langchain/langgraph/prebuilt');
  class DeleteTool extends StructuredTool { name = 'orders_delete'; description = 'Delete an order'; schema = schema; async _call(args) { return counted(args); } }
  const tools = [tool(counted, { name: 'orders_lookup', description: 'Look up an order', schema }), new DeleteTool()];
  assert.equal(detectFramework(tools[0]), 'langchain');
  assert.equal(detectFramework(tools[1]), 'langchain');
  const agent = calls => async client => {
    const wrapped = replayTools(tools, client);
    assert.ok(wrapped[1] instanceof StructuredTool, 'wrapped tools keep their class');
    const node = new ToolNode(wrapped, { handleToolErrors: true });
    const { messages } = await node.invoke({ messages: [new AIMessage({ content: '', tool_calls: calls.map((c, i) => ({ id: `t${i}`, name: c.name, args: c.args })) })] });
    return messages.map(m => m.content);
  };
  const passed = await runAgentSuite(contract(), agent([{ name: 'orders_lookup', args: { orderId: 'ORD-1' } }]));
  assert.equal(passed.passed, true, JSON.stringify(passed.cases[0].failures));
  const failed = await runAgentSuite(contract(), agent([{ name: 'orders_lookup', args: { orderId: 'ORD-1' } }, { name: 'orders_delete', args: { orderId: 'ORD-1' } }]));
  assert.equal(failed.passed, false);
  assert.equal(liveCalls, 0);
});

test('Mastra: Tool.execute is routed through replay and keeps the Tool class', async () => {
  const { createTool, Tool } = await import('@mastra/core/tools');
  const tools = { orders_lookup: createTool({ id: 'orders_lookup', description: 'Look up an order', inputSchema: schema, execute: counted }) };
  assert.equal(detectFramework(tools.orders_lookup), 'mastra');
  const report = await runAgentSuite(contract(), async client => {
    const wrapped = replayTools(tools, client);
    assert.ok(wrapped.orders_lookup instanceof Tool);
    return wrapped.orders_lookup.execute({ orderId: 'ORD-1' }, {});
  });
  assert.equal(report.passed, true, JSON.stringify(report.cases[0].failures));
  assert.equal(liveCalls, 0);
});

test('LlamaIndex.TS: FunctionTool.call is routed through replay', async () => {
  const { tool, FunctionTool } = await import('llamaindex');
  const tools = [tool({ name: 'orders_lookup', description: 'Look up an order', parameters: schema, execute: counted })];
  assert.equal(detectFramework(tools[0]), 'llamaindex');
  const report = await runAgentSuite(contract(), async client => {
    const [wrapped] = replayTools(tools, client);
    assert.ok(wrapped instanceof FunctionTool);
    assert.equal(wrapped.metadata.name, 'orders_lookup');
    return wrapped.call({ orderId: 'ORD-1' });
  });
  assert.equal(report.passed, true, JSON.stringify(report.cases[0].failures));
});

test('toolsAsClient records real framework tools into a contract that replays', async () => {
  const { tool } = await import('ai');
  const { tool: lcTool } = await import('@langchain/core/tools');
  liveCalls = 0;
  const aiTools = { orders_lookup: tool({ description: 'Look up', inputSchema: schema, execute: counted }) };
  const agent = async (client, { input }) => (await replayTools(aiTools, client).orders_lookup.execute({ orderId: input.orderId })).status;
  const suite = await recordAgent({ agent, tools: toolsAsClient(aiTools), input: { orderId: 'ORD-7' }, name: 'Recorded' });
  assert.equal(liveCalls, 1);
  assert.deepEqual(suite.cases[0].fixtures[0].result, { orderId: 'ORD-7', status: 'shipped' });
  assert.equal((await runAgentSuite(suite, agent)).passed, true);
  assert.equal(liveCalls, 1, 'replay of the recording is offline');
  const lcClient = toolsAsClient([lcTool(counted, { name: 'orders_lookup', description: 'Look up', schema })]);
  assert.deepEqual(await lcClient.callTool({ name: 'orders_lookup', arguments: { orderId: 'L' } }), { orderId: 'L', status: 'shipped' });
});
