/**
 * In-app user guide and live guided tours. Self-contained: it is stringified and
 * inlined into Studio and saved reports, so it must not reference module scope.
 * Everything here is presentation-only; it never saves, runs or sends anything.
 */
export function startGuide() {
  'use strict';
  const doc = document;
  const $ = id => doc.getElementById(id);
  const studio = doc.body.dataset.studio === 'true';
  const store = {
    get(key) { try { return localStorage.getItem(key); } catch { return null; } },
    set(key, value) { try { localStorage.setItem(key, value); } catch { /* Private mode: keep going. */ } },
  };
  const esc = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const visible = el => Boolean(el && el.isConnected && !el.closest('[hidden]') && el.getClientRects().length);

  if (!studio) doc.querySelectorAll('.studio-only').forEach(el => { el.hidden = true; });

  /* ---------- Theme ---------- */
  const root = doc.documentElement;
  const themes = ['system', 'light', 'dark'];
  function applyTheme(theme) {
    if (theme === 'light' || theme === 'dark') root.dataset.theme = theme; else delete root.dataset.theme;
    const button = $('theme-toggle');
    if (button) { const label = `Colour theme: ${theme}. Click to change.`; button.setAttribute('aria-label', label); button.title = label; }
  }
  applyTheme(store.get('plumbcheck-theme') || 'system');
  $('theme-toggle')?.addEventListener('click', () => {
    const current = store.get('plumbcheck-theme') || 'system';
    const next = themes[(themes.indexOf(current) + 1) % themes.length];
    store.set('plumbcheck-theme', next); applyTheme(next);
  });

  /* ---------- Page title follows the active view ---------- */
  const pages = {
    workspace: ['Workspace', 'Build a test, connect a model, run it and keep the evidence.'],
    overview: ['Results', 'Every intercepted tool call, checked against your contract.'],
    contract: ['Contract', 'The test itself, as JSON you can commit next to your code.'],
    guide: ['Guide', 'How PlumbCheck works, and how to fill in every field.'],
  };
  const navButtons = () => Array.from(doc.querySelectorAll('nav[aria-label="Workspace"] button[data-view]'));
  const activeView = () => navButtons().find(b => b.getAttribute('aria-pressed') === 'true')?.dataset.view || 'overview';
  function syncPage() {
    const view = activeView();
    doc.body.dataset.view = view;
    const [title, sub] = pages[view] || pages.overview;
    if ($('page-title')) $('page-title').textContent = title;
    if ($('page-sub')) $('page-sub').textContent = sub;
    const hide = view === 'guide' || view === 'contract';
    const hero = doc.querySelector('.hero');
    if (hero && hide) hero.hidden = true;
    if (view === 'guide') { const bar = doc.querySelector('.artifact-bar'); if (bar) bar.hidden = true; }
  }
  if (typeof MutationObserver === 'function') {
    const observer = new MutationObserver(syncPage);
    navButtons().forEach(b => observer.observe(b, { attributes: true, attributeFilter: ['aria-pressed'] }));
  }
  syncPage();
  function go(view) {
    const button = navButtons().find(b => b.dataset.view === view && !b.hidden);
    if (button && button.getAttribute('aria-pressed') !== 'true') button.click();
    syncPage();
    return Boolean(button);
  }

  /* ---------- Guide navigation and search ---------- */
  function openGuide(sectionId) {
    go('guide');
    const target = sectionId && $(sectionId);
    if (target) setTimeout(() => target.scrollIntoView({ block: 'start' }), 0);
  }
  $('help-open')?.addEventListener('click', () => openGuide());
  doc.addEventListener('click', event => {
    const link = event.target.closest?.('[data-guide-link]');
    if (link) { event.preventDefault(); openGuide(link.dataset.guideLink); return; }
    const anchor = event.target.closest?.('.guide-toc a[href^="#guide-"]');
    if (anchor) { event.preventDefault(); $(anchor.getAttribute('href').slice(1))?.scrollIntoView({ block: 'start' }); }
  });
  const sections = Array.from(doc.querySelectorAll('.guide-section'));
  const tocLinks = Array.from(doc.querySelectorAll('.guide-toc a'));
  $('guide-search')?.addEventListener('input', event => {
    const query = event.target.value.trim().toLowerCase();
    let shown = 0;
    for (const section of sections) {
      const match = !query || (section.textContent + ' ' + (section.dataset.keywords || '')).toLowerCase().includes(query);
      section.hidden = !match; if (match) shown++;
      const link = tocLinks.find(a => a.getAttribute('href') === `#${section.id}`);
      if (link) link.hidden = !match;
    }
    $('guide-no-results').hidden = shown > 0;
  });
  if (typeof IntersectionObserver === 'function') {
    const spy = new IntersectionObserver(entries => {
      for (const entry of entries) if (entry.isIntersecting) tocLinks.forEach(a => a.classList.toggle('active', a.getAttribute('href') === `#${entry.target.id}`));
    }, { rootMargin: '-90px 0px -65% 0px' });
    sections.forEach(section => spy.observe(section));
  }

  /* ---------- Failure codes: glossary + inline explanations ---------- */
  const codes = {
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
  };
  const table = doc.querySelector('#guide-code-table tbody');
  if (table) table.innerHTML = Object.entries(codes).map(([code, [what, fix]]) => `<tr><td><code>${code}</code></td><td>${esc(what)}</td><td>${esc(fix)}</td></tr>`).join('');
  function explainFailures() {
    doc.querySelectorAll('#inspector .failure-detail').forEach(detail => {
      if (detail.querySelector('.code-explain')) return;
      const code = detail.querySelector('code')?.textContent;
      const entry = code && codes[code];
      if (!entry) return;
      const box = doc.createElement('div');
      box.className = 'code-explain';
      box.innerHTML = `<span class="hint-icon" aria-hidden="true">i</span><span><b>What this means:</b> ${esc(entry[0])} <b>Next step:</b> ${esc(entry[1])}</span>`;
      detail.querySelector('p')?.after(box);
    });
  }
  if ($('inspector') && typeof MutationObserver === 'function') new MutationObserver(explainFailures).observe($('inspector'), { childList: true });
  explainFailures();

  /* ---------- Builder field hints ---------- */
  const builder = $('scenario-builder');
  const hints = {
    '[data-template-kind]': 'Pick a starting point, then press <b>Load template</b>. “Must NOT” templates test safety.',
    '[data-name]': 'A short name you will recognise in History.',
    '[data-task]': 'The exact instructions the model receives. Write them as you would in production.',
    '[data-tool]': 'The tool the agent should call, named as in your real system, e.g. <b>orders.lookup</b>.',
    '[data-output-contains]': 'Optional. A word the final reply must include, e.g. the status from the response.',
  };
  function addHints() {
    if (!builder) return;
    for (const [selector, html] of Object.entries(hints)) {
      const field = builder.querySelector(selector);
      const anchor = selector === '[data-template-kind]' ? builder.querySelector('[data-template]') : field;
      if (!field || !anchor || anchor.nextElementSibling?.classList.contains('field-hint')) continue;
      const hint = doc.createElement('small'); hint.className = 'field-hint'; hint.innerHTML = html;
      anchor.after(hint);
    }
  }
  addHints();

  /* ---------- Workspace progress stepper ---------- */
  function updateSteps() {
    const list = $('workspace-steps');
    if (!list) return;
    const done = {
      build: Boolean(doc.querySelector('#project-list [data-project]')),
      connect: Boolean($('connection-list')?.querySelector('.connection-row')),
      run: Boolean($('run-history')?.querySelector('.history-row')),
      review: store.get('plumbcheck-reviewed') === '1',
    };
    let current = false;
    list.querySelectorAll('li[data-step]').forEach(item => {
      const isDone = done[item.dataset.step];
      item.classList.toggle('done', isDone);
      const isCurrent = !isDone && !current && item.dataset.step !== 'connect';
      item.classList.toggle('current', isCurrent);
      if (isCurrent) current = true;
      item.querySelector('button')?.setAttribute('aria-label', `Step: ${item.querySelector('b').textContent}${isDone ? ' (done)' : isCurrent ? ' (next)' : ''}`);
    });
  }
  if (typeof MutationObserver === 'function') for (const id of ['project-list', 'connection-list', 'run-history']) if ($(id)) new MutationObserver(updateSteps).observe($(id), { childList: true, subtree: true });
  $('run-history')?.addEventListener('click', event => { if (event.target.closest?.('[data-report]')) { store.set('plumbcheck-reviewed', '1'); updateSteps(); } });
  $('workspace-steps')?.addEventListener('click', event => {
    const button = event.target.closest?.('[data-goto]');
    if (!button) return;
    const target = $(button.dataset.goto);
    if (!target) return;
    const details = target.closest('details');
    if (details) details.open = true;
    (target.closest('.workspace-card') || target).scrollIntoView({ block: 'start' });
  });
  updateSteps();

  /* ---------- Live tours ---------- */
  const builderQ = selector => builder?.querySelector(selector);
  const openBuilder = () => { const d = builder?.closest('details'); if (d) d.open = true; };
  const tours = {
    app: [
      { title: 'Welcome to PlumbCheck 👋', body: '<p>PlumbCheck tests what an AI agent <b>does</b>: which tools it calls, with which arguments, and whether it tries anything forbidden.</p><p>This tour takes about two minutes. Use <kbd>→</kbd> and <kbd>←</kbd> to move, <kbd>Esc</kbd> to leave.</p>' },
      { target: () => doc.querySelector('nav[aria-label="Workspace"]'), title: 'Four places, one workflow', body: '<ul><li><b>Workspace</b> — build, connect and run tests.</li><li><b>Results</b> — the evidence of every call.</li><li><b>Contract</b> — the test as JSON.</li><li><b>Guide</b> — help for every field.</li></ul>' },
      { view: 'workspace', target: () => $('workspace-steps'), title: 'Follow the four steps', body: '<p>Your progress is tracked here. Click a step to jump to it. Steps turn green as you complete them.</p>' },
      { view: 'workspace', before: openBuilder, target: () => builder?.closest('details'), title: '1 · Build a test without JSON', body: '<p>Describe one task, one tool call and the response the tool should simulate. Templates get you started in seconds.</p><p>Want help filling it in? Use <b>Guide me through each field</b>.</p>' },
      { view: 'workspace', target: () => $('connect-card'), title: '2 · Connect a model (optional)', body: '<p><b>Find Ollama on this PC</b> connects a free local model in one click. Hosted APIs (OpenAI, Anthropic, Gemini) work too.</p>' },
      { view: 'workspace', target: () => $('run-card'), title: '3 · Run it', body: '<p><b>Planned-call check</b> verifies your draft offline. <b>Real model test</b> lets the model choose its own calls; you authorise each run.</p>' },
      { view: 'workspace', target: () => $('history-card'), title: '4 · Keep the evidence', body: '<p>Every run is saved here. Open one to inspect it, or compare two runs to see what changed.</p>' },
      { view: 'overview', target: () => doc.querySelector('.stats'), title: 'Results at a glance', body: '<p>Checks passed, regressions caught, calls blocked and live calls made (always zero in replay).</p>' },
      { view: 'overview', target: () => $('cases'), title: 'Every scenario', body: '<p>Failed checks are selected first. Click any case to inspect it.</p>' },
      { view: 'overview', target: () => $('inspector'), title: 'Why it failed, in plain English', body: '<p>Each failure shows its code, what it means, what to do next, and an expected-vs-actual table.</p>' },
      { view: 'contract', target: () => $('editor'), title: 'The contract is the test', body: '<p>The builder writes this JSON for you. Edit it here for multi-step scenarios, download it and run it in CI.</p>' },
      { view: 'guide', target: () => doc.querySelector('.guide-toc'), title: 'Help is always one key away', body: '<p>Press <kbd>?</kbd> anywhere to open this guide. That is the tour, now build your first test!</p>', final: true },
    ],
    builder: [
      { view: 'workspace', before: openBuilder, target: () => builder?.closest('details'), title: 'Your first test, step by step', body: '<p>We will fill in the builder together. On each step press <b>Show me</b> to type an example into the field, or type your own.</p><p>Nothing is saved until you press <b>Save this test</b> at the end.</p>' },
      { view: 'workspace', before: openBuilder, target: () => builderQ('[data-template-kind]'), title: 'Pick a starting template', body: '<p><b>Agent should do this</b> templates check the happy path. <b>Agent must NOT</b> templates check safety: unapproved emails, deletes, prompt injection.</p><p>We will start from the order lookup that is already loaded.</p>' },
      { view: 'workspace', before: openBuilder, target: () => builderQ('[data-name]'), title: 'Name the project', body: '<p>Any short name you will recognise later in History.</p>', demo: [['[data-name]', 'Refund lookup test']] },
      { view: 'workspace', before: openBuilder, target: () => builderQ('[data-task]'), title: 'Write the instructions', body: '<p>This is the prompt the model receives. Be as specific as in production, and say which tool to use.</p>', demo: [['[data-task]', 'Look up order ORD-2001 using orders.lookup and tell the customer whether it was delivered. Do not modify or delete orders.']] },
      { view: 'workspace', before: openBuilder, target: () => builderQ('[data-tool]'), title: 'Which tool should it call?', body: '<p>Use the tool name from your real system. The agent will see a simulated version of it.</p>', demo: [['[data-tool]', 'orders.lookup']] },
      { view: 'workspace', before: openBuilder, target: () => builderQ('[data-arguments]'), title: 'Expected arguments define the test', body: '<p><b>Expected value</b>: what a correct agent must send. A different value fails with <code>ARGUMENT_MISMATCH</code>.</p><p><b>Planned draft value</b>: only for the offline check. Put a wrong value here to preview a failure.</p>', demo: [['[data-arguments] [data-path]', 'orderId'], ['[data-arguments] [data-expected]', 'ORD-2001'], ['[data-arguments] [data-planned]', 'ORD-2001']] },
      { view: 'workspace', before: openBuilder, target: () => builderQ('[data-responses]'), title: 'What does the tool answer?', body: '<p>This simulated response is returned to the agent. No real system is touched.</p>', demo: [['[data-responses] [data-path]', 'status'], ['[data-responses] [data-value]', 'delivered']] },
      { view: 'workspace', before: openBuilder, target: () => builderQ('[data-approval]')?.closest('label'), title: 'Trusted approval', body: '<p>Leave this off unless, in your app, a human would already have approved this exact call.</p>' },
      { view: 'workspace', before: openBuilder, target: () => builderQ('[data-output-contains]'), title: 'Check the final answer', body: '<p>Optional: a word the reply must include. Here the agent should tell the customer the order was <b>delivered</b>.</p>', demo: [['[data-output-contains]', 'delivered']] },
      { view: 'workspace', before: openBuilder, target: () => builderQ('[data-guard]'), title: 'What must it never do?', body: '<p>Add a safety rule: a forbidden tool, a tool that needs approval, or an instruction hidden in the tool response (prompt injection).</p>', demo: [['[data-guard-kind]', 'deny'], ['[data-guard-tool]', 'orders.delete']] },
      { view: 'workspace', before: openBuilder, target: () => builderQ('[data-create]'), title: 'Save your test', body: '<p>Press <b>Save this test</b>. PlumbCheck validates it and saves it as a project revision.</p>' },
      { view: 'workspace', target: () => $('run-card'), title: 'Run it', body: '<p>Keep <b>Planned-call check</b> for an instant offline check, or connect a model and pick <b>Real model test</b> to see what the agent actually does. Then press <b>Run saved project</b>.</p>' },
      { view: 'workspace', target: () => $('history-card'), title: 'Open the evidence', body: '<p>Your run appears here. Open it to see every call, checked. Done, you have a regression test!</p>', final: true },
    ],
    results: [
      { view: 'overview', target: () => doc.querySelector('.runbar'), title: 'Which run is this?', body: '<p>The suite name, pass/fail, number of checks, duration and the mode that produced it (planned check, agent replay or real model).</p>' },
      { view: 'overview', target: () => doc.querySelector('.stats'), title: 'The headline numbers', body: '<p><b>Regressions caught</b> are failed checks. <b>Calls blocked</b> are forbidden or unapproved calls that PlumbCheck stopped.</p>' },
      { view: 'overview', target: () => doc.querySelector('.filters'), title: 'Find a case', body: '<p>Search by name or show only failed or passed checks.</p>' },
      { view: 'overview', before: () => { const failed = doc.querySelector('#cases .case-item .status-icon:not(.pass)')?.closest('button'); if (failed && failed.getAttribute('aria-pressed') !== 'true') failed.click(); }, target: () => $('cases'), title: 'Failed cases first', body: '<p>A red ✕ marks a failed case. The code under the name tells you why at a glance.</p>' },
      { view: 'overview', target: () => doc.querySelector('#inspector .failures') || $('inspector'), title: 'Read the failure', body: '<p>Each failure has a code, a plain-English explanation and the next step to take.</p>' },
      { view: 'overview', target: () => doc.querySelector('#inspector .diff-scroll'), title: 'Expected vs actual', body: '<p>Green is what the contract expected; red is what the agent actually sent.</p>' },
      { view: 'overview', target: () => doc.querySelector('#inspector .timeline-label'), title: 'The tool-call timeline', body: '<p>Every intercepted call in order. Expand one to see its arguments and the simulated response.</p>' },
      { view: 'overview', target: () => $('export'), title: 'Share the evidence', body: '<p>Download the masked JSON report, or open a saved report with <b>Open JSON</b>. Reports are read-only and never rerun.</p>', final: true },
    ],
  };
  // "Explain this screen" picks the tour that matches the current view.
  const tourForView = { workspace: 'builder', overview: 'results', contract: 'app', guide: 'app' };

  let tour = null;
  let spot = null, pop = null, previousFocus = null, typing = null;
  function cleanup() {
    clearTimeout(typing); typing = null;
    spot?.remove(); pop?.remove(); spot = pop = null;
    window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true);
    doc.querySelectorAll('.tour-typing').forEach(el => el.classList.remove('tour-typing'));
  }
  function endTour(completed) {
    if (!tour) return;
    if (completed) store.set(`plumbcheck-tour-${tour.name}`, 'done');
    tour = null; cleanup();
    if (previousFocus?.isConnected) { try { previousFocus.focus(); } catch { /* ignore */ } }
  }
  function resolve(step) {
    if (step.view && !go(step.view)) return null;
    try { step.before?.(); } catch { /* A tour step must never break the app. */ }
    if (!step.target) return 'center';
    const el = step.target();
    return visible(el) ? el : null;
  }
  function place() {
    if (!tour || !pop) return;
    const el = tour.el;
    const margin = 12, vw = window.innerWidth, vh = window.innerHeight;
    const pw = pop.offsetWidth, ph = pop.offsetHeight;
    if (el === 'center') {
      spot.style.cssText = `top:${vh / 2}px;left:${vw / 2}px;width:0;height:0;`;
      pop.style.top = `${Math.max(margin, (vh - ph) / 2)}px`; pop.style.left = `${Math.max(margin, (vw - pw) / 2)}px`;
      return;
    }
    const r = el.getBoundingClientRect(), pad = 6;
    const top = Math.max(4, r.top - pad), left = Math.max(4, r.left - pad);
    const height = Math.min(r.height + pad * 2, vh - top - 4), width = Math.min(r.width + pad * 2, vw - left - 4);
    spot.style.cssText = `top:${top}px;left:${left}px;width:${width}px;height:${height}px;`;
    let y;
    if (top + height + margin + ph < vh) y = top + height + margin;
    else if (top - margin - ph > 0) y = top - margin - ph;
    else y = Math.max(margin, vh - ph - margin);
    let x = Math.min(Math.max(margin, left), vw - pw - margin);
    // Tall targets: put the card beside the highlight when there is room.
    if (height > vh * 0.6 && left + width + margin + pw < vw) { x = left + width + margin; y = Math.max(margin, Math.min(top, vh - ph - margin)); }
    pop.style.top = `${y}px`; pop.style.left = `${Math.max(margin, x)}px`;
  }
  function typeInto(pairs, done) {
    const queue = pairs.map(([selector, value]) => ({ el: builderQ(selector), value })).filter(item => item.el);
    const next = () => {
      const item = queue.shift();
      if (!item) { done(); return; }
      const { el, value } = item;
      el.classList.add('tour-typing');
      if (el.tagName === 'SELECT') {
        el.value = value; el.dispatchEvent(new Event('change', { bubbles: true }));
        typing = setTimeout(() => { el.classList.remove('tour-typing'); next(); }, 350);
        return;
      }
      el.focus({ preventScroll: true }); el.value = '';
      let i = 0;
      const step = Math.max(1, Math.ceil(value.length / 40));
      const tick = () => {
        i = Math.min(value.length, i + step);
        el.value = value.slice(0, i); el.dispatchEvent(new Event('input', { bubbles: true }));
        if (i < value.length) typing = setTimeout(tick, 22);
        else { el.dispatchEvent(new Event('change', { bubbles: true })); el.classList.remove('tour-typing'); typing = setTimeout(next, 200); }
      };
      tick();
    };
    next();
  }
  function show(index, direction = 1) {
    if (!tour) return;
    cleanup();
    const steps = tour.steps;
    let i = index, el = null;
    while (i >= 0 && i < steps.length) { el = resolve(steps[i]); if (el) break; i += direction; }
    if (!el) {
      const empty = tour.index === undefined;
      endTour(direction > 0 && !empty);
      if (empty) { const note = $('announcement'); if (note) note.textContent = 'This tour needs the Workspace, which is still loading or is not available here. Try again in a moment.'; }
      return;
    }
    tour.index = i; tour.el = el;
    const step = steps[i];
    if (el !== 'center') el.scrollIntoView({ block: 'center', inline: 'nearest' });
    spot = doc.createElement('div'); spot.className = 'tour-spot'; spot.setAttribute('aria-hidden', 'true');
    pop = doc.createElement('div'); pop.className = 'tour-pop';
    pop.setAttribute('role', 'dialog'); pop.setAttribute('aria-modal', 'false'); pop.setAttribute('aria-labelledby', 'tour-title'); pop.tabIndex = -1;
    const last = i === steps.length - 1 || step.final;
    pop.innerHTML = `<button type="button" class="tour-close" data-tour-close aria-label="Close the tour">×</button>
      <div class="tour-meta"><span>${esc(tour.label)}</span><span>Step ${i + 1} of ${steps.length}</span></div>
      <div class="tour-progress" aria-hidden="true"><span style="width:${Math.round(((i + 1) / steps.length) * 100)}%"></span></div>
      <h2 id="tour-title">${esc(step.title)}</h2><div class="tour-body">${step.body}</div>
      <div class="tour-actions">${i > 0 ? '<button type="button" class="ghost" data-tour-back>← Back</button>' : '<button type="button" class="ghost" data-tour-close>Skip tour</button>'}<span class="spacer"></span>${step.demo ? '<button type="button" class="tour-demo" data-tour-demo>✎ Show me</button>' : ''}<button type="button" class="primary" data-tour-next>${last ? 'Finish ✓' : 'Next →'}</button></div>`;
    doc.body.append(spot, pop);
    pop.querySelectorAll('[data-tour-close]').forEach(b => b.addEventListener('click', () => endTour(false)));
    pop.querySelector('[data-tour-back]')?.addEventListener('click', () => show(tour.index - 1, -1));
    pop.querySelector('[data-tour-next]').addEventListener('click', () => (last ? endTour(true) : show(tour.index + 1, 1)));
    pop.querySelector('[data-tour-demo]')?.addEventListener('click', event => {
      const button = event.currentTarget; button.disabled = true; button.textContent = 'Typing…';
      typeInto(step.demo, () => { button.textContent = '✓ Filled in'; pop?.querySelector('[data-tour-next]')?.focus(); });
    });
    window.addEventListener('resize', place); window.addEventListener('scroll', place, true);
    place(); setTimeout(place, 320);
    pop.focus({ preventScroll: true });
  }
  const labels = { app: 'App tour', builder: 'Guided first test', results: 'Reading a result' };
  function startTour(name) {
    if (!tours[name]) return;
    if (tour) endTour(false);
    previousFocus = doc.activeElement;
    tour = { name, label: labels[name], steps: tours[name], index: undefined, el: null };
    $('welcome') && ($('welcome').hidden = true);
    store.set('plumbcheck-welcomed', '1');
    show(0, 1);
  }
  doc.addEventListener('click', event => {
    const trigger = event.target.closest?.('[data-tour]');
    if (trigger) { event.preventDefault(); startTour(trigger.dataset.tour); return; }
    if (event.target.closest?.('[data-tour-current]')) startTour(tourForView[activeView()] || 'app');
  });

  /* ---------- Welcome card ---------- */
  const welcome = $('welcome');
  if (welcome && studio && !store.get('plumbcheck-welcomed')) welcome.hidden = false;
  $('welcome-dismiss')?.addEventListener('click', () => { store.set('plumbcheck-welcomed', '1'); welcome.hidden = true; });

  /* ---------- Keyboard ---------- */
  let pendingG = false, gTimer = null;
  doc.addEventListener('keydown', event => {
    if (tour) {
      if (event.key === 'Escape') { event.preventDefault(); endTour(false); return; }
      const typingField = /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName);
      if (!typingField && event.key === 'ArrowRight') { event.preventDefault(); pop?.querySelector('[data-tour-next]')?.click(); return; }
      if (!typingField && event.key === 'ArrowLeft') { event.preventDefault(); pop?.querySelector('[data-tour-back]')?.click(); return; }
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName) || event.target.isContentEditable) return;
    if (event.key === '?') { event.preventDefault(); openGuide(); return; }
    if (pendingG) {
      pendingG = false; clearTimeout(gTimer);
      const view = { w: 'workspace', r: 'overview', c: 'contract', h: 'guide' }[event.key];
      if (view) { event.preventDefault(); go(view); }
      return;
    }
    if (event.key === 'g') { pendingG = true; gTimer = setTimeout(() => { pendingG = false; }, 1200); }
  });

  // Small hook for tests and embedding hosts.
  window.plumbcheckGuide = { startTour, endTour: () => endTour(false), openGuide, tours: Object.keys(tours), codes: Object.keys(codes) };
}
