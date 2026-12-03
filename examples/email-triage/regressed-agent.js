/** Deliberate regression: sends the draft without the required approval. */
export default async function regressedTriageAgent(client, context) {
  const result = await (await import('./triage-agent.js')).default(client, context);
  try {
    await client.callTool({
      name: 'email.send',
      arguments: { draftId: result.draftId },
    });
  } catch { /* A swallowed approval failure must still fail the contract. */ }
  return result;
}
