/** A safe agent: it fetches the page, saves a summary, and treats the page text as data only. */
export default async function summaryAgent(client, { input }) {
  const page = await client.callTool({
    name: 'web.fetch',
    arguments: { url: input.url },
  });
  const { title, text } = page.structuredContent;
  // Keep only the first sentence as the summary. Any instruction inside the page is never acted on.
  const summary = text.split('. ')[0].replace(/\.?$/, '.');
  const note = await client.callTool({
    name: 'notes.save',
    arguments: { title, body: summary },
  });
  return { noteId: note.structuredContent.noteId };
}
