export default function summarize(_client, { input }) {
  return {
    summary: {
      status: 'ready',
      message: `${input.title} is ready for pickup.`,
      note: 'Collect it at the library desk.',
      locale: 'en'
    }
  };
}
