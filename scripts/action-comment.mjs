#!/usr/bin/env node
/**
 * Posts or updates one PlumbCheck results comment on the current pull request.
 * Used by action.yml. Needs `pull-requests: write`; on fork pull requests the token
 * is read-only, so it warns and exits 0 instead of failing the job.
 */
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export const marker = key => `<!-- plumbcheck-report:${String(key).replace(/[^\w.-]/g, '_')} -->`;

export async function upsertComment({ token, repo, number, body, key = 'default', fetch: request = fetch, api = 'https://api.github.com' }) {
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'plumbcheck-action' };
  const tag = marker(key);
  const text = `${tag}\n${body}`.slice(0, 65_000);
  let existing = null;
  for (let page = 1; page <= 10 && !existing; page++) {
    const response = await request(`${api}/repos/${repo}/issues/${number}/comments?per_page=100&page=${page}`, { headers });
    if (!response.ok) return { ok: false, status: response.status };
    const comments = await response.json();
    existing = comments.find(c => c.body?.startsWith(tag)) ?? null;
    if (comments.length < 100) break;
  }
  const response = existing
    ? await request(`${api}/repos/${repo}/issues/comments/${existing.id}`, { method: 'PATCH', headers, body: JSON.stringify({ body: text }) })
    : await request(`${api}/repos/${repo}/issues/${number}/comments`, { method: 'POST', headers, body: JSON.stringify({ body: text }) });
  return { ok: response.ok, status: response.status, updated: Boolean(existing) };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [reportPath, key = 'default'] = process.argv.slice(2);
  try {
    const event = JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, 'utf8'));
    const number = event.pull_request?.number;
    if (!number) { console.log('PlumbCheck: not a pull request event; skipping the comment.'); process.exit(0); }
    const body = await readFile(reportPath, 'utf8');
    const result = await upsertComment({ token: process.env.GITHUB_TOKEN, repo: process.env.GITHUB_REPOSITORY, number, body, key });
    if (result.ok) console.log(`PlumbCheck: ${result.updated ? 'updated' : 'posted'} the results comment on #${number}.`);
    else console.log(`::warning title=PlumbCheck::Could not comment on the pull request (HTTP ${result.status}). Grant "pull-requests: write", or ignore this on pull requests from forks.`);
  } catch (error) {
    console.log(`::warning title=PlumbCheck::Could not comment on the pull request: ${error.message}`);
  }
}
