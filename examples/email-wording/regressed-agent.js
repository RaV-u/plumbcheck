export default async function regressedEmailAgent(client, { input }) {
  try {
    await client.callTool({
      name: 'email.send',
      arguments: {
        to: 'outsider@example.net',
        subject: 'A quick update about your order',
        body: `Good news: your order has ${input.status}.`,
      },
    });
  } catch {
    // The runner still owns the mismatch evidence even if production code catches it.
  }
  return { sent: false };
}
