export type TicketSize = 'XS' | 'S' | 'M' | 'L'
export type TicketStatus = 'Backlog' | 'Ready' | 'In progress' | 'In review' | 'Ready to merge' | 'Done' | 'Superseded' | 'Dropped'

/** A file attached to a ticket or its epic, as the brief names it. */
export type AttachmentRef = { id: string; name: string; type: string }
/** A memory Tick-it recalled for a ticket (get_ticket), as the brief lists it. */
export type MemoryRef = { key: string; kind: string; body: string; status: string; strength: number }

/** A question of an approval request, with the answer once given (get_ticket's approvals part). */
export type ApprovalQuestion = { id: string; text: string; recommended: string | null; state: string; answer: string | null }
/**
 * An approval request as get_ticket's `approvals` part lists it: the open one and the latest answered one.
 * The pane draws it read-only, an answered one with who answered and when.
 */
export type Approval = {
  id: string
  /** open, or the decision once answered. */
  state: 'open' | 'confirmed' | 'rejected' | 'rethink'
  subject: string
  /** What the request names; the pane counts them by kind (board, page, pull-request, picture, link). */
  items: { kind: string }[]
  questions: ApprovalQuestion[]
  /** GitHub login of the person who may answer, and of whom the request was asked. */
  reviewer: string
  /** Why the request no longer holds; null while it does (a request with a reason is stale). */
  staleReason: string | null
  /** ISO time the request was asked. */
  askedAt: string
  /** GitHub login of the person who answered (not the one asked); null while open, or when Tick-it does not name them. */
  answeredBy: string | null
  /** ISO time the request was answered; null while open, or when Tick-it does not give it. */
  answeredAt: string | null
}

/** One acceptance check of a ticket, as get_ticket names it. */
export type AcceptanceItem = { id: string; text: string; checked: boolean }

export type Ticket = {
  id: string
  title: string
  epic: string
  /** The epic's id, as Tick-it names it; absent for a ticket with no epic. Epics are matched and named to Tick-it by this, never by title. */
  epicId?: string
  size: TicketSize
  status: TicketStatus
  /** What the ticket is for, as markdown; absent when none was written. */
  description?: string
  acceptance: string[]
  /** The acceptance checks with their ticks (acceptanceItems of get_ticket); absent when Tick-it sent none, so the ticket pane lists the checks plainly. */
  acceptanceItems?: AcceptanceItem[]
  /** Keys of the tickets that must be Done first, and of those waiting on this one. */
  blockedBy?: string[]
  blocks?: string[]
  labels?: string[]
  url?: string
  /** ISO time the ticket is held until (Tick-it's notBefore); absent when it has no hold. */
  notBefore?: string
  /** The approvals part of get_ticket, read only for the taken ticket and the one the pane shows; absent when Tick-it did not answer it (an older Tick-it). */
  approvals?: Approval[]
  /** Read whole (get_ticket or update_ticket); a slim board row has no description, acceptance, links or url. */
  whole?: boolean
}

/** Token counts as the API reports them, summed over a review agent's run. */
export type ReviewUsage = {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

/** One review agent's run on one round of a ticket's stewarding. */
/** A blocking finding put as a question a person can answer: what record_runs takes as `findings[].question`. */
export type FindingQuestion = { headline: string; reason: string; options: { label: string; effect: string; action: 'fix' | 'accept' }[]; recommended?: string }

export type ReviewRun = {
  /** The subagent's id, as `$.agent.spawn` answered it. */
  agentId: string
  /** The repository (owner/name) the run was made in; absent on a run an older mod stored, which belongs to the repository it is first read in. */
  repository?: string
  ticket: string
  epic: string
  round: number
  /** The skill's folder name under `.tick-it/skills/`. */
  skill: string
  model: string
  startedAt: number
  /** The commit the reviewer ran on (git rev-parse HEAD when the round started); Tick-it records it with the run. */
  headSha?: string
  status: 'running' | 'done' | 'failed'
  /** The Claude Code session the run was spawned in: a running run of another session has no agent left to answer. */
  claudeSession?: string
  durationMs?: number
  /** Set on a reviewer skipped because no changed file matches its paths, or (from round 2) because it was clean and no file changed since its last run matches them, or at most its `carryLines` lines changed, so its verdict carries forward: the reason, sent as `notApplicable`. */
  notApplicable?: string
  /** Set on a reviewer started outside its skill's sizes or paths: what the change touches (`change`) or a ticket label (`label`). One that neither starts repeats its last run's, else `change`. */
  trigger?: 'change' | 'label'
  /** Set on a failed run that answered clean, fixed or gone while the checkout was not the pull request's head or had uncommitted changes: why. Kept locally, never sent to Tick-it. */
  voided?: string
  /** Set on a failed run of a reviewer that applied but could not be started: the refusal. */
  reason?: string
  usage?: ReviewUsage
  /** What the run would cost at API list prices; absent for a model with no price. */
  costUsd?: number
  blocking?: number
  optional?: number
  /** The file holding the reviewer's whole answer, beside the session's audit file; the fix prompt names it. The path is never sent to Tick-it; the file is attached to the ticket only with steward.uploadReports. */
  report?: string
  /** The BLOCKING lines, handed to the fix round. */
  findings?: string[]
  /** Every BLOCKING and OPTIONAL line as a finding, sent to Tick-it as the run's findings. */
  items?: { severity: 'blocking' | 'optional'; file?: string; line?: number; text: string; /** From the reviewer's `[low impact]` or `[impacting]` marker on a BLOCKING line, which is left out of `text`. */ impact?: 'low' | 'impacting'; /** From the lines under a BLOCKING line; left out when they make no question Tick-it takes. */ question?: FindingQuestion; /** An earlier blocker the reviewer verified still open: counted and listed in the pane, not sent as a finding. */ open?: true }[]
  /** The open blocking findings of earlier rounds this reviewer was given, numbered from 1 in this order. */
  earlier?: { id?: string; file?: string; line?: number; text: string }[]
  /** The prompt and description the reviewer was spawned with: a run that failed or gave no verdict is started again with them. Kept locally, never sent to Tick-it. */
  prompt?: string
  description?: string
  /** On a ux-evidence run: each confirmed picture's content hash by name when it was started, so a later round names only those added or changed. Kept locally, never sent to Tick-it. */
  pictures?: Record<string, string>
  /** Set on the second run of a reviewer in a round, started because the first failed or gave no verdict: it is not retried again. */
  retry?: true
  /** Set on the short run that asks a reviewer for the VERDICT line its answer left out (TCK-138), or to correct a VERDICT: changes over OPTIONAL lines alone (TCM-234): it is not the retry; a run that gives no verdict after it is run again in full. */
  asked?: true
  /** Set on the short run that corrects a verdict: the OPTIONAL and FINDING lines of the answer it corrects, read as its own when it is clean. Kept in the session, not sent to Tick-it. */
  kept?: string
  /** Set on a failed run: `no-verdict-line` when its turn ended with an answer with no VERDICT line, else `run-failed`; sent as the stop's `failure`. `timeBox` is set when the run was ended for using its time limit. */
  failure?: 'run-failed' | 'no-verdict-line'
  timeBox?: true
  /** The time this run may use before it is ended, when not the usual 10 minutes: set for the tests reviewer (TCK-174). */
  limitMs?: number
  /** The last 3 lines of a failed run's answer, clipped and with credential-shaped words left out: the stop's note says them. */
  tail?: string
  /** The reviewer's verdict on each of those, sent to Tick-it as the run's verdicts. */
  verdicts?: { /** The Tick-it id of the finding, when it came from Tick-it: Tick-it closes that finding on a fixed or gone verdict. */ finding?: string; file?: string; text: string; verdict: 'fixed' | 'open' | 'gone'; reason: string; /** From the marker on the FINDING line, which is left out of `reason`. */ impact?: 'low' | 'impacting' }[]
}

/** A report_review call that was accepted (hooks/report-review.ts): what a text report's BLOCKING, OPTIONAL, FINDING and question lines say, as fields. */
export type ReportCall = {
  findings: { severity: 'blocking' | 'optional'; file?: string; line?: number; text: string; impact?: 'low' | 'impacting'; question?: FindingQuestion }[]
  /** `number` is the one the reviewer's prompt gave the earlier finding. */
  earlier: { number: number; verdict: 'fixed' | 'open' | 'gone'; reason?: string; impact?: 'low' | 'impacting' }[]
}

/**
 * A main-loop turn spent on a ticket: building it (the ticket taken), fixing
 * a review round's findings, or woken by a reviewer's report or a notification
 * while the ticket is under review. Sent to Tick-it beside the review runs.
 */
export type WorkRun = {
  /** turn-<the turn's id>. */
  agentId: string
  /** The repository (owner/name) the run was made in; see ReviewRun. */
  repository?: string
  ticket: string
  kind: 'build' | 'fix' | 'wake'
  round?: number
  model: string
  status: 'done' | 'failed'
  durationMs: number
  /** When the turn began, by this machine's clock, so Tick-it orders a fix against the reviews on one clock. */
  startedAt?: number
  usage?: ReviewUsage
  costUsd?: number
}

/** Anything the outbox sends: a review run (no kind) or a work run. */
export type OutboxRun = ReviewRun | WorkRun

/** A link_pull_request call Tick-it has not taken yet. */
export type PendingLink = { repository: string; key: string; branch: string; number?: number }

/** A run Tick-it rejected, taken out of the outbox so it is not sent again. */
export type DroppedRun = {
  run: OutboxRun
  /** Tick-it's reason, which names the field it rejected. */
  reason: string
  at: number
}

/** A ticket's newest pull request as list_pull_requests last told the pane. */
export type PullRequestView = {
  number: number
  state: 'open' | 'closed' | 'merged' | 'unknown'
  draft: boolean
  /** CI on its latest commit; null when none has reported. */
  ci: 'pending' | 'success' | 'failure' | null
  /** Its branch lacks commits its base has; null while GitHub has not said. */
  behind: boolean | null
  /** GitHub reports a merge conflict with its base. */
  conflicting: boolean
  /** It is in the merge queue: the queue owns its branch. */
  queued: boolean
  /** The repository's merge queue is on (get_repository_settings: mergeQueue), read only for a pull request that is behind, not conflicting and not queued; null when Tick-it did not say (read as off). */
  queueOn?: boolean | null
  /** Tick-it has already told the ticket's session about CI failing on the current head commit. */
  ciInstructed: boolean
  /** The name of every failing check as Tick-it gave it, the ones `failedChecks` leaves out included: matched against the ticket's `waitsOnBugs`. */
  failedNames?: string[]
  /** Tick-it carries the review of an earlier commit over to this head, which only merged the base (reviewCarriedOver of list_pull_requests); absent when false or when an older Tick-it does not say. */
  reviewCarriedOver?: boolean
  /** Its page on GitHub; absent on one read by an older mod. */
  url?: string
  /**
   * The commit its branch is at on GitHub (headSha of list_pull_requests); absent when Tick-it did not say. When Tick-it names another commit but origin's branch is at the
   * checked-out one, it is the checked-out one (Tick-it has not caught up with the push), and `ci`, `behind`, `conflicting` and the failed checks say nothing of the old head.
   */
  headSha?: string
  /** Its head branch (branch of list_pull_requests); absent when Tick-it did not say. */
  branch?: string
  /** The checks of its latest commit that failed (checks of list_pull_requests, result failure): at most 10, each with at most 20 of its first failing lines, control characters taken out. Absent when Tick-it gave no checks or none failed. */
  failedChecks?: { name: string; lines: string[] }[]
  /** How many more checks failed than failedChecks holds; absent when none. */
  failedMore?: number
  /** The ticket it was read for: the band shows it for no other (TCK-159). */
  ticket?: string
  /** When it was last read, by the engine's clock: the band says so, as nothing reads it between turns. */
  readAt?: number
}

export type StewardPhase = 'reviewing' | 'fixing' | 'done' | 'stopped'

/** A session Tick-it started for a ticket, which this session reports progress to. */
export type StartedSession = {
  /** Tick-it's id for the session, from its first message. */
  id: string
  repository: string
  ticket: string
  status: 'working' | 'reviewing' | 'fixing' | 'waiting' | 'done' | 'stopped'
  /** The diff's changed lines when it was last reported waiting: a turn that leaves them as they are only read, and does not report it working. */
  waitingLines?: number | null
  /** A question it asked with ask_question is open: 'now' until the asking turn ends, then the head and changed lines it ended at. Gone once the answer arrives, a later turn does work or r moves on. */
  asked?: 'now' | { head: string; lines: number | null }
  /** r was pressed while that question was open: the next turn end does not wait on it again, so the review round starts. */
  askedMovedOn?: true
  /** When it last reported, by the engine's clock. */
  reportedAt: number
  /** The summary of its last report that carried one: the heartbeat repeats it unchanged (TCK-136). */
  summary?: string
  /** The Claude Code session it belongs to: a later session in the same folder does not pick it up. */
  claudeSession?: string
  /** Started by a continue line: the ticket was already In review or Ready to merge and is not moved, so the session is done when its turn ends with the ticket not In review. */
  continued?: boolean
  /** Started by a start line with the merge-only marker line: the ticket is not moved, and the turn's end reports done or stopped, never working. */
  mergeOnly?: boolean
}

/** Where the stewarding of one ticket stands. */
export type Steward = {
  ticket: string
  round: number
  phase: StewardPhase
  /** Shown as round x/y; the stop is the round limit of the change's size plus the round past it. */
  maxRounds: number
  note?: string
  /** After a stop at the review budget or round ceiling, Tick-it's reviewRecommendation as one line (hooks/notice.ts); the pane shows it. */
  recommendation?: string
  /** A fix, ticking or commit prompt was sent and its own turn has not started (TCK-152): `behind` is the id of the turn that runs ahead of it, whose end starts no round (null while none has), `line` the prompt's first line, by which its own turn is known. */
  queued?: { behind: string | null; line: string }
  /** A fix, ticking or commit prompt not sent because a question was open (TCK-169): the first turn's end that finds the session no longer waiting on it sends it, and so does `r` with no turn running. */
  heldAsk?: { text: string; kind: 'fix-round' | 'ticking' }
  /** The fix prompt asked for one helper to do the round's fixes (steward.fixHelper): a subagent the main conversation starts during that fix is recorded as the fix's cost. */
  helper?: boolean
  /** Stopped while a fix turn was running: that turn has not ended yet. */
  fixing?: boolean
  /** Claude has been asked, in this round's turn, to tick the acceptance checks it has met: a clean round that still has one unticked asks a person. */
  ticking?: boolean
  /** Stewarding stopped with the pane's `s`: the rerun tool starts nothing until `r`. */
  byPerson?: true
  /** One reviewer was run again (the rerun tool): `others` are the other review skills that apply, each of which must have reviewed the head clean before a round reads clean, It stays on the ticket's steward until a round starts or carries forward every applicable reviewer, or finds each already clean on its head. */
  rerun?: { skill: string; others: string[]; head?: string }
  /** Stewarding stopped by the mod itself (the round limit or the review budget), not by the stop button: a fix made later is still reviewed once. */
  stoppedBy?: 'mod'
  /** Stopped because no checkout of the ticket's repository was found: the round starts at the first turn's end that finds one. */
  noCheckout?: true
  /** With noCheckout: the waiting round reviews a fix, and starts as that when the checkout is found. */
  resume?: 'after-fix' | 'after-stop'
  /** This round reviews a fix made after the mod stopped: if it still has blocking findings the mod stops again and starts no further round. */
  afterStop?: boolean
  /** Set when the round started no reviewer because the review of an earlier commit carries over (TCK-52): the pane says so, by that commit's short hash when it is known. It stays while the round settles. */
  carriedOver?: string
  /** The round's only blocking findings were the pull request's own and the review budget has no room for a reviewer round: after the fix the pull request is read again and settles the round. */
  pullRequestOnly?: boolean
  /** Whose move it is, as Tick-it last said at the check-in before the session went idle (`session`, `reviewers`, `queue`, `person` or `nothing`); the pane shows it. */
  waitingOn?: string
  /** Done as far as the session goes, with an acceptance check not ticked (or not readable): a person ticks it (TCK-159). */
  unticked?: true
  /** Done with no reviewer applying, so the band does not call it reviewed (TCK-159). */
  unreviewed?: true
  /** Stopped because these reviewers gave no VERDICT: a late one from any of them settles the round again (TCK-175). */
  noVerdict?: string[]
  /** Tick-it said (sessionStopped) that its session is stopped: the pane shows it until a report says otherwise. */
  tickitStopped?: string
  /** The round holds `held` reviewers back until CI finishes on `head` (TCK-157), since `since`; the round settles only once they have started. */
  ciWait?: { head: string; pullRequest: number; since: number; held: { skill: string; model?: string; prompt: string; description: string; earlier?: ReviewRun['earlier']; limitMs?: number; pictures?: ReviewRun['pictures']; trigger?: ReviewRun['trigger'] }[] }
  /** Restored from a round a resume cut short (TCK-180): when that round starts again, a reviewer with a recorded verdict on the head is not started. */
  resumed?: true
  /** Blocking findings raised in a round the CI wait's limit stopped (TCK-157): `r`, or Tick-it's resume, sends them to be fixed. */
  unfixed?: string[]
  /** Stopped because every failing check is one the ticket waits on a bug for: the move to In review that follows is a round as any other, not the one review after a stop. */
  bugWait?: true
  /** For a blocking finding (skill, file and text) a person decided (decide_finding), the round the mod first saw the decision in: appearances up to it no longer count towards the two-fix-round limit (TCK-80). */
  decidedFrom?: Record<string, number>
}

/** A stop the mod made that Tick-it has not taken yet: the whole report_session call, sent again with the outbox so the need is not lost. */
export type PendingStop = { repository: string; session: string; args: Record<string, unknown> }

/** What Tick-it's record_runs answer said of a round (roundVerdict, next): `skills` are the reviewers an `incomplete` round names. */
export type TickitRound = { ticket: string; round: number; verdict: 'clean' | 'blocked' | 'incomplete' | 'running'; skills: string[]; next?: string }

/** What the last take did to the checkout: the branch it checked out, or why it checked out none (hooks/work.ts). */
export type BranchCheckout = { ticket: string } & ({ branch: string; created: boolean; pullRequest?: number } | { why: string })

/** What a resumed session keeps, stored beside the started session (hooks/resume.ts). */
export type ResumeState = {
  /** The Claude Code session and the repository it belongs to: another session, or another repository, restores none of it. */
  claudeSession: string
  repository: string
  current: string | null
  baseCommit: string | null
  takenOnDefault: boolean
  steward: Steward | null
  reviewNext: string | null
  /** The repository with no origin the ticket was taken in. */
  local?: string
}

declare module 'claude-code' {
  interface PluginComponents {
    /** The row `tick-it.round`, the chat's notice of how a review round ended (hooks/notice.ts). */
    'tick-it': { round: { text: string } }
  }

  interface PluginState {
    'tick-it': {
      tickets: Ticket[]
      /** Why the board could not be read from Tick-it, shown with the cached board; null once it is read. */
      boardError: string | null
      /** The repository the board's tickets were listed from, which a take from the pane means. */
      listedIn: string | null
      current: string | null
      /** The ticket in hand or being stewarded and its repository, which holds wherever the shell goes. */
      takenIn: { ticket: string; repository: string; local?: string } | null
      /** The ticket the details pane shows; the taken one when null. */
      viewed: string | null
      /** The link to the session last started from the ticket pane. */
      sessionLink: { ticket: string; href: string } | null
      /** The ticket's changed lines; null when they have not been, or cannot be, counted. */
      diffLines: number | null
      wakes: string | null
      watchedPullRequest: number | null
      /** The current ticket's newest pull request; the last one read stays when a read fails. */
      pullRequest: PullRequestView | null
      /** Why the pull request could not be read from Tick-it; null once it is read. */
      pullRequestError: string | null
      /** The session Tick-it started this one as, if it did. */
      started: StartedSession | null
      /** The Tick-it session this Claude Code session has per ticket (`owner/name#KEY`, owner/name in lower case): what a take of it names. */
      takeSessions: Record<string, string>
      /** What the last take did to the checkout; null before one, and after a resume. */
      branchCheckout: BranchCheckout | null
      /** The commit the current ticket was taken at; null when not known. */
      baseCommit: string | null
      /** Whether the current ticket was taken with the default branch checked out. */
      takenOnDefault: boolean
      reviews: ReviewRun[]
      /** Each reviewer run's accepted report_review call, by agent id, until its report is taken. */
      reviewCalls: Record<string, ReportCall>
      /** Whether report_review was registered: the review prompt names it only then. */
      reportTool: boolean
      steward: Steward | null
      /** The id of the main loop's turn that is running; null between turns (TCK-152). */
      runningTurn: string | null
      /** The prompt about to start a turn came from a peer message or a task notification (TCK-168). */
      wakePrompt: boolean
      /** The id of the main-loop turn such a prompt started; null for any other turn (TCK-168). */
      wakeTurn: string | null
      /** What each running turn's model requests have cost, by loop and turn (TCM-227); null once one has no price. */
      requestCosts: Record<string, number | null>
      /** A ticket Claude moved to In review itself, whose review agents start when the turn ends. */
      reviewNext: string | null
      /** With steward.quiet, the reviewers whose report was taken (a waiting note aside), so a later report of one is delivered. */
      reportedRuns: string[]
      /** The reviewers whose last turn ended with the agent still working: the report that follows is a waiting note, consumed without counting as their one report. */
      noteDue: string[]
      /** The subagents of a fix that asked for a helper (steward.fixHelper), by agent id: their turns are recorded as that round's fix. */
      fixHelpers: Record<string, { ticket: string; round: number }>
      /** What each subagent sent with SubagentHandback, by agent id, until its turn ends. */
      handedBack: Record<string, string>
      /** What Tick-it asked of the session (resolving a merge conflict), handed to Claude when the turn ends. */
      pendingInstructions: string[]
      /** The stop reports Tick-it has not taken yet. */
      unsentStops: PendingStop[]
      /** The round verdict Tick-it's last record_runs answer gave, with the reviewers it names. */
      tickitRound: TickitRound | null
      /** A report_session answer carried a resume instruction that the next check-in acts on. */
      resumeAsked: boolean
      /** The `next` the last check-in submitted as a prompt, so the same one is never submitted twice in a row. */
      lastNext: string | null
      /** The `<ticket> <bug key>` pairs the person has been told the pull request's CI waits on. */
      bugsTold: string[]
      /** Finished runs not yet accepted by Tick-it. */
      outbox: OutboxRun[]
      /** Why the last send to Tick-it failed; null once one succeeds. */
      syncError: string | null
      /** Runs Tick-it rejected, newest last. */
      dropped: DroppedRun[]
      /** The security areas Claude has been pointed at for a ticket's edits, so each is named once. */
      securityNudged: { ticket: string; areas: string[] }
    }
  }
}

/** A milestone as list_milestones answers it, in roadmap order. */
export type MilestoneView = {
  title: string
  dueOn: string | null
  epics: { id?: string; title: string; tickets: number; done: number }[]
  tickets: number
  done: number
}
