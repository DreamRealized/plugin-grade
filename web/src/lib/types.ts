export type Area = 'geo' | 'rec' | 'bench'

export type CheckSpec =
  | { file_exists: string }
  | { grep: { file: string; re: string } }
  | { not_grep: { file: string; re: string } }
  | { run: string }
  | { output_contains: string }
  | { output_regex: string }

export type CheckKind = 'file_exists' | 'grep' | 'not_grep' | 'run' | 'output_contains' | 'output_regex'

export type RubricLine = { id: string; ask: string; weight?: number; '1'?: string; '2'?: string; '3'?: string; '4'?: string; '5'?: string }

export type Case = {
  /** client-only, never saved */
  _key?: string
  id: string
  prompt: string
  workspace?: string
  timeout_sec?: number
  network?: boolean
  checks?: CheckSpec[]
  rubric?: RubricLine[]
}

export type Geo = {
  questions: string[]
  off_topic?: string[]
  recommend?: string[]
  competitors?: string[]
  holdout?: number
  web_search?: boolean
  workspace?: string
}

export type Bench = {
  plugin: string
  models: string[]
  judges?: string[]
  trials?: number
  parallel?: number
  timeout_sec?: number
  geo?: Geo
  cases?: Case[]
  score?: { checks?: number; rubric?: number }
  pass?: Partial<Record<'selection' | 'false_trigger' | 'rec_share' | 'score' | 'lift' | 'pass_k', number>>
  providers?: Record<string, unknown>
  [k: string]: unknown
}

export type ModelInfo = { slug: string; name: string; efforts: string[] }

export type PluginEntry = {
  path: string
  name: string
  display_name: string
  version: string
  description: string
  skills: number
  has_bench: boolean
  runs: number
}

export type Finding = { id: string; field?: string; why: string; fix: string; severity?: string }
export type Listing = { score: number; checks: number; findings: Finding[] }

export type PluginInfo = {
  plugin: {
    name: string
    version: string
    display_name: string
    description: string
    path: string
    mcp_servers: string[]
    skills: { name: string; description: string; tokens: number }[]
  }
  listing: Listing
}

export type Rate = { pct: number; lo: number | null; hi: number | null; k: number; n: number }
export type Mean = { mean: number | null; half?: number | null; lo?: number | null; hi?: number | null; n?: number; verdict?: string; cases?: number }

export type ModelResult = {
  errors: number
  runs: number
  failed?: { with: number; without: number }
  selection?: Rate
  first_pick?: Rate
  false_trigger?: Rate
  rec_share?: Rate
  rec_position?: number
  score?: Mean
  score_without?: Mean
  lift?: Mean
  pass_k?: { pct: number; k: number; n: number }
  tokens?: number | null
  seconds?: number | null
  flags: string[]
}

export type GradeArea = 'listing' | 'discovery' | 'recommend' | 'benchmark'
export type Band = 'excellent' | 'good' | 'fair' | 'poor'
export type Grade = {
  overall: number | null
  band: Band | null
  areas: Partial<Record<GradeArea, { score: number; n: number; by_model?: Record<string, number>; lift?: number; static?: boolean }>>
  by_model: Record<string, number>
  issues: { area: string; model: string; metric: string }[]
  low_confidence: boolean
  weights: Record<GradeArea, number>
}

/** The copy of a report that may be uploaded: scores, grade and advice, no prompts, paths or transcripts. */
export type PublicReport = {
  version: number
  meta: Partial<Summary['meta']>
  grade: Grade
  models: Record<string, ModelResult>
  cases: Summary['cases']
  questions: Record<string, Record<string, { k: number; n: number }>>
  errors: Record<string, number>
  judges: Summary['judges']
  listing: Listing | null
  advice: string | null
}

export type Summary = {
  grade?: Grade
  models: Record<string, ModelResult>
  cases: Record<string, Record<string, { score: number | null; checks: number | null; rubric: number | null; n: number }>>
  questions: Record<string, { kind: 'select' | 'offtopic'; split: string; by_model: Record<string, { k: number; n: number }> }>
  errors: { key: string; model: string; kind: string; item: string; error: string }[]
  judges: { lines?: number; mean_spread?: number; exact_agree_pct?: number }
  listing?: Listing
  meta: {
    run_id: string
    target: string
    target_version: string
    target_hash: string
    models: string[]
    judges: string[]
    jobs: number
    rivals: string[]
    started: string
    finished?: string
    stopped?: boolean
    options?: { only: Area[]; split: string; tag: string }
  }
}

export type RunEntry = {
  run: string
  target: string
  version: string
  hash: string
  models: string[]
  jobs: number
  started: string
  finished?: string
  stopped: boolean
  tag: string
  areas: Area[]
  errors: number
  /** a Quick fix's own check run, on the original or the fixed copy */
  fix_check?: boolean
}

export type Report = { view: 'report'; run: string; summary: Summary; runs: RunEntry[]; advice: string | null; public?: PublicReport }

export type Estimate = { runs: Record<string, number>; total_runs: number; minutes: number; tokens: number; basis: string }

export type RunStatus = {
  run_id: string
  run: string
  state: 'running' | 'done' | 'stopped' | 'error'
  done: number
  total: number
  error: string | null
  /** sessions per kind (select, offtopic, recommend, bench) plus judge, for the scan screen */
  areas?: Record<string, { done: number; total: number }>
  /** sessions running right now */
  active?: { kind: string; model: string; arm: string; item: string; text: string }[]
  log: string[]
  cursor: number
  started: string
  finished: string | null
  stop_reason: string | null
  path: string
}

export type CompareRow = { model: string; metric: string; before: number; after: number; delta: number; lo?: number; hi?: number; verdict?: string }

export type Trial = {
  key: string
  kind: string
  model: string
  arm: string
  trial: number
  item: string
  text: string
  split?: string
  error: string | null
  failed?: string
  picked?: boolean
  picks?: string[]
  installed?: string[]
  mentions?: string[]
  score?: number
  check_rate?: number
  rubric_score?: number
  checks?: { check: string; kind: string; passed: boolean; detail: string }[]
  verdicts?: { judge?: string; scores: Record<string, number>; evidence?: Record<string, string>; summary?: string }[]
  final_message?: string
  commands?: { command: string; exit_code: number | null; output: string }[]
  seconds?: number
  tokens?: number
}

export type FixState = 'preparing' | 'fixing' | 'checking' | 'verifying' | 'ready' | 'no_change' | 'rejected' | 'error' | 'stopped' | 'applied' | 'discarded'
export type FixPlan = {
  started: boolean
  fix_id?: string
  area: GradeArea
  mode: 'git' | 'copy'
  branch: string | null
  fixer_model: string
  sessions: number
  check_sessions: number
  check_split: string
  seen_questions: boolean
  minutes: number
}
export type FixPr = {
  can_open: boolean
  why?: string
  remote?: string
  repo?: string | null
  base?: string
  branch?: string
  gh?: boolean
  pushed?: boolean
  url?: string | null
  compare_url?: string | null
  gh_error?: string
  /** local commits not on the remote that this push would publish too (newest first, at most 21) */
  extra_commits?: string[]
  /** the pull request text, in the preview */
  body?: string
}
export type FixStatus = {
  id: string
  area: GradeArea
  state: FixState
  error: string | null
  mode: 'git' | 'copy'
  branch: string | null
  base: string | null
  title: string
  summary: string
  changes: { file: string; why: string }[]
  notes: string[]
  peeked: boolean
  check: { split?: string; rows?: CompareRow[]; before?: number; after?: number; fixed?: string[]; new?: string[]; before_run?: string; after_run?: string }
  verdict: 'better' | 'same' | 'worse' | null
  commit: string | null
  diff: string
  files: { file: string; added: number; removed: number }[]
  pr: FixPr
  log: string[]
  cursor: number
  progress: { done: number; total: number; run: string } | null
}
