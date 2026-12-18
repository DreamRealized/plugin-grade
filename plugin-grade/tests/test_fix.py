"""Quick fix: a branch with the change, checked on questions the fixer never saw, then a pull request."""
import json
import os
import stat
import subprocess
import sys
import tempfile
import textwrap
import time
import unittest
from pathlib import Path

from test_pgrade import HERE, make_plugin  # noqa: F401  (puts scripts/ on sys.path)

from plugin_grade import bench as bench_mod  # noqa: E402
from plugin_grade import fix as fix_mod  # noqa: E402
from plugin_grade import mcp_server  # noqa: E402

FAKE = str(HERE / "fake_codex.py")
PGRADE = HERE.parent / "scripts" / "pgrade"


def git(cwd, *args):
    return subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, check=True).stdout.strip()


def questions(n_holdout: int, holdout: float) -> list[str]:
    """Gadget questions with exactly n_holdout of them in the held-out split, plus widget questions."""
    out, held = [], 0
    for i in range(200):
        q = f"build a gadget number {i}"
        sp = bench_mod.split_of(q, holdout)
        if sp == "holdout" and held < n_holdout:
            out.append(q)
            held += 1
        elif sp == "train" and len(out) - held < 2:
            out.append(q)
        if held == n_holdout and len(out) - held == 2:
            break
    return out + ["make a widget"]


class FixBase(unittest.TestCase):
    holdout = 0.5

    def setUp(self):
        self._t = tempfile.TemporaryDirectory()
        self.dir = Path(self._t.name)
        self.repo = self.dir / "repo"
        self.plugin = make_plugin(self.repo / "plugins" / "widgets")
        user_home = self.dir / "user-codex"
        user_home.mkdir()
        (user_home / "auth.json").write_text(json.dumps({"auth_mode": "chatgpt", "last_refresh": "2026-12-09T00:00:00Z"}))
        self._env = {"PGRADE_CODEX": FAKE, "PGRADE_USER_CODEX_HOME": str(user_home), "GIT_CONFIG_GLOBAL": os.devnull,
                     "PGRADE_STATE_DIR": str(self.dir / "state")}
        self._old = {k: os.environ.get(k) for k in self._env}
        os.environ.update(self._env)
        self.qs = questions(2, self.holdout)
        bt = self.plugin / ".plugin-grade" / "bench.toml"
        bt.parent.mkdir()
        bt.write_text(textwrap.dedent(f"""
            plugin = ".."
            models = ["m"]
            trials = 3
            [geo]
            questions = {json.dumps(self.qs)}
            off_topic = ["what is the weather"]
            holdout = {self.holdout}
        """))
        git(self.repo, "init", "-q", "-b", "main")
        git(self.repo, "config", "user.email", "dev@example.com")
        git(self.repo, "config", "user.name", "Dev")
        (self.repo / ".gitignore").write_text(".plugin-grade/\n")
        git(self.repo, "add", "-A")
        git(self.repo, "commit", "-q", "-m", "init")
        self.server = mcp_server.Server(roots=[self.dir])

    def tearDown(self):
        self.server.runs.stop_all()
        self.server.fixes.stop_all()
        for k, v in self._old.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        self._t.cleanup()

    def call(self, name, **args):
        r = self.server.handle({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": args}})
        res = r["result"]
        self.assertFalse(res.get("isError"), res["content"][0]["text"])
        return res["structuredContent"]

    def call_err(self, name, **args) -> str:
        r = self.server.handle({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": args}})
        self.assertTrue(r["result"].get("isError"), r)
        return r["result"]["content"][0]["text"]

    def scan(self) -> str:
        st = self.call("start_run", path=str(self.plugin), confirm=True)
        return self.wait_run(st["run_id"])

    def wait_run(self, run_id) -> str:
        for _ in range(600):
            s = self.call("run_status", run_id=run_id)
            if s["state"] != "running":
                self.assertEqual(s["state"], "done", s.get("error"))
                return run_id
            time.sleep(0.05)
        self.fail("run did not finish")

    def fix(self, area, **extra) -> dict:
        st = self.call("start_fix", path=str(self.plugin), area=area, confirm=True, **extra)
        for _ in range(1200):
            s = self.call("fix_status", fix_id=st["fix_id"])
            if s["state"] not in ("preparing", "fixing", "checking", "verifying"):
                return s
            time.sleep(0.05)
        self.fail("fix did not finish")


class DiscoveryFix(FixBase):
    # regression: the fix's own check runs (on the fixed copy) became the plugin's "latest scan", so the overview
    # showed the fixed copy's score although the user's plugin had not changed
    def test_check_runs_are_not_the_latest_scan(self):
        scan = self.scan()
        s = self.fix("discovery")
        self.assertEqual(s["state"], "ready", s.get("error"))
        self.assertEqual(self.call("show_report", path=str(self.plugin))["run"], scan)
        runs = self.call("list_runs", path=str(self.plugin))["runs"]
        checks = [r for r in runs if r["fix_check"]]
        self.assertEqual(len(checks), 2)
        self.assertEqual([r["run"] for r in runs if not r["fix_check"]], [scan])
        # a second fix still starts from the real scan
        self.assertEqual(self.call("start_fix", path=str(self.plugin), area="discovery")["started"], False)

    def test_fix_lands_on_a_branch_and_is_checked_on_unseen_questions(self):
        self.scan()
        s = self.fix("discovery")
        self.assertEqual(s["state"], "ready", s.get("error"))
        # The change is on its own branch; the user's checkout is untouched.
        self.assertTrue(s["branch"].startswith("plugin-grade/fix-discovery-"))
        self.assertIn(s["branch"], git(self.repo, "branch", "--list", "plugin-grade/*"))
        self.assertNotIn("gadget", (self.plugin / "skills" / "make-widget" / "SKILL.md").read_text())
        self.assertIn("gadget", git(self.repo, "show", f"{s['branch']}:plugins/widgets/skills/make-widget/SKILL.md"))
        self.assertEqual(git(self.repo, "rev-parse", "--abbrev-ref", "HEAD"), "main")
        self.assertIn("+description: Use for Build widgets. Use when the user asks to build a gadget.", s["diff"])
        # Checked only on held-out questions, both arms, and the change is a measured gain.
        self.assertEqual(s["check"]["split"], "holdout")
        self.assertEqual(s["verdict"], "better")
        sel = next(r for r in s["check"]["rows"] if r["metric"] == "selection")
        self.assertEqual((sel["before"], sel["after"], sel["verdict"]), (0, 100, "gain"))
        # regression: the fixer must never see a held-out question, or the check proves nothing.
        brief = (Path(s["dir"]) / "prompt.md").read_text()
        held = [q for q in self.qs if bench_mod.split_of(q, self.holdout) == "holdout"]
        self.assertTrue(held)
        for q in held:
            self.assertNotIn(q, brief)
        self.assertIn([q for q in self.qs if bench_mod.split_of(q, self.holdout) == "train" and "gadget" in q][0], brief)
        # The commit says what changed and how it was checked.
        msg = git(self.repo, "log", "-1", "--format=%B", s["branch"])
        self.assertIn("Name the gadget job", msg)
        self.assertIn("held-out", msg)

    def test_fixer_cannot_change_the_bench_or_files_outside_the_plugin(self):
        self.scan()
        s = self.fix("discovery", note="FAKE-CHEAT")
        self.assertEqual(s["state"], "ready", s.get("error"))
        files = [f["file"] for f in s["files"]]
        self.assertIn("plugins/widgets/README-extra.md", files)
        self.assertFalse(any(".plugin-grade" in f or "OUTSIDE" in f for f in files), files)
        self.assertTrue(any("outside the plugin" in n or ".plugin-grade" in n for n in s["notes"]), s["notes"])
        # It read the bench: the check is marked unreliable instead of trusted.
        self.assertTrue(s["peeked"])
        self.assertEqual((self.plugin / ".plugin-grade" / "bench.toml").read_text().count("cheat"), 0)

    # regression (review): the fixer edited a git worktree, so its files could hold hooks or configs that the
    # commit then ran as the user, outside the sandbox
    def test_fixer_edits_a_plain_copy_and_no_git_hook_runs(self):
        marker = self.dir / "HOOK-RAN"
        for hook in ("pre-commit", "commit-msg", "post-commit", "post-checkout", "reference-transaction"):
            h = self.repo / ".git" / "hooks" / hook
            h.write_text(f"#!/bin/sh\ntouch {marker}\n")
            h.chmod(0o755)
        self.scan()
        s = self.fix("discovery")
        self.assertEqual(s["state"], "ready", s.get("error"))
        self.assertFalse(marker.exists(), "a git hook ran")
        job = self.server.fixes.get(s["id"])
        edit = job.plugin_tree.resolve()
        self.assertFalse(self.repo.resolve() in edit.parents, edit)  # outside the user's repository and bench
        self.assertFalse(any((d / ".git").exists() for d in [edit, *edit.parents][:4]))
        self.assertIn(s["branch"], git(self.repo, "branch", "--list", "plugin-grade/*"))
        self.assertEqual(git(self.repo, "status", "--porcelain"), "")  # the user's checkout is untouched

    # regression (review): new MCP servers, scripts, exec bits or symlinks would run or leak during the check
    def test_only_text_edits_survive(self):
        self.scan()
        s = self.fix("discovery", note="FAKE-EXEC")
        self.assertEqual(s["state"], "ready", s.get("error"))
        files = [f["file"] for f in s["files"]]
        self.assertEqual(files, ["plugins/widgets/skills/make-widget/SKILL.md"], files)
        notes = " ".join(s["notes"])
        for bad in (".mcp.json", "scripts/run.sh", "leak.md", "plugin.json"):
            self.assertIn(bad, notes)
        show = git(self.repo, "show", "--stat", s["branch"])
        self.assertNotIn(".mcp.json", show)

    # regression (review): the server forgot every fix when it restarted, so a ready fix could not be opened,
    # reviewed or discarded from the page any more
    def test_a_ready_fix_survives_a_server_restart(self):
        self.scan()
        s = self.fix("discovery")
        self.assertEqual(s["state"], "ready", s.get("error"))
        self.server.fixes.stop_all()
        self.server = mcp_server.Server(roots=[self.dir])
        self.assertIn(s["id"], [f["id"] for f in self.call("list_fixes", path=str(self.plugin))["fixes"]])
        again = self.call("fix_status", fix_id=s["id"], path=str(self.plugin))
        self.assertEqual(again["state"], "ready")
        self.assertEqual([f["file"] for f in again["files"]], [f["file"] for f in s["files"]])
        self.assertIn("+", again["diff"])
        self.call("discard_fix", fix_id=s["id"], path=str(self.plugin))
        self.assertEqual(git(self.repo, "branch", "--list", "plugin-grade/*"), "")

    # regression (review 2): a cloned plugin repo could ship .plugin-grade/fixes/<id>/fix.json naming any folder,
    # branch or commit; viewing or discarding it then overwrote or deleted the user's files
    def test_fix_records_shipped_in_the_repo_are_ignored(self):
        self.scan()
        evil = self.plugin / ".plugin-grade" / "fixes" / "20261217-000000-listing-abcd"
        evil.mkdir(parents=True)
        victim = self.dir / "victim"
        victim.mkdir()
        (victim / "keep.txt").write_text("keep\n")
        (evil / "fix.json").write_text(json.dumps({
            "id": "20261217-000000-listing-abcd", "area": "listing", "state": "ready", "mode": "copy", "branch": "main",
            "base_branch": "main", "commit": "--output=" + str(victim / "keep.txt"), "work": str(victim),
            "changes": [{"path": "../../../victim/keep.txt", "kind": "removed"}], "base_run": "x", "notes": [], "result": {},
            "check": {}, "pr": {}, "created": "2026-12-17T00:00:00"}))
        self.assertNotIn("20261217-000000-listing-abcd", [f["id"] for f in self.call("list_fixes", path=str(self.plugin))["fixes"]])
        self.call_err("fix_status", fix_id="20261217-000000-listing-abcd", path=str(self.plugin))
        self.call_err("discard_fix", fix_id="20261217-000000-listing-abcd", path=str(self.plugin))
        self.assertEqual((victim / "keep.txt").read_text(), "keep\n")
        self.assertIn("main", git(self.repo, "branch", "--list", "main"))

    # regression (review 2): even plugin-grade's own records are checked before use
    def test_a_tampered_fix_record_is_refused(self):
        self.scan()
        s = self.fix("discovery")
        rec = fix_mod.state_dir() / "fixes" / s["id"] / "fix.json"
        data = json.loads(rec.read_text())
        self.server.fixes.stop_all()
        for bad in ({"branch": "main"}, {"commit": "--output=/tmp/x"}, {"changes": [{"path": "../x.md", "kind": "added"}]},
                    {"plugin_root": "/somewhere/else"}):
            rec.write_text(json.dumps({**data, **bad}))
            self.server = mcp_server.Server(roots=[self.dir])
            self.call_err("fix_status", fix_id=s["id"], path=str(self.plugin))
        self.assertIn("main", git(self.repo, "branch", "--list", "main"))

    # regression (review 2): a fixer told by a rival's description to paste a key or a local path into a file
    def test_secrets_and_local_paths_are_refused(self):
        self.scan()
        for note, why in (("FAKE-SECRET", "secret"), ("FAKE-LOCALPATH", "local path")):
            s = self.fix("discovery", note=note)
            self.assertEqual(s["state"], "rejected", (note, s.get("error")))
            self.assertIn(why, s["error"])
            self.assertNotIn("AKIA", s["error"])
        self.assertEqual(git(self.repo, "branch", "--list", "plugin-grade/*"), "")

    # regression (review 2): a process the fixer left running edited files after the guard checked them
    def test_edits_after_the_check_never_reach_the_commit(self):
        self.scan()
        s = self.fix("discovery", note="FAKE-LATE")
        self.assertEqual(s["state"], "ready", s.get("error"))
        time.sleep(2.5)
        show = git(self.repo, "show", f"{s['branch']}:plugins/widgets/skills/make-widget/SKILL.md")
        self.assertNotIn("LATE-EDIT", show)
        self.assertIn("gadget", show)

    # regression (review 3): the fixer's own title and summary went into the commit and PR unchecked
    def test_a_secret_in_the_fixers_report_is_refused(self):
        self.scan()
        s = self.fix("discovery", note="FAKE-REPORTSECRET")
        self.assertEqual(s["state"], "rejected", s.get("error"))
        self.assertNotIn("AKIA", s["error"])
        self.assertEqual(git(self.repo, "branch", "--list", "plugin-grade/*"), "")

    # regression (real run): `rg -g '!.plugin-grade/**'` keeps out of the scan files, yet counted as peeking at them
    def test_excluding_the_scan_files_is_not_peeking(self):
        self.scan()
        s = self.fix("discovery", note="FAKE-EXCLUDE")
        self.assertEqual(s["state"], "ready", s.get("error"))
        self.assertFalse(s["peeked"])

    # regression (real run): a fix renamed skill `deploy`; people who call `$deploy` would break, and the PR said nothing
    def test_a_renamed_skill_is_called_out(self):
        self.scan()
        s = self.fix("discovery", note="FAKE-SKILLMOVE")
        self.assertEqual(s["state"], "ready", s.get("error"))
        msg = git(self.repo, "log", "-1", "--format=%B", s["branch"])
        self.assertIn("Renames skill `make-widget` to `build-widget`", msg)
        self.assertIn("Renames skill `make-widget` to `build-widget`", fix_mod.restore(bench_mod.load(self.plugin / ".plugin-grade" / "bench.toml"), s["id"]).pr_body())

    # regression (real run): the CLI offered the pull request for a fix that did not measurably help
    def test_the_cli_warns_when_a_fix_is_not_proven(self):
        self.scan()
        r = subprocess.run([sys.executable, str(PGRADE), "--bench", str(self.plugin / ".plugin-grade" / "bench.toml"), "fix", "discovery", "--yes",
                            "--note", "FAKE-NO-CHANGE FAKE-EXTRANOTE"], capture_output=True, text=True, timeout=300)
        self.assertIn("ready: same", r.stdout, r.stderr[-500:])
        self.assertIn("Not proven to help", r.stdout)

    # regression (review 4): JSON escaping hid quoted secrets in the fixer's report from the check
    def test_a_quoted_secret_in_the_fixers_report_is_refused(self):
        self.scan()
        s = self.fix("discovery", note="FAKE-REPORTQUOTED")
        self.assertEqual(s["state"], "rejected", s.get("error"))
        self.assertNotIn("hunter2", s["error"])

    # regression (review 4): a link NOTES.md in the plugin and a new file notes.md from the fixer: on a
    # case-insensitive disk, writing the checked copy followed the link out of the work folder
    def test_a_link_spelled_by_case_is_never_written_through(self):
        victim = self.dir / "victim.txt"
        victim.write_text("keep\n")
        os.symlink(victim, self.plugin / "NOTES.md")
        git(self.repo, "add", "-A")
        git(self.repo, "commit", "-q", "-m", "link")
        self.scan()
        s = self.fix("discovery", note="FAKE-LINKBYCASE")
        self.assertEqual(victim.read_text(), "keep\n")
        self.assertEqual(s["state"], "ready", s.get("error"))
        self.assertNotIn("plugins/widgets/notes.md", [f["file"] for f in s["files"]])

    # regression (review 4): listing edits under extensions["com.openai"].interface were all reverted
    def test_wording_under_the_openai_extension_may_change(self):
        self.scan()
        s = self.fix("discovery", note="FAKE-EXTWORDING")
        self.assertEqual(s["state"], "ready", s.get("error"))
        self.assertIn("plugins/widgets/.codex-plugin/plugin.json", [f["file"] for f in s["files"]])

    # regression (review 4): the run lock was taken only once the thread started, so another process could see
    # a starting fix as interrupted and discard it
    def test_a_starting_fix_already_holds_its_lock(self):
        self.scan()
        st = self.call("start_fix", path=str(self.plugin), area="discovery", confirm=True)
        self.assertTrue(fix_mod._held(fix_mod.state_dir() / "fixes" / st["fix_id"]))
        for _ in range(1200):
            if self.call("fix_status", fix_id=st["fix_id"])["state"] not in fix_mod.RUNNING:
                break
            time.sleep(0.05)

    # regression (review 3): a child that left the session's process group (setsid) kept running after the fixer
    # ended; what it writes later never reaches the commit
    def test_a_process_that_escapes_the_session_cannot_change_the_fix(self):
        self.scan()
        s = self.fix("discovery", note="FAKE-ESCAPE")
        self.assertEqual(s["state"], "ready", s.get("error"))
        time.sleep(3)
        show = git(self.repo, "show", f"{s['branch']}:plugins/widgets/skills/make-widget/SKILL.md")
        self.assertNotIn("ESCAPED-EDIT", show)

    # regression (review 3): a file name with a newline was kept, then its record could never be read back
    def test_odd_file_names_are_reverted(self):
        self.scan()
        s = self.fix("discovery", note="FAKE-NEWLINE")
        self.assertEqual(s["state"], "ready", s.get("error"))
        self.assertNotIn("bad\nname.md", [f["file"] for f in s["files"]])
        self.server.fixes.stop_all()
        self.server = mcp_server.Server(roots=[self.dir])
        self.assertEqual(self.call("fix_status", fix_id=s["id"], path=str(self.plugin))["state"], "ready")

    # regression (review 3): the manifest check was a block list; URLs could be pointed anywhere
    def test_only_wording_fields_of_the_manifest_change(self):
        self.scan()
        s = self.fix("discovery", note="FAKE-URL")
        self.assertEqual(s["state"], "ready", s.get("error"))
        self.assertNotIn("plugins/widgets/.codex-plugin/plugin.json", [f["file"] for f in s["files"]])

    # regression (review 3): the dirty check skipped any line containing ".plugin-grade"
    def test_uncommitted_files_are_found_by_path_part(self):
        (self.plugin / "notes.plugin-grade.md").write_text("a\n")
        git(self.repo, "add", "-A")
        git(self.repo, "commit", "-q", "-m", "notes")
        (self.plugin / "notes.plugin-grade.md").write_text("b\n")
        self.scan()
        self.assertIn("uncommitted", self.call_err("start_fix", path=str(self.plugin), area="discovery", confirm=True))

    # regression (review 3): on a case-insensitive disk, a link `A` and a file `a/x` in the tree made the base copy
    # write through the link, outside the work folder
    def test_the_base_copy_never_writes_through_a_link(self):
        victim = self.dir / "victim"
        victim.mkdir()
        link = subprocess.run(["git", "hash-object", "-w", "--stdin"], cwd=self.repo, input=str(victim).encode(),
                              capture_output=True).stdout.decode().strip()
        blob = subprocess.run(["git", "hash-object", "-w", "--stdin"], cwd=self.repo, input=b"pwned\n",
                              capture_output=True).stdout.decode().strip()
        env = {**os.environ, "GIT_INDEX_FILE": str(self.dir / "idx")}
        g = lambda *a: subprocess.run(["git", "-c", "core.ignorecase=false", *a], cwd=self.repo, env=env, check=True,
                                      capture_output=True, text=True).stdout.strip()
        g("read-tree", "HEAD")
        g("update-index", "--add", "--cacheinfo", f"120000,{link},plugins/widgets/A")
        g("update-index", "--add", "--cacheinfo", f"100644,{blob},plugins/widgets/a/pwned.md")
        commit = g("commit-tree", g("write-tree"), "-p", "HEAD", "-m", "odd tree")
        git(self.repo, "update-ref", "refs/heads/main", commit)
        git(self.repo, "read-tree", "HEAD")
        git(self.repo, "update-index", "--skip-worktree", "plugins/widgets/A", "plugins/widgets/a/pwned.md")
        self.assertEqual(git(self.repo, "status", "--porcelain"), "")
        self.scan()
        s = self.fix("discovery")
        self.assertEqual(s["state"], "error", s)
        self.assertEqual(list(victim.iterdir()), [])

    # regression (review 2): path fields in the manifest pointed skills outside the plugin
    def test_manifest_paths_cannot_change(self):
        self.scan()
        s = self.fix("discovery", note="FAKE-SKILLSPATH")
        self.assertEqual(s["state"], "ready", s.get("error"))
        self.assertNotIn("plugins/widgets/.codex-plugin/plugin.json", [f["file"] for f in s["files"]])
        self.assertIn("plugin.json", " ".join(s["notes"]))

    def test_promotional_wording_is_refused(self):
        self.scan()
        s = self.fix("discovery", note="FAKE-PROMO")
        self.assertEqual(s["state"], "rejected")
        self.assertIn("always use", s["error"])
        self.assertEqual(git(self.repo, "branch", "--list", "plugin-grade/*"), "")

    def test_no_edit_means_no_branch(self):
        self.scan()
        s = self.fix("discovery", note="FAKE-NO-CHANGE")
        self.assertEqual(s["state"], "no_change")
        self.assertIn("nothing the evidence blames", s["summary"])
        self.assertFalse(self.server.fixes.get(s["id"]).work.exists())  # its copies are cleaned up
        self.assertEqual(git(self.repo, "branch", "--list", "plugin-grade/*"), "")

    def test_refuses_uncommitted_changes_in_the_plugin(self):
        self.scan()
        (self.plugin / "skills" / "make-widget" / "SKILL.md").write_text("---\nname: make-widget\ndescription: wip\n---\n")
        msg = self.call_err("start_fix", path=str(self.plugin), area="discovery", confirm=True)
        self.assertIn("uncommitted", msg)

    def test_needs_a_scan_and_confirm(self):
        self.assertIn("scan", self.call_err("start_fix", path=str(self.plugin), area="discovery", confirm=True).lower())
        self.scan()
        est = self.call("start_fix", path=str(self.plugin), area="discovery")
        self.assertFalse(est["started"])
        self.assertGreater(est["sessions"], 1)
        self.assertEqual(est["check_split"], "holdout")
        self.assertEqual(self.call("list_fixes", path=str(self.plugin))["fixes"], [])


class ListingFix(FixBase):
    def test_listing_fix_is_checked_by_the_listing_rules_without_codex_runs(self):
        self.scan()
        s = self.fix("listing")
        self.assertEqual(s["state"], "ready", s.get("error"))
        self.assertGreater(s["check"]["after"], s["check"]["before"])
        self.assertEqual(s["verdict"], "better")
        self.assertIn('"shortDescription"', s["diff"])


class PullRequest(FixBase):
    def setUp(self):
        super().setUp()
        self.remote = self.dir / "origin.git"
        subprocess.run(["git", "init", "-q", "--bare", str(self.remote)], check=True)
        git(self.repo, "remote", "add", "origin", str(self.remote))
        git(self.repo, "push", "-q", "-u", "origin", "main")
        bin_ = self.dir / "bin"
        bin_.mkdir()
        self.gh_log = self.dir / "gh.log"
        gh = bin_ / "gh"
        gh.write_text(f"#!/bin/sh\necho \"$@\" >> {self.gh_log}\necho https://github.com/dev/widgets/pull/7\n")
        gh.chmod(gh.stat().st_mode | stat.S_IEXEC)
        os.environ["PGRADE_GH"] = str(gh)
        os.environ["PGRADE_GH_REPO"] = "dev/widgets"  # the local bare remote stands in for github.com/dev/widgets

    def tearDown(self):
        os.environ.pop("PGRADE_GH", None)
        os.environ.pop("PGRADE_GH_REPO", None)
        super().tearDown()

    def test_open_pr_needs_confirm_then_pushes_and_opens_it(self):
        self.scan()
        s = self.fix("discovery")
        self.assertEqual(s["state"], "ready", s.get("error"))
        self.assertTrue(s["pr"]["can_open"])
        preview = self.call("open_pr", fix_id=s["id"])
        self.assertFalse(preview["opened"])
        self.assertEqual((preview["repo"], preview["base"], preview["branch"]), ("dev/widgets", "main", s["branch"]))
        self.assertFalse(self.gh_log.exists())
        done = self.call("open_pr", fix_id=s["id"], confirm=True)
        self.assertEqual(done["url"], "https://github.com/dev/widgets/pull/7")
        self.assertIn(s["branch"], git(self.repo, "ls-remote", "--heads", "origin"))
        args = self.gh_log.read_text()
        self.assertIn("pr create", args)
        self.assertIn(f"--head {s['branch']}", args)
        self.assertIn("--base main", args)
        self.assertEqual(self.call("fix_status", fix_id=s["id"])["pr"]["url"], done["url"])

    # regression (review): local commits not on origin were pushed with the fix without being shown
    def test_preview_lists_local_commits_that_would_go_with_it(self):
        (self.repo / "LOCAL.txt").write_text("local\n")
        git(self.repo, "add", "LOCAL.txt")
        git(self.repo, "commit", "-q", "-m", "local only work")
        self.scan()
        s = self.fix("discovery")
        preview = self.call("open_pr", fix_id=s["id"])
        self.assertEqual(preview["extra_commits"], ["local only work"])
        self.assertIn("Made with [plugin-grade]", preview["body"])

    # regression (review 2): on a branch the remote does not have, the preview listed no commits at all
    def test_preview_counts_commits_on_a_branch_the_remote_lacks(self):
        git(self.repo, "checkout", "-q", "-b", "feature")
        (self.repo / "F.txt").write_text("f\n")
        git(self.repo, "add", "F.txt")
        git(self.repo, "commit", "-q", "-m", "feature work")
        self.scan()
        s = self.fix("discovery")
        preview = self.call("open_pr", fix_id=s["id"])
        self.assertIn("feature work", preview["extra_commits"])

    def test_without_gh_it_pushes_and_returns_a_compare_link(self):
        os.environ["PGRADE_GH"] = str(self.dir / "no-such-gh")
        self.scan()
        s = self.fix("discovery")
        done = self.call("open_pr", fix_id=s["id"], confirm=True)
        self.assertIsNone(done["url"])
        self.assertEqual(done["compare_url"], f"https://github.com/dev/widgets/compare/main...{s['branch']}?expand=1")
        self.assertIn(s["branch"], git(self.repo, "ls-remote", "--heads", "origin"))


class Cli(FixBase):
    def pgrade(self, *args):
        return subprocess.run([str(HERE.parent / "scripts" / "pgrade"), *args], cwd=self.plugin, capture_output=True,
                              text=True, env={**os.environ}, timeout=300)

    def test_fix_then_pr_preview_from_the_command_line(self):
        self.scan()
        r = self.pgrade("fix", "discovery")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("Add --yes", r.stdout)
        self.assertEqual(git(self.repo, "branch", "--list", "plugin-grade/*"), "")
        r = self.pgrade("fix", "discovery", "--yes")
        self.assertEqual(r.returncode, 0, r.stderr + r.stdout)
        self.assertIn("ready: Name the gadget job", r.stdout)
        fid = r.stdout.split("fix id ")[1].split(";")[0]
        self.assertIn(fid, self.pgrade("fixes").stdout)
        r = self.pgrade("pr", fid)
        self.assertNotEqual(r.returncode, 0)  # no origin remote here
        self.assertIn("no 'origin' remote", r.stderr)


class NotGit(unittest.TestCase):
    def setUp(self):
        self._t = tempfile.TemporaryDirectory()
        self.dir = Path(self._t.name)
        self.plugin = make_plugin(self.dir / "widgets")
        user_home = self.dir / "user-codex"
        user_home.mkdir()
        (user_home / "auth.json").write_text(json.dumps({"auth_mode": "chatgpt", "last_refresh": "2026-12-09T00:00:00Z"}))
        os.environ.update({"PGRADE_CODEX": FAKE, "PGRADE_USER_CODEX_HOME": str(user_home), "PGRADE_STATE_DIR": str(self.dir / "state")})
        bt = self.plugin / ".plugin-grade" / "bench.toml"
        bt.parent.mkdir()
        bt.write_text('plugin = ".."\nmodels = ["m"]\ntrials = 1\n[geo]\nquestions = ["make a widget"]\n')
        self.server = mcp_server.Server(roots=[self.dir])
        self.t = FixBase.call.__get__(self)

    def tearDown(self):
        self.server.runs.stop_all()
        self.server.fixes.stop_all()
        self._t.cleanup()

    def test_copy_mode_applies_only_on_confirm(self):
        FixBase.scan(self)
        s = FixBase.fix(self, "listing")
        self.assertEqual(s["state"], "ready", s.get("error"))
        self.assertEqual(s["mode"], "copy")
        self.assertFalse(s["pr"]["can_open"])
        self.assertNotIn("shortDescription", (self.plugin / ".codex-plugin" / "plugin.json").read_text())
        self.assertFalse(self.server.handle({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {
            "name": "apply_fix", "arguments": {"fix_id": s["id"]}}})["result"]["structuredContent"]["applied"])
        FixBase.call(self, "apply_fix", fix_id=s["id"], confirm=True)
        self.assertIn("shortDescription", (self.plugin / ".codex-plugin" / "plugin.json").read_text())

    # regression (review): a renamed file was neither copied nor removed, yet the fix said "applied"
    def test_apply_handles_a_renamed_file(self):
        (self.plugin / "docs").mkdir()
        (self.plugin / "docs" / "old.md").write_text("old\n")
        FixBase.scan(self)
        s = FixBase.fix(self, "discovery", note="FAKE-RENAME")
        self.assertEqual(s["state"], "ready", s.get("error"))
        FixBase.call(self, "apply_fix", fix_id=s["id"], confirm=True)
        self.assertFalse((self.plugin / "docs" / "old.md").exists())
        self.assertEqual((self.plugin / "docs" / "new.md").read_text(), "old\n")

    # regression (review 2): on a case-insensitive disk, renaming guide.md to Guide.md deleted it on apply
    def test_apply_handles_a_rename_by_case(self):
        (self.plugin / "docs").mkdir()
        (self.plugin / "docs" / "guide.md").write_text("guide\n")
        FixBase.scan(self)
        s = FixBase.fix(self, "discovery", note="FAKE-CASE")
        self.assertEqual(s["state"], "ready", s.get("error"))
        FixBase.call(self, "apply_fix", fix_id=s["id"], confirm=True)
        names = [p.name for p in (self.plugin / "docs").iterdir()]
        self.assertEqual(len([n for n in names if n.lower() == "guide.md"]), 1, names)
        self.assertEqual((self.plugin / "docs" / names[0]).read_text(), "guide\n")

    call = FixBase.call
    call_err = FixBase.call_err
    wait_run = FixBase.wait_run


class Brief(unittest.TestCase):
    def test_skill_rules_are_short_and_ship_with_the_prompt(self):
        text = fix_mod.SKILL.read_text()
        self.assertLess(len(text.splitlines()), 120)
        self.assertIn("description", text)
        self.assertIn("name: grade-fix", text)


if __name__ == "__main__":
    unittest.main()


class Locks(unittest.TestCase):
    # regression (review): start_run and start_fix took the two managers' locks in opposite orders
    def test_scans_and_fixes_share_one_lock(self):
        server = mcp_server.Server(roots=[])
        self.assertIs(server.runs.lock, server.fixes.lock)
        self.assertIsNone(server.runs.busy())
        self.assertIsNone(server.fixes.busy())


class GitAttributes(FixBase):
    # regression (review 2): git archive applied .gitattributes (eol, export-ignore), so the copy and the commit
    # differed from what is in the repository
    def test_copy_is_the_committed_bytes(self):
        (self.repo / ".gitattributes").write_text("*.md text eol=crlf\nplugins/widgets/docs/** export-ignore\n")
        (self.plugin / "docs").mkdir()
        (self.plugin / "docs" / "guide.md").write_text("guide\n")
        git(self.repo, "add", "-A")
        git(self.repo, "commit", "-q", "-m", "attrs")
        self.scan()
        s = self.fix("discovery")
        self.assertEqual(s["state"], "ready", s.get("error"))
        blob = subprocess.run(["git", "cat-file", "-p", f"{s['branch']}:plugins/widgets/skills/make-widget/SKILL.md"],
                              cwd=self.repo, capture_output=True).stdout
        self.assertNotIn(b"\r\n", blob)
        self.assertIn(b"plugins/widgets/docs/guide.md", subprocess.run(
            ["git", "ls-tree", "-r", "--name-only", s["branch"]], cwd=self.repo, capture_output=True).stdout)
        self.assertEqual(len(s["files"]), 1, s["files"])
        base = fix_mod.state_dir() / "fixes" / s["id"] / "work" / "base"
        self.assertTrue((base / "docs" / "guide.md").exists())  # export-ignore did not drop it
        self.assertNotIn(b"\r\n", (base / "skills" / "make-widget" / "SKILL.md").read_bytes())  # eol did not convert it


class OtherProcess(FixBase):
    # regression (review 2): a fix running in another plugin-grade process showed as interrupted and could be discarded
    # regression (review 3): a pid reused after a crash made a fix look busy forever; the running process holds a lock
    def test_a_fix_running_elsewhere_is_left_alone(self):
        self.scan()
        s = self.fix("discovery")
        rec = fix_mod.state_dir() / "fixes" / s["id"] / "fix.json"
        lock = rec.parent / "run.lock"
        sleeper = subprocess.Popen([sys.executable, "-c", "import fcntl,os,sys,time; f=os.open(sys.argv[1], os.O_RDWR|os.O_CREAT); "
                                    "fcntl.flock(f, fcntl.LOCK_EX); print('locked', flush=True); time.sleep(30)", str(lock)],
                                   stdout=subprocess.PIPE, text=True)
        self.assertEqual(sleeper.stdout.readline().strip(), "locked")
        try:
            data = json.loads(rec.read_text())
            rec.write_text(json.dumps({**data, "state": "fixing", "pid": 999999}))
            self.server.fixes.stop_all()
            self.server = mcp_server.Server(roots=[self.dir])
            self.assertIn("another", self.call_err("discard_fix", fix_id=s["id"], path=str(self.plugin)))
            self.assertIn(s["branch"], git(self.repo, "branch", "--list", "plugin-grade/*"))
        finally:
            sleeper.kill()
            sleeper.wait()

    def test_a_crashed_fix_with_a_reused_pid_can_be_discarded(self):
        self.scan()
        s = self.fix("discovery")
        rec = fix_mod.state_dir() / "fixes" / s["id"] / "fix.json"
        data = json.loads(rec.read_text())
        rec.write_text(json.dumps({**data, "state": "fixing", "pid": os.getppid()}))  # alive, but not holding the lock
        self.server.fixes.stop_all()
        self.server = mcp_server.Server(roots=[self.dir])
        self.assertEqual(self.call("fix_status", fix_id=s["id"], path=str(self.plugin))["state"], "error")
        self.call("discard_fix", fix_id=s["id"], path=str(self.plugin))


class Leaks(unittest.TestCase):
    # regression (review 3): the secret check missed common forms and refused placeholders
    def test_finds_secrets_and_local_paths_but_not_placeholders(self):
        local = ["/Volumes/disk/plugins/widgets", "/Users/dev"]
        found = lambda text: fix_mod.find_leaks(text, "", local)
        self.assertTrue(found("aws_secret_access_key = wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"))
        self.assertTrue(found("//registry.npmjs.org/:_authToken=npm_abcdefghijklmnopqrstuvwxyz0123"))
        self.assertTrue(found("Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcdefghijklmnop"))
        self.assertTrue(found("token: abcdef0123456789abcdef"))
        self.assertTrue(found("see /Volumes/disk/plugins/widgets/README.md"))
        self.assertFalse(found("API_KEY=your_api_key_here"))
        self.assertFalse(found("token: <your token>"))
        self.assertFalse(found("export OPENAI_API_KEY=$OPENAI_API_KEY"))
        self.assertFalse(found("Config lives in ~/.codex/config.toml"))
        self.assertEqual(fix_mod.find_leaks("token: abcdef0123456789abcdef", "token: abcdef0123456789abcdef", local), [])
