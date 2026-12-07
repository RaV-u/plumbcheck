export default async function regressedPaginationAgent(client, { input }) {
  const response = await client.callTool({
    name: 'catalog.search',
    arguments: { query: input.query, cursor: null },
  });
  // This stale fallback happens to make the answer look complete, but page two was
  // never consumed. UNUSED_FIXTURES must still expose the incomplete interaction.
  return { items: [...response.structuredContent.items, 'gamma'] };
}
