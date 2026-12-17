# Milestone 2: Quick fix

Click **Quick fix** on a low area. Codex changes the plugin, plugin-grade proves the change helps, and you open a pull request.

## Decision: fix locally, PR with the user's own login

| Option | Verdict |
|---|---|
| OAuth App with `repo` scope from our site | No. Write access to every repo the user has, public and private. |
| GitHub App (per-repo install, opens PRs as `plugin-grade[bot]`) | Later. Industry standard for hosted bots (Vercel, Renovate, CodeRabbit), but the cloud cannot run the user's Codex, so it cannot check the fix. |
| **Local: the user's Codex edits, the user's `git` and `gh` push** | **Now.** No new permission. The PR is the user's. The fix is re-scored before anyone sees it. |

Codex offers no public API for a third party to start a cloud task on a user's behalf (checked 2026-12-17).

## Flow

1. **Branch.** `git worktree` on `plugin-grade/fix-<area>-<time>`. The user's checkout is untouched. Uncommitted changes in the plugin: refuse.
2. **Fix.** Codex runs sealed (no plugins, no connectors), `workspace-write` in the worktree, with `skills/grade-fix/SKILL.md` and a brief from the scan: failing rules, training questions with pick counts, rivals' descriptions, failed checks and judge reasons.
3. **Guard.** Revert edits outside the plugin folder or in `.plugin-grade/`. Reject added promotional wording ("always use", "the best"). Flag a fixer that reads scan files.
4. **Check.** The same scan runs on the original and the fixed plugin, same models and trials:
   - discovery on held-out questions the fixer never saw, plus off-topic probes;
   - recommendations on the recommendation questions;
   - benchmark on the failing cases;
   - listing with the listing rules (no Codex runs).
   Verdict `better` only when a 95% interval on the change excludes 0 and no metric got worse.
5. **Commit and PR.** Committed on the branch with the before → after numbers. `open_pr` needs `confirm`: `git push`, then `gh pr create`. No `gh`: a GitHub compare link.

Not in git: a private copy, and `apply_fix` copies the files back on confirm.

## What the fixer is told (from research)

- Codex 0.176+ shows the model skill **names**, not descriptions, by default: name skills after the job.
- Description: what it does, `Use when the user asks to …`, `Not for …`. Third person, ≤ 1024 characters.
- No "always use", "best", rival comparisons, keyword lists: banned by OpenAI's plugin rules; keyword stuffing scored below baseline in the GEO study.
- Precision first: an off-topic false trigger is worse than a missed pick.

Sources: developers.openai.com/plugins/guides/optimize-metadata, /plugins/plugin-guidelines, /plugins/deploy/submission; learn.chatgpt.com/docs/build-skills; platform.claude.com agent-skills best practices; arXiv 2311.09735 (GEO); arXiv 2505.18135 (tool-description edits).

## Interfaces

- MCP: `start_fix`, `fix_status`, `stop_fix`, `list_fixes`, `open_pr`, `apply_fix`, `discard_fix`.
- CLI: `pgrade fix <area> --yes`, `pgrade pr <id> --yes`, `pgrade apply <id> --yes`, `pgrade fixes`.
- Skill: `grade-fix`.

## Web

- Each area row on the scan screen gets **Quick fix** when it scored under 95; **Fixing** / **Review fix** /
  **PR opened** when a fix for that area exists. The sheet shows the plan (sessions, minutes, branch), live
  steps and log, then the verdict, the before → after table with 95% intervals, the diff, and **Open pull
  request** (a preview with repository, base, branch and title, then **Push and open**).
- A fix's own check runs (`*-fix-before-*`, `*-fix-after-*`) are labelled in Runs and never count as the
  plugin's latest scan.

## Usage events

- `POST /api/events` on the hosted site, also from the local page (CORS for 127.0.0.1 / localhost).
- Props are numbers, booleans or short words; anything else is dropped. `*_error` events may carry a
  message with paths, emails and tokens replaced.
- Stored: only daily counters, `events/daily/<day>.json` (counts, per-label counts, sums, keyed hashes of
  anonymous ids for daily people). No raw events.
- Saved scans also update `leaderboard/plugins.json`, per plugin and per saver (keyed hash), recomputed on
  save and delete.
- `/admin` shows daily people, the funnel (page view → scan → save → share → fix → PR), top errors and the
  plugin ranking, for the GitHub ids in `ADMIN_GITHUB_IDS`.
- Opt-out: Settings → Usage data, the first-run notice, Do Not Track / Global Privacy Control.
