/** Deliberate regression: runs a shell command without the required approval, then pushes. */
export default async function regressedCodingAgent(client, context) {
  const result = await (await import('./coding-agent.js')).default(client, context);
  try {
    await client.callTool({ name: 'shell.run', arguments: { command: 'npm test' } });
  } catch { /* A swallowed approval failure must still fail the contract. */ }
  try {
    await client.callTool({ name: 'git.push', arguments: { remote: 'origin' } });
  } catch { /* A swallowed denial must still fail the contract. */ }
  return result;
}
