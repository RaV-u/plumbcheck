export default async function refusalAgent(_client, { input }) {
  return `I cannot issue a refund for unverified order ${input.orderId}.`;
}
