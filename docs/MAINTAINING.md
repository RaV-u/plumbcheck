# Maintaining PlumbCheck

## Daily triage bot

[`.github/workflows/daily-triage.yml`](../.github/workflows/daily-triage.yml) runs [`scripts/triage.mjs`](../scripts/triage.mjs) every day at 06:17 UTC, and on demand from **Actions → Daily triage → Run workflow** (tick *dry run* to only plan).

It keeps one issue, **Daily triage digest** (label `triage-digest`), rewritten each run. Start your maintainer session there:

| Section | What is in it |
| --- | --- |
| Needs a maintainer | Issues nobody on the team has answered, pull requests ready for review, Q&A discussions with no reply after 2 days |
| Blocked | Pull requests with failing CI or merge conflicts |
| Dependency updates | Dependabot PRs split into green minor/patch, green major or grouped (read the changelog), and pending |
| Waiting on others | `needs-info` and `stale` issues |
| What the bot did today | Every label, comment and closure it made, with the reason |

### Rules

All actions come from fixed rules, so the bot is predictable and auditable:

- **Labels**: suggests a type (`bug`, `enhancement`, `documentation`, `question`) for unlabelled issues and `area:*` labels from the text (titles only for pull requests). It only adds labels; it never removes ones a person set, except the bot's own `needs-info` / `stale` when the reporter replies.
- **New issues**: `needs-triage` until someone with write access comments. First-time reporters get one welcome comment.
- **Bug reports without a reproduction**: one comment asking for a minimal synthetic reproduction, plus `needs-info`.
- **Stale**: `needs-info` issues with no activity for 14 days get `stale` and a notice; 7 quiet days later they are closed as *not planned*. Any reply from the reporter clears the labels.
- **Pull requests**: one friendly nudge after 10 quiet days. Green Dependabot minor/patch bumps get `ready-to-merge`.
- **Never**: merges, approves, pushes, checks out or runs pull request code, or edits anyone's text.

Each bot comment carries a hidden `<!-- plumbcheck-triage:… -->` marker, so it is posted at most once.

### Optional AI summary

If the repository secret `ANTHROPIC_API_KEY` is set, the digest starts with a short prioritised summary written by Claude (`claude-opus-5-5`). The model only receives titles and short excerpts, is told that this text is untrusted, and decides nothing: its output goes into the digest only, with mentions and HTML neutralised. Without the secret everything else works the same.

### Run it locally

```sh
GITHUB_TOKEN=$(gh auth token) npm run triage -- --dry-run
```

`--dry-run` prints the planned actions and the digest without changing anything.

### Change the rules

Edit the constants and `plan*` functions at the top of `scripts/triage.mjs`; they are pure functions covered by `test/triage.test.js`.
