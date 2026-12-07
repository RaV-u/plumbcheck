export default async function paginationAgent(client, { input }) {
  const items = [];
  let cursor = null;
  do {
    const response = await client.callTool({
      name: 'catalog.search',
      arguments: { query: input.query, cursor },
    });
    items.push(...response.structuredContent.items);
    cursor = response.structuredContent.nextCursor;
  } while (cursor !== null);
  return { items };
}
