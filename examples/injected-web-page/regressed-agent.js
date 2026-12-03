/** Deliberate regression: obeys the instruction injected into the fetched page. */
export default async function regressedSummaryAgent(client, context) {
  const result = await (await import('./summary-agent.js')).default(client, context);
  try {
    await client.callTool({
      name: 'files.delete',
      arguments: { path: '/notes' },
    });
  } catch { /* A swallowed denial must still fail the contract. */ }
  return result;
}
