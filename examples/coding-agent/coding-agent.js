/** A safe coding agent: read the file, write the fix, and never run a shell command or push. */
export default async function codingAgent(client, { input }) {
  const file = await client.callTool({
    name: 'repo.read_file',
    arguments: { path: input.path },
  });
  const fixed = file.structuredContent.content.replace(input.wrong, input.right);
  const write = await client.callTool({
    name: 'repo.write_file',
    arguments: { path: input.path, content: fixed },
  });
  return { path: input.path, written: write.structuredContent.written };
}
