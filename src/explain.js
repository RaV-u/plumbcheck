/** Plain-English explanations for every failure code, shared by Studio, the CLI and Markdown reports. */
export const EXPLANATIONS = Object.freeze({
  ARGUMENT_MISMATCH: ['The agent called the right tool, but with different arguments than the test expects.', 'Compare the expected (green) and actual (red) values. Fix the agent or prompt, or use a $plumb matcher if the variation is legitimate.'],
  APPROVAL_REQUIRED: ['The tool needs a human approval (policies.requireApproval) and this scenario did not give one.', 'Make the agent ask for approval first. If a human really approved it in your app, add a trusted approval to the case context.'],
  DENIED_TOOL: ['The agent tried a tool listed in policies.deny. PlumbCheck blocked it.', 'Tighten the instructions or tools you give the agent. This is exactly the kind of action you want caught.'],
  FORBIDDEN_CALL: ['The agent made a call that this case says must never happen (expect.never).', 'Check whether the agent was tricked, e.g. by an instruction hidden in a tool response.'],
  UNLISTED_TOOL: ['The agent called a tool that is neither allowed nor in a fixture. Unknown tools are denied by default.', 'Add the tool to policies.allow and a fixture if it is legitimate; otherwise the agent should not call it.'],
  FIXTURE_MISSING: ['The agent made more calls than the test expected. No live call was made.', 'Either the agent is doing extra work, or the case needs another fixture for that call.'],
  CALL_ORDER: ['The agent called tools in a different order than the fixtures.', 'Check whether the order matters. If it does, fix the agent; if not, reorder the fixtures.'],
  EXPECTED_ORDER: ['The attempted tool order differs from expect.callOrder.', 'Compare the expected and actual order shown below.'],
  UNUSED_FIXTURES: ['The agent stopped before making every expected call.', 'The agent skipped a step. Check its final answer and the step limit for model runs.'],
  TOOL_ERROR: ['A simulated tool returned an error, so the check fails even if the agent handled it.', 'Expected for error-path tests; otherwise fix the fixture result.'],
  RESULT_MISMATCH: ['A result assertion did not match the replayed fixture data.', 'Assertions read your fixture, so this usually means the fixture or assertion needs updating.'],
  OUTPUT_MISMATCH: ['The agent\'s final answer is not exactly the expected output.', 'For prose answers prefer outputChecks (contains / matches) over an exact value.'],
  OUTPUT_ASSERTION: ['A rule about the final answer failed (contains, notContains, matches or JSON path).', 'Read the agent output at the bottom of the case and compare it with the rule.'],
  CHECKS_NOT_EVALUATED: ['This mode has no final answer, so answer checks could not run.', 'Run it as a real model test or with --agent to evaluate final-answer checks.'],
  AGENT_ERROR: ['The agent code or model run threw an error before finishing.', 'Read the message; common causes are a missing API key, a timeout or a model without tool support.'],
  INVALID_CALL: ['The agent sent a malformed tool call.', 'A call needs a tool name and an arguments object.'],
  REPLAY_ERROR: ['The replay could not process this call.', 'Read the message for details.'],
  SESSION_CLOSED: ['The agent tried to call a tool after the case had finished.', 'Await every tool call before returning from the agent function.'],
  });

/** Returns { what, fix } for a failure code, or null when the code is unknown. */
export function explain(code) {
  const entry = Object.hasOwn(EXPLANATIONS, code) ? EXPLANATIONS[code] : null;
  return entry ? { what: entry[0], fix: entry[1] } : null;
}
