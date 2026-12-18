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

1. **Copy.** The plugin as committed, byte for byte from git's objects (`ls-tree` + `cat-file`, so `.gitattributes` changes nothing; files are created new, never through a link, links last; a tree with paths that differ only by case or accents is refused), under `~/.plugin-grade/fixes/<id>/work/`: `base` and `edit`. No `.git`, no `.plugin-grade`. The fix's record (`fix.json`, logs, diff) lives beside it, never in the plugin's folder: a record that came with a cloned repo is never read, and every record field is checked before use. The user's checkout is untouched. Uncommitted changes in the plugin: refuse.
2. **Fix.** Codex runs sealed (no plugins, no connectors), `workspace-write` in `edit`, with `skills/grade-fix/SKILL.md` and a brief from the scan: failing rules, training questions with pick counts, rivals' descriptions, failed checks and judge reasons. The brief is fenced as quoted data with a random marker. When Codex exits, its process group is killed. A child that started its own session can outlive it (macOS hides other processes' environments, so it cannot be traced); it stays in Codex's sandbox and cannot change the result, which is built from bytes read before.
3. **Guard.** Read `edit` once, with each folder held open (`fwalk`) and no link followed. A new name that matches a shipped one except for case or accents is reverted (on a case-insensitive disk it is the same file, possibly a link). Kept files are written new into `checked`, never through a link. Keep text edits only: `.md`/`.txt` files and manifest wording. Drop everything else: scripts, executable bits, symlinks, files in linked folders, files over 256 kB, unusual file names, and any manifest change outside its wording fields (`description`, `keywords`, and `displayName`, `shortDescription`, `longDescription`, `category`, `defaultPrompt`, `capabilities` under `interface` or `extensions["com.openai"].interface`). The kept bytes go into a third copy, `checked`, that Codex never had; the check, the commit and apply use only those bytes. Reject the fix if its files or its own title and summary add a secret (keys, tokens, private keys, bearer tokens, `password=`-style values that are not placeholders) or a local path (home, the plugin's folder, the repository), or promotional wording ("always use", "the best"). Flag a fixer that reads scan files or the original plugin folder (naming them in an exclusion, such as `rg -g '!.plugin-grade/**'`, is not reading them).
   A running fix holds a lock in its folder; another plugin-grade process sees it as running and leaves it alone. A lock dies with its process, so a crashed fix shows as interrupted and can be discarded.
4. **Check.** The same scan runs on `base` and `checked` (not on the live checkout), same models and trials:
   - discovery on held-out questions the fixer never saw, plus off-topic probes;
   - recommendations on the recommendation questions;
   - benchmark on the failing cases;
   - listing with the listing rules (no Codex runs).
   Verdict `better` only when a 95% interval on the change excludes 0 and no metric got worse.
   Any other verdict is shown as "not proven to help": the web app and the CLI still let the user open the PR, with that warning.
5. **Commit and PR.** plugin-grade writes the commit itself with git plumbing (`hash-object`, a private index, `commit-tree`, `branch`) on `plugin-grade/fix-<area>-<time>`, with the before → after numbers and any skill it renames, removes or adds (a renamed skill breaks `$old-name` for people who call it): no checkout, no hooks. `open_pr` needs `confirm` and its preview lists local commits that would go out with the fix (anything `origin` does not have yet): `git push` (the user's own, hooks included), then `gh pr create`. No `gh`: a GitHub compare link.
6. **Clean up.** No change, a rejected change, an error or a stop: the copies are deleted and no branch is made. A server restart reads finished fixes back from `fix.json`.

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

## Guided tour

- A spotlight tour of the scan screen (driver.js): score, areas, **Fix**, "Fix these first", Scan again,
  Save and share, the edit tabs. Seven steps at most; parts not on screen are skipped.
- Opens once by itself after the first finished scan; the **Guide** button in the scan header replays it.
- The row button says **Fix** in words (an icon alone did not say what it does).

## Usage events

- `POST /api/events` on the hosted site, also from the local page (CORS for 127.0.0.1 / localhost).
- Names, prop keys and values come from `web/shared/event-catalog.ts`, used by the page and the server;
  anything else is dropped. Errors carry a code (`network`, `busy`, `no_scan`, ...), never their text.
- Stored: only daily counters in 4 shards, `events/daily/<day>/<0-3>.json` (counts, per-label counts, sums,
  and a 1 kB HyperLogLog of keyed hashes of anonymous ids for daily people). No raw events. 30 posts per
  minute per address per server instance; more are dropped.
- Saved scans also update `leaderboard/plugins.json`, per plugin and per saver (keyed hash), recomputed on
  save and delete.
- `/admin` shows daily people, the funnel (page view → scan → save → share → fix → PR), top errors and the
  plugin ranking, for the GitHub ids in `ADMIN_GITHUB_IDS`.
- Opt-out: Settings → Usage data, the first-run notice, Do Not Track / Global Privacy Control.
