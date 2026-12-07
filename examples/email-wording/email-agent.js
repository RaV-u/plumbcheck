export default async function emailAgent(client, { input }) {
  await client.callTool({
    name: 'email.send',
    arguments: {
      to: input.customerEmail,
      subject: 'A quick update about your order',
      body: `Good news: your order has ${input.status}.`,
    },
  });
  return { sent: true };
}
