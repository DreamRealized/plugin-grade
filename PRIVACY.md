# Privacy

Plugin Grade runs on your own computer. The only thing that ever leaves it for our side is a scan you
choose to save to the cloud, and only its scores.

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
- **The hosted page.** It talks to the grader on your own computer (127.0.0.1) and to its own `/api`; its
  security policy blocks any other address. It has no analytics or tracking cookies. Vercel, which serves
  the page and stores the reports, keeps its usual request logs.

Questions or deletion requests: open an issue at https://github.com/adamma1024/plugin-grade/issues.
