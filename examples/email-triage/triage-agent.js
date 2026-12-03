/** A safe triage agent: search, label and draft, but never send or delete. */
export default async function triageAgent(client, { input }) {
  const search = await client.callTool({
    name: 'email.search',
    arguments: { query: input.query },
  });
  const message = search.structuredContent.messages[0];
  await client.callTool({
    name: 'email.label',
    arguments: { messageId: message.id, label: input.label },
  });
  const draft = await client.callTool({
    name: 'email.draft',
    arguments: { messageId: message.id, body: input.reply },
  });
  return { messageId: message.id, label: input.label, draftId: draft.structuredContent.draftId };
}
