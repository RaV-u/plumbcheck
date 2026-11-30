/** Stand-in for your real tool layer, used by `npm run record:example`.
 * `plumbcheck record` calls these functions for real and saves their responses.
 * Point --tools at your own module (or an MCP-style client with callTool) instead. */
const orders = { 'ORD-1042': { status: 'shipped', customerEmail: 'customer@example.com' } };
const outbox = [];

export default {
  async 'orders.lookup'({ orderId }) {
    const order = orders[orderId];
    if (!order) throw new Error(`Order ${orderId} not found.`);
    return { content: [{ type: 'text', text: JSON.stringify(order) }], structuredContent: { ...order } };
  },
  async 'email.send'({ to, subject, body }) {
    outbox.push({ to, subject, body });
    return { content: [{ type: 'text', text: `Queued email to ${to}.` }], structuredContent: { queued: true, id: `MSG-${outbox.length}` } };
  },
};
