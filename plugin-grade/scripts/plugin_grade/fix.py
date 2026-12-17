"""Quick fix: change a plugin on its own branch, check the change on questions the fixer never saw, open a PR.

Steps, all on the user's machine with their own Codex login and git credentials:
1. prepare  a git worktree on a new branch (or a private copy when the plugin is not in git)
2. fixing   Codex edits the plugin there, following skills/grade-fix/SKILL.md and a brief built from
            the scan. The brief holds training questions only: held-out questions are never shown.
3. checking edits outside the plugin folder or inside .plugin-grade are reverted; reading the bench is flagged
4. verifying the same scan runs on the original and on the fixed plugin, on held-out questions, and the change
            gets a 95% interval (listing fixes are checked by the listing rules, with no Codex runs)
5. ready    the change is committed on the branch; open_pr pushes it and opens a pull request on confirm
"""
from __future__ import annotations

import json
import os
import re
import secrets
import shutil
import subprocess
import threading
import traceback
from collections import Counter
from datetime import datetime
from pathlib import Path

from . import bench as bench_mod
from . import lint as lint_mod
from . import plugin as plugin_mod
from . import score as score_mod
from .codexenv import AuthBridge, Home, feature_names, isolation_flags, kill_all, allow_new_sessions
from .runner import Options, Runner, plan

AREAS = ("listing", "discovery", "recommend", "benchmark")
ONLY = {"discovery": {"geo"}, "recommend": {"rec"}, "benchmark": {"bench"}}
METRICS = {"discovery": ("selection", "false_trigger"), "recommend": ("rec_share", "first_pick"),
           "benchmark": ("pass_k", "score")}
SKILL = Path(__file__).resolve().parents[2] / "skills" / "grade-fix" / "SKILL.md"
FIXER_TIMEOUT = 900
LOG_KEEP = 2000
DIFF_CAP = 200_000
SCHEMA = {
    "type": "object", "additionalProperties": False,
    "required": ["title", "summary", "changes", "no_change_reason"],
    "properties": {
        "title": {"type": "string", "description": "the change in under 70 characters, imperative"},
        "summary": {"type": "string", "description": "2-4 sentences: what was wrong, what changed, why it should help"},
        "changes": {"type": "array", "items": {"type": "object", "additionalProperties": False, "required": ["file", "why"],
                                               "properties": {"file": {"type": "string"}, "why": {"type": "string"}}}},
        "no_change_reason": {"type": ["string", "null"], "description": "why nothing was changed, or null"},
    },
}
PEEK = re.compile(r"\.plugin-grade|bench\.toml|results\.jsonl|summary\.json")


class FixError(Exception):
    pass


# --------------------------------------------------------------------------- git, as the user
def git(cwd: Path, *args: str, check: bool = True, timeout: int = 120) -> subprocess.CompletedProcess:
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0"}  # fail instead of waiting for a password nobody sees
    r = subprocess.run(["git", *args], cwd=cwd, env=env, capture_output=True, text=True, timeout=timeout)
    if check and r.returncode != 0:
        raise FixError(f"git {' '.join(args[:3])} failed: {(r.stderr or r.stdout).strip()[-400:]}")
    return r


def repo_of(root: Path) -> tuple[Path | None, Path]:
    r = git(root, "rev-parse", "--show-toplevel", check=False)
    if r.returncode != 0:
        return None, Path(".")
    top = Path(r.stdout.strip()).resolve()
    return top, root.resolve().relative_to(top)


def _under(rel: Path, path: str) -> bool:
    return str(rel) == "." or path == str(rel) or path.startswith(str(rel) + "/")


def uncommitted(top: Path, rel: Path) -> list[str]:
    out = git(top, "status", "--porcelain", "--untracked-files=all", "--", str(rel)).stdout.splitlines()
    return [l for l in out if ".plugin-grade" not in l]


def github_repo(url: str) -> str | None:
    m = re.search(r"github\.com[:/]+([^/\s]+)/([^/\s]+?)(?:\.git)?/?$", url.strip())
    return f"{m.group(1)}/{m.group(2)}" if m else None


def find_gh() -> str | None:
    p = os.environ.get("PGRADE_GH") or shutil.which("gh")
    return p if p and Path(p).is_file() and os.access(p, os.X_OK) else None


# --------------------------------------------------------------------------- the brief
def _rows(run_dir: Path) -> list[dict]:
    f = run_dir / "results.jsonl"
    return [json.loads(l) for l in f.read_text().splitlines() if l.strip()] if f.is_file() else []


def _snip(text, n=200) -> str:
    text = " ".join((text or "").split())
    return text if len(text) <= n else text[:n] + "…"


def brief(area: str, run_dir: Path, plugin: plugin_mod.Plugin, bench: bench_mod.Bench, note: str = "") -> str:
    """What the fixer sees. Facts from the scan, never a held-out question."""
    summary = json.loads((run_dir / "summary.json").read_text())
    rows = [r for r in _rows(run_dir) if not r.get("error")]
    out = [f"Plugin folder: the current directory. Plugin `{plugin.name}`.", ""]
    if plugin.manifest_path:
        out += ["## Manifest as shipped", "", "```json", plugin.manifest_path.read_text()[:6000], "```", ""]
    out += ["## Skills as shipped", ""]
    out += [f"- `{s.path.relative_to(plugin.root)}` ({s.tokens} tokens): {s.description!r}" for s in plugin.skills]
    li = summary.get("listing") or lint_mod.check(plugin)
    if area == "listing" or li.get("findings"):
        out += ["", f"## Listing rules failed ({li['score']}/100)", ""]
        out += [f"- `{f['field']}`: {f['why']} Fix: {f['fix']}" for f in li.get("findings", [])] or ["- none"]
    if area == "discovery":
        sel = [r for r in rows if r["kind"] == "select"]
        train = [r for r in sel if r.get("split") != "holdout"]
        miss = Counter(r["text"] for r in train if not r.get("picked"))
        hit = Counter(r["text"] for r in train if r.get("picked"))
        n_q = Counter(r["text"] for r in train)
        out += ["", "## On-topic questions (training set) — Codex should open this plugin", ""]
        for q in sorted(n_q, key=lambda q: -miss[q]):
            rivals = Counter(p for r in train if r["text"] == q for p in (r.get("picks") or []) if p != plugin.name)
            alt = f"; opened instead: {', '.join(rivals)}" if rivals else ""
            out.append(f"- \"{q}\": opened {hit[q]}/{n_q[q]}{alt}")
        held = [r for r in sel if r.get("split") == "holdout"]
        if held:
            out += ["", f"{len({r['text'] for r in held})} more questions are held out to check your change. You will not see them; "
                    "write for the job, not for these exact words."]
        off = [r for r in rows if r["kind"] == "offtopic"]
        if off:
            out += ["", "## Off-topic questions — Codex should NOT open this plugin", ""]
            c, k = Counter(r["text"] for r in off), Counter(r["text"] for r in off if r.get("picked"))
            out += [f"- \"{q}\": opened {k[q]}/{c[q]}" for q in c]
    if area == "recommend":
        recs = [r for r in rows if r["kind"] == "recommend"]
        out += ["", "## Recommendation answers (which plugin the model named)", ""]
        out += [f"- \"{r['text']}\": named {', '.join(r.get('mentions', [])) or 'none'}. {_snip(r.get('final_message'))}"
                for r in recs[:20]]
        if bench.geo:
            out += ["", "## Rivals", ""]
            for ref in bench.geo.competitors:
                try:
                    rp = plugin_mod.load(plugin_mod.resolve_ref(ref, bench.root))
                except plugin_mod.PluginError:
                    continue
                out.append(f"- `{rp.name}`: {rp.description!r}; skills: " + "; ".join(f"{s.name}: {s.description!r}" for s in rp.skills))
    if area == "benchmark":
        cases = {c.id: c for c in bench.cases}
        out += ["", "## Benchmark tasks where the plugin fell short", ""]
        for cid in failing_cases(summary, rows):
            c = cases.get(cid)
            out.append(f"### `{cid}`")
            if c:
                out.append(f"Task: {_snip(c.prompt, 600)}")
            for r in [r for r in rows if r["kind"] == "bench" and r["item"] == cid and r["arm"] == "with"][:3]:
                for ch in r.get("checks") or []:
                    if not ch["passed"]:
                        out.append(f"- check failed: `{ch['check']}`: {_snip(ch.get('detail'), 300)}")
                for v in r.get("verdicts") or []:
                    for k, sc in v["scores"].items():
                        if sc <= 3:
                            out.append(f"- rubric `{k}` = {sc}/5: {_snip(v['evidence'].get(k), 300)}")
            out.append("")
    if note.strip():
        out += ["", "## Note from the plugin author", "", note.strip()[:2000]]
    return "\n".join(out) + "\n"


def failing_cases(summary: dict, rows: list[dict]) -> list[str]:
    bad = set()
    for cid, groups in (summary.get("cases") or {}).items():
        for key, g in groups.items():
            m, arm = key.split("|")
            w = groups.get(f"{m}|without")
            if arm == "with" and g.get("score") is not None and (g["score"] < 80 or (w and w.get("score") is not None
                                                                                   and g["score"] <= w["score"])):
                bad.add(cid)
    return sorted(bad)


def prompt_for(area: str, text: str) -> str:
    rules = SKILL.read_text()
    rules = re.sub(r"^---\n.*?\n---\n", "", rules, count=1, flags=re.S)
    return (f"PLUGIN-GRADE FIX\nAREA: {area}\n\n{rules.strip()}\n\n# This fix: {area}\n\n{text}\n"
            "Edit the files now. End with the JSON the output schema asks for.\n")


# --------------------------------------------------------------------------- one fix
class FixJob:
    def __init__(self, bench: bench_mod.Bench, codex: str, area: str, run_dir: Path, note: str = "",
                 model: str | None = None):
        if area not in AREAS:
            raise FixError(f"area: one of {', '.join(AREAS)}")
        self.bench, self.codex, self.area, self.base_run, self.note = bench, codex, area, run_dir, note
        self.model = next((m for m in bench.models if m.raw == model), None) if model else bench.models[0]
        if self.model is None:
            raise FixError(f"model: {model!r} is not one of the bench's models")
        self.plugin_root = Path(bench.plugin).resolve()
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
        self.id = f"{stamp}-{area}-{secrets.token_hex(2)}"
        self.dir = bench.root / "fixes" / self.id
        self.top, self.rel = repo_of(self.plugin_root)
        self.mode = "git" if self.top else "copy"
        self.branch = f"plugin-grade/fix-{area}-{stamp}" if self.mode == "git" else None
        self.base_branch = None
        if self.mode == "git":
            if dirty := uncommitted(self.top, self.rel):
                raise FixError(f"the plugin has uncommitted changes ({len(dirty)} files, e.g. {dirty[0][3:]}); "
                               "commit or stash them first, so the fix starts from a known version")
            b = git(self.top, "rev-parse", "--abbrev-ref", "HEAD").stdout.strip()
            self.base_branch = b if b != "HEAD" else None
        self.tree = self.dir / "tree"
        self.plugin_tree = self.tree / self.rel if self.mode == "git" else self.tree
        self.state = "preparing"
        self.error: str | None = None
        self.notes: list[str] = []
        self.result: dict = {}
        self.check: dict = {}
        self.verdict: str | None = None
        self.peeked = False
        self.commit: str | None = None
        self.pr: dict = {}
        self.log: list[str] = []
        self.log_base = 0
        self.lock = threading.Lock()
        self.runner: Runner | None = None
        self.verify_total = 0
        self.verify_offset = 0
        self.stopping = threading.Event()
        self.created = datetime.now().astimezone().isoformat(timespec="seconds")
        self.thread = threading.Thread(target=self._main, name=f"pgrade-fix-{self.id}", daemon=True)

    # -- the plan the user confirms -------------------------------------------
    def check_options(self) -> Options | None:
        if self.area == "listing":
            return None
        split = "all"
        if self.area == "discovery" and self.bench.geo and self.bench.geo.holdout > 0:
            split = "holdout"
        cases = failing_cases(json.loads((self.base_run / "summary.json").read_text()), _rows(self.base_run)) \
            if self.area == "benchmark" else None
        return Options(only=set(ONLY[self.area]), split=split, cases=cases or None)

    def estimate(self) -> dict:
        opts = self.check_options()
        per_arm = len(plan(self.bench, opts)) if opts else 0
        return {"started": False, "area": self.area, "mode": self.mode, "branch": self.branch,
                "fixer_model": self.model.raw, "sessions": 1 + 2 * per_arm, "check_sessions": 2 * per_arm,
                "check_split": opts.split if opts else "listing rules",
                "seen_questions": bool(opts and opts.split == "all" and self.area != "listing"),
                "minutes": round(1 + 2 * per_arm * 0.6 / max(1, self.bench.parallel or 4), 1)}

    # -- running --------------------------------------------------------------
    def add_log(self, line: str) -> None:
        with self.lock:
            self.log.append(line)
            if len(self.log) > LOG_KEEP:
                drop = len(self.log) - LOG_KEEP
                del self.log[:drop]
                self.log_base += drop
        try:
            with open(self.dir / "fix.log", "a") as f:
                f.write(line + "\n")
        except OSError:
            pass

    def start(self) -> None:
        self.dir.mkdir(parents=True, exist_ok=True)
        gi = self.bench.root / ".gitignore"
        lines = gi.read_text().splitlines() if gi.exists() else []
        if "fixes/" not in lines:
            gi.write_text("\n".join(lines + ["fixes/"]) + "\n")
        self.save()
        self.thread.start()

    def _main(self) -> None:
        try:
            self._prepare()
            self._step("fixing")
            self._fix()
            if self.stopping.is_set():
                raise FixError("stopped")
            self._step("checking")
            files = self._guard()
            if not files:
                self.add_log("no change: " + (self.result.get("no_change_reason") or "the fixer changed nothing"))
                self._cleanup_branch()
                self.state = "no_change"
                return
            new = self._new_promo()
            if new:
                self._cleanup_branch()
                self.state = "rejected"
                self.error = (f"the fix added promotional wording ({', '.join(new)}), which OpenAI's plugin rules ban; "
                              "nothing was committed")
                self.add_log("rejected: " + self.error)
                return
            self._step("verifying")
            self._verify()
            self._commit()
            self.state = "ready"
            self.add_log(f"ready: {self.verdict}")
        except Exception as e:
            self.state = "stopped" if self.stopping.is_set() else "error"
            self.error = str(e) if isinstance(e, FixError) else f"{type(e).__name__}: {e}"
            self.add_log("error: " + self.error)
            if not isinstance(e, FixError):
                self.add_log(traceback.format_exc(limit=5))
        finally:
            self.save()

    def _step(self, s: str) -> None:
        self.state = s
        self.add_log(f"== {s}")
        self.save()

    def _prepare(self) -> None:
        if self.mode == "git":
            git(self.top, "worktree", "add", "-q", "-b", self.branch, str(self.tree), "HEAD")
            self.add_log(f"branch {self.branch} from {self.base_branch or 'HEAD'} in a separate worktree")
        else:
            shutil.copytree(self.plugin_root, self.tree, ignore=shutil.ignore_patterns(".git", ".plugin-grade", "node_modules"))
            from .runner import _git
            _git(self.tree, "init", "-q", check=True)
            _git(self.tree, "add", "-A", check=True)
            _git(self.tree, "commit", "-q", "-m", "as shipped", check=True)
            self.add_log("the plugin is not in git: working on a private copy")

    def _fix(self) -> None:
        plugin = plugin_mod.load(self.plugin_tree)
        text = prompt_for(self.area, brief(self.area, self.base_run, plugin, self.bench, self.note))
        (self.dir / "prompt.md").write_text(text)
        schema = self.dir / "schema.json"
        schema.write_text(json.dumps(SCHEMA))
        auth = AuthBridge()
        for n in auth.preflight():
            self.add_log("note: " + n)
        home = Home(self.dir / "home", self.codex, [], self.bench.providers, auth)
        allow_new_sessions()
        try:
            flags = isolation_flags(feature_names(self.codex))
            home.setup(flags)
            self.add_log(f"Codex ({self.model.raw}) is editing the plugin")
            res = home.exec(self.model, text, self.plugin_tree, "workspace-write", flags, self.dir / "fixer.jsonl",
                            FIXER_TIMEOUT, output_schema=schema, last_message=self.dir / "fixer.json")
        finally:
            for n in auth.sync_back():
                self.add_log("note: " + n)
            home.discard()
        if res.stopped or self.stopping.is_set():
            raise FixError("stopped")
        if res.timed_out:
            raise FixError(f"Codex did not finish within {FIXER_TIMEOUT // 60} minutes")
        try:
            self.result = json.loads((self.dir / "fixer.json").read_text())
        except (OSError, ValueError):
            raise FixError("Codex ended without its report: " + (res.stderr_tail.strip()[-300:] or f"exit {res.exit_code}"))
        for line in (self.dir / "fixer.jsonl").read_text(errors="replace").splitlines():
            try:
                item = json.loads(line).get("item") or {}
            except ValueError:
                continue
            if item.get("type") == "command_execution" and PEEK.search(item.get("command", "")):
                self.peeked = True
                self.notes.append(f"the fixer read scan files ({_snip(item['command'], 120)}); the check may be optimistic")

    def _guard(self) -> list[str]:
        """Keep only edits inside the plugin folder, outside .plugin-grade. Returns the changed paths."""
        st = git(self.tree, "status", "--porcelain", "--untracked-files=all", "-z").stdout
        entries = [e for e in st.split("\0") if e]
        keep = []
        rel = self.rel if self.mode == "git" else Path(".")
        for e in entries:
            code, path = e[:2], e[3:]
            bad = None
            if not _under(rel, path):
                bad = "outside the plugin folder"
            elif "/.plugin-grade/" in f"/{path}" or path.startswith(".plugin-grade"):
                bad = "inside .plugin-grade (the bench and scans)"
            if bad:
                self.notes.append(f"reverted {path}: {bad}")
                if code == "??":
                    p = self.tree / path
                    shutil.rmtree(p) if p.is_dir() else p.unlink(missing_ok=True)
                else:
                    git(self.tree, "checkout", "HEAD", "--", path)
            else:
                keep.append(path)
        for line in self.notes:
            self.add_log("note: " + line)
        return keep

    def _new_promo(self) -> list[str]:
        def phrases(root: Path) -> set[str]:
            p = plugin_mod.load(root)
            texts = [p.description] + [s.description for s in p.skills]
            if p.manifest_path:
                texts.append(p.manifest_path.read_text())
            return {w for t in texts for w in lint_mod.promo_phrases(t)}
        return sorted(phrases(self.plugin_tree) - phrases(self.plugin_root))

    def _verify(self) -> None:
        if self.area == "listing":
            before = lint_mod.check(plugin_mod.load(self.plugin_root))
            after = lint_mod.check(plugin_mod.load(self.plugin_tree))
            self.check = {"split": "listing rules", "before": before["score"], "after": after["score"],
                          "fixed": sorted({f["id"] for f in before["findings"]} - {f["id"] for f in after["findings"]}),
                          "new": sorted({f["id"] for f in after["findings"]} - {f["id"] for f in before["findings"]})}
            self.verdict = "better" if after["score"] > before["score"] else "worse" if after["score"] < before["score"] else "same"
            self.add_log(f"listing {before['score']} -> {after['score']}")
            return
        opts = self.check_options()
        sums = {}
        self.verify_total = 2 * len(plan(self.bench, opts))
        self.verify_offset = 0
        for arm, plugin in (("before", None), ("after", self.plugin_tree)):
            if self.stopping.is_set():
                raise FixError("stopped")
            o = Options(only=opts.only, split=opts.split, cases=opts.cases, plugin=plugin, tag=f"fix-{arm}-{self.id[-4:]}")
            self.add_log(f"checking the {'original' if arm == 'before' else 'fixed'} plugin ({opts.split} questions)")
            self.runner = Runner(self.bench, self.codex, o, log=self.add_log)
            sums[arm] = self.runner.run(plan(self.bench, o))
            from . import report as report_mod
            try:
                report_mod.write(self.runner.out)
            except Exception as e:
                self.add_log(f"note: report not written: {e!r}")
            self.check[f"{arm}_run"] = self.runner.run_id
            self.verify_offset += len(self.runner.rows)
            if sums[arm]["meta"].get("stopped"):
                raise FixError("stopped")
        rows = [r for r in score_mod.compare(sums["before"], sums["after"]) if r["metric"] in METRICS[self.area]]
        self.check.update({"split": opts.split, "rows": rows, "cases": opts.cases})
        verdicts = [r.get("verdict") for r in rows if r.get("verdict")]
        means = [r for r in rows if "verdict" not in r]
        if "loss" in verdicts:
            self.verdict = "worse"
        elif "gain" in verdicts:
            self.verdict = "better"
        elif means and all(r["delta"] > 0 for r in means) and not verdicts:
            self.verdict = "better"
        else:
            self.verdict = "same"
        if self.peeked and self.verdict == "better":
            self.notes.append("treat this gain with care: the fixer opened scan files")

    def _commit(self) -> None:
        title = (self.result.get("title") or f"improve {self.area}").strip()[:70]
        name = plugin_mod.load(self.plugin_tree).name
        msg = f"fix({name}): {title}\n\n{self.result.get('summary', '').strip()}\n\n{self.check_text()}\n"
        git(self.tree, "add", "-A", "--", "." if self.mode == "copy" else str(self.rel))
        if self.mode == "git":
            git(self.tree, "commit", "-q", "-m", msg)
        else:
            from .runner import _git
            _git(self.tree, "commit", "-q", "-m", msg, check=True)
        self.commit = git(self.tree, "rev-parse", "HEAD").stdout.strip()
        self.add_log(f"committed {self.commit[:7]}" + (f" on {self.branch}" if self.branch else ""))

    def check_text(self) -> str:
        c = self.check
        if self.area == "listing":
            return (f"Checked by plugin-grade with the listing rules: {c.get('before')} -> {c.get('after')}/100"
                    + (f"; fixed: {', '.join(c['fixed'])}" if c.get("fixed") else "") + ".")
        where = "held-out questions the fix never saw" if c.get("split") == "holdout" else \
            ("the failing benchmark tasks" if self.area == "benchmark" else "the scan's questions (no held-out set)")
        lines = [f"Checked by plugin-grade on {where}, original vs fixed, same models and trials:"]
        for r in c.get("rows", []):
            ci = f", 95% interval on the change {r['lo']:+.0f} to {r['hi']:+.0f}: {r['verdict']}" if "lo" in r else ""
            lines.append(f"- {r['model']} {r['metric']}: {r['before']:.0f} -> {r['after']:.0f}{ci}")
        if c.get("before_run"):
            lines.append(f"Runs: {c['before_run']} -> {c['after_run']}")
        return "\n".join(lines)

    def _cleanup_branch(self) -> None:
        if self.mode == "git":
            git(self.top, "worktree", "remove", "--force", str(self.tree), check=False)
            git(self.top, "branch", "-D", self.branch, check=False)

    # -- after: PR, apply, discard -------------------------------------------
    def remote(self) -> dict:
        if self.mode != "git":
            return {"can_open": False, "why": "the plugin is not in a git repository; use apply_fix"}
        r = git(self.top, "remote", "get-url", "origin", check=False)
        if r.returncode != 0:
            return {"can_open": False, "why": "the repository has no 'origin' remote to push to"}
        url = r.stdout.strip()
        repo = os.environ.get("PGRADE_GH_REPO") or github_repo(url)
        base = self.base_branch or "main"
        return {"can_open": True, "remote": url, "repo": repo, "base": base, "branch": self.branch, "gh": bool(find_gh())}

    def pr_body(self) -> str:
        changes = "\n".join(f"- `{c['file']}`: {c['why']}" for c in self.result.get("changes", [])) or "- see the diff"
        notes = "\n".join(f"- {n}" for n in self.notes)
        return (f"{self.result.get('summary', '').strip()}\n\n## Changes\n\n{changes}\n\n## How it was checked\n\n"
                f"{self.check_text()}\n" + (f"\n## Notes\n\n{notes}\n" if notes else "")
                + "\nMade with [plugin-grade](https://plugin-grade.vercel.app) Quick fix.\n")

    def open_pr(self, confirm: bool) -> dict:
        if self.state != "ready":
            raise FixError(f"the fix is {self.state}; only a ready fix can become a pull request")
        info = self.remote()
        if not info["can_open"]:
            raise FixError(info["why"])
        title = f"fix({plugin_mod.load(self.plugin_tree).name}): {(self.result.get('title') or self.area).strip()[:70]}"
        if not confirm:
            return {"opened": False, "title": title, **info}
        if self.pr.get("url") or self.pr.get("pushed"):
            return {"opened": True, **self.pr}
        git(self.top, "push", "-u", "origin", f"{self.branch}:{self.branch}", timeout=180)
        self.pr = {"pushed": True, "url": None, "compare_url": None, "repo": info["repo"], "branch": self.branch}
        if info["repo"] and info["base"]:
            self.pr["compare_url"] = f"https://github.com/{info['repo']}/compare/{info['base']}...{self.branch}?expand=1"
        gh = find_gh()
        if gh and info["repo"]:
            body = self.dir / "pr.md"
            body.write_text(self.pr_body())
            r = subprocess.run([gh, "pr", "create", "--repo", info["repo"], "--base", info["base"], "--head", self.branch,
                                "--title", title, "--body-file", str(body)], cwd=self.top, capture_output=True, text=True,
                               timeout=120, env={**os.environ, "GH_PROMPT_DISABLED": "1"})
            urls = re.findall(r"https://\S+/pull/\d+", r.stdout + r.stderr)
            if r.returncode == 0 and urls:
                self.pr["url"] = urls[-1]
            else:
                self.pr["gh_error"] = (r.stderr or r.stdout).strip()[-300:]
        self.add_log("pull request: " + (self.pr["url"] or f"pushed; open {self.pr['compare_url'] or 'it on your git host'}"))
        self.save()
        return {"opened": True, **self.pr}

    def apply(self, confirm: bool) -> dict:
        if self.state != "ready":
            raise FixError(f"the fix is {self.state}; only a ready fix can be applied")
        if self.mode == "git":
            raise FixError(f"the fix is on branch {self.branch}; merge it or open a pull request")
        files = [l.split("\t", 1)[1] for l in git(self.tree, "diff", "--name-status", "HEAD~1", "HEAD").stdout.splitlines()]
        if not confirm:
            return {"applied": False, "files": files}
        for f in files:
            src, dst = self.tree / f, self.plugin_root / f
            if src.exists():
                dst.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(src, dst)
            else:
                dst.unlink(missing_ok=True)
        self.state = "applied"
        self.add_log(f"applied {len(files)} files to {self.plugin_root}")
        self.save()
        return {"applied": True, "files": files}

    def discard(self) -> dict:
        if self.state in ("preparing", "fixing", "checking", "verifying"):
            raise FixError("stop the fix first")
        if self.pr.get("pushed"):
            raise FixError("this fix was pushed; close the pull request on GitHub instead")
        self._cleanup_branch()
        shutil.rmtree(self.dir, ignore_errors=True)
        self.state = "discarded"
        return {"discarded": True}

    def request_stop(self) -> None:
        self.stopping.set()
        if self.runner:
            self.runner.request_stop("the fix was stopped")
        kill_all()

    # -- what the page shows ---------------------------------------------------
    def files(self) -> tuple[str, list[dict]]:
        """The committed change. Read-only: it never touches the index while the job works in the tree."""
        commit = self.commit
        if not commit or not self.tree.exists():
            return "", []
        rng = [f"{commit}~1", commit]
        try:
            diff = git(self.tree, "diff", "--no-color", *rng, check=False).stdout
            numstat = git(self.tree, "diff", "--numstat", *rng, check=False).stdout
        except (OSError, subprocess.SubprocessError):  # discarded meanwhile
            return "", []
        stats = []
        for line in numstat.splitlines():
            a, d, f = line.split("\t", 2)
            stats.append({"file": f, "added": int(a) if a.isdigit() else 0, "removed": int(d) if d.isdigit() else 0})
        return diff[:DIFF_CAP], stats

    def status(self, since: int = 0) -> dict:
        state = self.state  # one reading: the job moves on while this builds
        with self.lock:
            lines = self.log[max(0, since - self.log_base):]
            cursor = self.log_base + len(self.log)
        diff, stats = self.files() if state not in ("discarded",) else ("", [])
        progress = None
        if self.runner and state == "verifying":
            with self.runner.lock:
                progress = {"done": min(self.verify_total, self.verify_offset + len(self.runner.rows)),
                            "total": self.verify_total, "run": self.runner.run_id}
        return {"id": self.id, "fix_id": self.id, "area": self.area, "state": state, "error": self.error,
                "mode": self.mode, "branch": self.branch, "base": self.base_branch, "dir": str(self.dir),
                "title": self.result.get("title", ""), "summary": self.result.get("summary") or self.result.get("no_change_reason") or "",
                "changes": self.result.get("changes", []), "notes": self.notes, "peeked": self.peeked,
                "check": self.check, "verdict": self.verdict, "commit": self.commit, "diff": diff, "files": stats,
                "pr": {**(self.remote() if state == "ready" else {"can_open": False}), **self.pr},
                "log": lines, "cursor": cursor, "progress": progress, "created": self.created}

    def save(self) -> None:
        if self.state == "discarded" or not self.dir.exists():
            return
        keep = {k: getattr(self, k) for k in ("id", "area", "state", "error", "mode", "branch", "base_branch", "notes",
                                              "result", "check", "verdict", "peeked", "commit", "pr", "created", "note")}
        keep["base_run"] = self.base_run.name
        keep["plugin_tree"] = str(self.plugin_tree)
        (self.dir / "fix.json").write_text(json.dumps(keep, indent=2))


def restore(bench: bench_mod.Bench, fix_id: str) -> FixJob:
    """A finished fix, read back from its fix.json (for `pgrade pr` in a later process)."""
    if not re.fullmatch(r"[0-9]{8}-[0-9]{6}-[a-z]+-[0-9a-f]{4}", fix_id or ""):
        raise FixError(f"{fix_id!r} is not a fix id; see `pgrade fixes`")
    d = bench.root / "fixes" / fix_id
    try:
        data = json.loads((d / "fix.json").read_text())
    except (OSError, ValueError):
        raise FixError(f"no fix {fix_id} in {bench.root / 'fixes'}")
    job = FixJob.__new__(FixJob)
    job.bench, job.codex, job.area, job.note = bench, "", data["area"], data.get("note", "")
    job.base_run = bench.root / "runs" / data["base_run"]
    job.plugin_root = Path(bench.plugin).resolve()
    job.id, job.dir = fix_id, d
    job.top, job.rel = repo_of(job.plugin_root)
    job.mode, job.branch, job.base_branch = data["mode"], data["branch"], data["base_branch"]
    job.tree = d / "tree"
    job.plugin_tree = Path(data["plugin_tree"])
    for k in ("state", "error", "notes", "result", "check", "verdict", "peeked", "commit", "pr", "created"):
        setattr(job, k, data.get(k))
    job.log, job.log_base, job.lock, job.runner = [], 0, threading.Lock(), None
    job.stopping = threading.Event()
    job.model = bench.models[0]
    return job


def listed(bench: bench_mod.Bench) -> list[dict]:
    out = []
    for f in sorted((bench.root / "fixes").glob("*/fix.json"), reverse=True):
        try:
            out.append(json.loads(f.read_text()))
        except ValueError:
            continue
    return out


class FixManager:
    def __init__(self, busy=lambda: None):
        self.lock = threading.RLock()
        self.fixes: dict[str, FixJob] = {}
        self.busy = busy  # another job (a scan) holding Codex; one heavy job at a time

    def active(self) -> FixJob | None:
        with self.lock:
            return next((f for f in self.fixes.values() if f.state in ("preparing", "fixing", "checking", "verifying")), None)

    def start(self, job: FixJob) -> FixJob:
        with self.lock:
            if cur := self.active():
                raise FixError(f"a fix is already running ({cur.id}); wait for it or stop it")
            if other := self.busy():
                raise FixError(f"a scan is running ({other}); wait for it to finish")
            self.fixes[job.id] = job
            job.start()
            return job

    def get(self, fix_id: str) -> FixJob:
        with self.lock:
            if fix_id not in self.fixes:
                raise FixError(f"no fix {fix_id!r} was started from this server")
            return self.fixes[fix_id]

    def stop_all(self, wait: float = 30) -> None:
        for f in list(self.fixes.values()):
            if f.thread.is_alive():
                f.request_stop()
        for f in list(self.fixes.values()):
            if f.thread.is_alive():
                f.thread.join(timeout=wait)
