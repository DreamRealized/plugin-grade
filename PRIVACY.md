# Privacy

Plugin Grade runs on your own computer. Two things leave it for our side: a scan you choose to save to
the cloud (only its scores), and anonymous usage data, which you can turn off.

- **What it reads.** The plugin folders you point it at, and your Codex login (`~/.codex/auth.json`), which
  it uses only to start Codex sessions and to show which account a sign-in uses. It never copies the
  login anywhere else.
- **What it sends to OpenAI.** Grading runs are ordinary Codex sessions on your login, so your test prompts
  and the plugin's files go to OpenAI the same way any Codex session does, under OpenAI's terms.
- **What it stores on your computer.** Run results under each plugin's `.plugin-grade/` folder, and web
  sign-ins under `~/.plugin-grade/` (file mode 0600). Delete those folders to remove them.
- **Cloud saving (optional).** On https://plugin-grade.vercel.app you can sign in with GitHub and press
  **Save to cloud**. That uploads one scan's report: the plugin's name, version and content hash, the
  model and rival plugin names, test case ids, the scores and confidence intervals per area and model,
  counts of passed and failed sessions, and the listing findings (fixed messages about the plugin's
  manifest). It does **not** upload your discovery questions, test case prompts, checks, rubric text,
  Codex transcripts, the improvement advice (it quotes your questions and carries diffs of your plugin),
  file paths or error messages; the server checks every field's shape and size and refuses anything else.
  Each account can save 30 scans an hour.
  - GitHub sign-in asks for no permissions: we read your public profile (numeric id, login, name, avatar)
    once to know whose reports are whose, and do not keep the GitHub token.
  - Reports are kept in a private Vercel Blob store, readable only by the site's server. A session cookie
    (HttpOnly, Secure, 30 days) keeps you signed in.
  - **Share** makes a link anyone can open without signing in; it does not show who shared it, and the
    page says the scores are self-reported (we do not re-run them). Turn the
    link off or delete the report on the **Saved scans** page at any time; deleting removes the report
    and its link. Each account keeps up to 500 reports; older ones are deleted first.
- **Anonymous usage data (on by default, off with one switch).** The app sends events such as "scan
  started", "Scan again clicked", "Save to cloud clicked", "Quick fix opened a PR", and errors, so we can see
  what is used and fix what breaks. Each event holds a name, a time, the app version, whether it came from
  the hosted or the local page, numbers and short labels (area names, session counts, a verdict), and two
  random ids: one kept in your browser, one per tab. It never holds plugin code, file paths, questions,
  test cases, plugin names, error text or your GitHub account: every event and value must be on a fixed
  list in the app's source (`web/shared/event-catalog.ts`), and errors are counted by kind (for example
  "network" or "busy"), never by their text. The browser id is only used as a keyed hash, inside a
  fixed-size counter of daily people. Turn it off in **Settings → Usage data** or from the first-run
  notice; turning it off also forgets the browser id. Browsers that send Do Not Track or Global Privacy
  Control never send it. Only daily counts are stored, not individual events.
- **Plugin ranking.** Saved scans (not unsaved ones) feed an internal ranking of plugins by score: the
  plugin name, its best and latest score, models, and how many accounts saved it, without saying which.
  Deleting a saved scan removes it from the ranking. The scores are the savers' own; we do not re-run them.
- **Quick fix.** Runs on your computer with your Codex login. Codex edits a plain copy of the plugin; only
  text edits are kept, and plugin-grade writes them as one commit on a new branch without touching your
  checkout. It is pushed and the pull request opened with your own git and `gh` login, only after you
  confirm. Nothing about the
  fix is uploaded beyond the anonymous events above (area, verdict, whether a PR was opened).
- **The hosted page.** It talks to the grader on your own computer (127.0.0.1) and to its own `/api`; its
  security policy blocks any other address. It sets no tracking cookies. Vercel, which serves the page and
  stores the reports and events, keeps its usual request logs.

Questions or deletion requests: open an issue at https://github.com/DreamRealized/plugin-grade/issues.
