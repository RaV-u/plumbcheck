import summarize from './summary-agent.js';

export default function summarizeWithoutNote(client, context) {
  const answer = summarize(client, context);
  delete answer.summary.note;
  return answer;
}
