import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'
import type { ReviewRun, ReviewUsage, Steward, WorkRun } from '../types'
import { APPROVAL_MESSAGE, answeredIds, BREAKDOWN_SUGGESTION, MAX_FINDINGS, RERUN_TOOL, STOP_CODES, KEEP_REVIEWS } from './state'
import { findCurrent, refreshPullRequest, statusOnTickit, showStatus } from './board'
import { refreshDiff, submitPrompt, takeUnseenHead, report, recordPullRequest, firstLine, finish, stopHeartbeat, parkOnQuestion, handOverQuestionAnswer, releaseHold } from './work'
import { gaveVerdict, stillWorking, optionalOnly, correction, failure, failureOf, missingVerdict, askVerdict, keptLines, tailOf, costOf, openVerdictLines, checkoutProblem, readFindings, readImpact, saveReviews, setSteward, stopReview, startRound, settleRound, checkIn, readVerdict, findSkills, ticketHere, askForTurn, headMovedSinceReview, offerBreakdown, recordedReviews, lastRecordedRound, otherReviewingSession, spawnOnModel } from './reviews'
import type { CheckIn } from './reviews'
import { queue, flush } from './outbox'
import { checkoutDir, runThere } from './tickit'
import { log, noteTurn, saveReport, takeTurn } from './log'
import { addSpend, stoppedBy } from './backstops'
import { saveResume } from './resume'
import { callLines, readReport } from './report-review'
import type { Reading } from './report-review'
import { noteStartingContext } from './starting-context'
import { stewardSetting } from './upload-reports'

// Declared in this file: the engine reads an atom only where it is written (a module cannot use one imported from state.ts).
const tickets = atom({ plugin: 'tick-it', key: 'tickets' } as const, [])
const current = atom({ plugin: 'tick-it', key: 'current' } as const, null)
/** The session Tick-it started this one as: set by its first message, reported to as the work goes on. */
const baseCommit = atom({ plugin: 'tick-it', key: 'baseCommit' } as const, null)
const startedSession = atom({ plugin: 'tick-it', key: 'started' } as const, null)
const pullRequestError = atom({ plugin: 'tick-it', key: 'pullRequestError' } as const, null)
const pullRequest = atom({ plugin: 'tick-it', key: 'pullRequest' } as const, null)
const takenIn = atom({ plugin: 'tick-it', key: 'takenIn' } as const, null as { ticket: string; repository: string; local?: string } | null)
const reviews = atom({ plugin: 'tick-it', key: 'reviews' } as const, [])
/** Each reviewer's accepted report_review call, by agent id (set in hooks/session-hooks.ts). */
const reviewCalls = atom({ plugin: 'tick-it', key: 'reviewCalls' } as const, {})
const steward = atom({ plugin: 'tick-it', key: 'steward' } as const, null)
/** The subagents started during a fix that asked for a helper (steward.fixHelper), by agent id, with the ticket and round their turns are recorded on. */
const fixHelpers = atom({ plugin: 'tick-it', key: 'fixHelpers' } as const, {} as Record<string, { ticket: string; round: number }>)
/** The last UI-evidence refusal told to Claude at a turn end: the same one is not sent again, so a session that cannot fix it is not woken every turn. */
const lastUiRefusal = atom({ plugin: 'tick-it', key: 'lastUiRefusal' } as const, null as string | null)
const diffLines = atom({ plugin: 'tick-it', key: 'diffLines' } as const, null)
const turnRunning = atom({ plugin: 'tick-it', key: 'turnRunning' } as const, false)
const runningTurn = atom({ plugin: 'tick-it', key: 'runningTurn' } as const, null as string | null)
const wakes = atom({ plugin: 'tick-it', key: 'wakes' } as const, null as string | null)
const pendingInstructions = atom({ plugin: 'tick-it', key: 'pendingInstructions' } as const, [] as string[])
/** The prompt the mod submitted to start the turn now running (with the head and changed lines it began at), so the turn's end can tell a plugin prompt from one a person typed (TCK-98). */
const pluginPrompt = atom({ plugin: 'tick-it', key: 'pluginPrompt' } as const, null as { text: string; head: string; lines: number; started?: boolean } | null)
/** Consecutive plugin-prompt turns that changed nothing, and whether the loop breaker has stopped the prompts until a person types or Tick-it asks to resume. */
const promptLoop = atom({ plugin: 'tick-it', key: 'promptLoop' } as const, { count: 0, stopped: false })
/** The head and changed lines when a peer's message or a task notification started a turn (hooks/session-hooks.ts, TCK-188). */
const messageTurn = atom({ plugin: 'tick-it', key: 'messageTurn' } as const, null as { head: string; lines: number } | null)
/** The head and changed lines at the last turn-end working report: a turn that leaves both as they were, and wrote nothing, sends none (TCK-98). */
const workingMark = atom({ plugin: 'tick-it', key: 'workingMark' } as const, null as { head: string; lines: number } | null)
/** A tool that writes ran in the turn now running. */
const wrote = atom({ plugin: 'tick-it', key: 'wrote' } as const, false)
/** A report_session answer carried a resume instruction. */
const resumeAsked = atom({ plugin: 'tick-it', key: 'resumeAsked' } as const, false)
const approvalsTaken = atom({ plugin: 'tick-it', key: 'approvalsTaken' } as const, [] as string[])
/** A ticket Claude moved to In review itself: its review agents start when the turn ends. */
const reviewNext = atom({ plugin: 'tick-it', key: 'reviewNext' } as const, null)
/** The mod's reviewers whose report was taken (a waiting note aside): a later report of one (a person or Claude resumed it) answers whoever asked, so it is delivered. */
const reportedRuns = atom({ plugin: 'tick-it', key: 'reportedRuns' } as const, [] as string[])
/** The mod's reviewers whose last turn ended with the agent still working (it waits on a command): the report that follows is a note, not the run's one report (TCK-193). */
const noteDue = atom({ plugin: 'tick-it', key: 'noteDue' } as const, [] as string[])
/** What each subagent sent with SubagentHandback, by agent id, until its turn ends: read there when the turn's own answer is empty. */
const handedBack = atom({ plugin: 'tick-it', key: 'handedBack' } as const, {} as Record<string, string>)

/** A turn's tokens as a run holds them. */
const usageOf = (u: { input_tokens: number; output_tokens: number; cache_read_input_tokens: number; cache_creation_input_tokens: number } | undefined): ReviewUsage | undefined =>
  u === undefined ? undefined : { input: u.input_tokens, output: u.output_tokens, cacheRead: u.cache_read_input_tokens, cacheWrite: u.cache_creation_input_tokens }

/** Two turns' tokens together; either may be unknown. */
const addUsage = (a: ReviewUsage | undefined, b: ReviewUsage | undefined): ReviewUsage | undefined =>
  a === undefined ? b : b === undefined ? a : { input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite }

/** What each running turn's requests have cost, by loop and turn; null once one of them has no price. */
const requestCosts = atom({ plugin: 'tick-it', key: 'requestCosts' } as const, {} as Record<string, number | null>)
const loopTurn = (e: { turnId: string; agentId?: string }) => `${e.agentId ?? 'main'}:${e.turnId}`

/** Prices one request by its own size, which the turn's summed usage cannot say (TCM-227), and adds it to its turn's cost. */
async function noteRequest($: EngineInterface, key: string, model: string, usage: ReviewUsage): Promise<void> {
  const cost = costOf(model, usage)
  await update($, requestCosts, all => ({ ...all, [key]: all[key] === null || cost === undefined ? null : (all[key] ?? 0) + cost }))
}

/** What an ended turn cost: its requests added up, then forgotten. A turn with no request seen is priced from its summed usage. */
async function takeTurnCost($: EngineInterface, key: string, model: string | undefined, usage: ReviewUsage | undefined): Promise<number | undefined> {
  const kept = (await read($, requestCosts))[key]
  if (kept === undefined) return model === undefined || usage === undefined ? undefined : costOf(model, usage, true)
  await update($, requestCosts, ({ [key]: _taken, ...rest }) => rest)
  return kept ?? undefined
}

/** A run's cost with another turn's added: unknown once a turn of it has no price. */
const addCost = (run: ReviewRun, usage: ReviewUsage | undefined, cost: number | undefined): number | undefined => {
  if (usage === undefined && cost === undefined) return run.costUsd
  if (run.usage === undefined && run.costUsd === undefined) return cost
  return run.costUsd === undefined || cost === undefined ? undefined : run.costUsd + cost
}

/** Set by hooks/session-hooks.ts as a peer message or a task notification is about to start a turn (TCK-168). */
const wakePrompt = atom({ plugin: 'tick-it', key: 'wakePrompt' } as const, false)
/** The main-loop turn such a prompt started, by id. */
const wakeTurn = atom({ plugin: 'tick-it', key: 'wakeTurn' } as const, null as string | null)

/** Plugin-prompt turns in a row that change nothing before the mod stops submitting (TCK-98). */
const LOOP_AT = 3

/** A review report the mod will not record: Claude is told, with what to do, at the turn's end, and a toast and the log say it now. */
async function unrecorded($: EngineInterface, agentId: string, ticket: string | undefined, whose: string, skills: string[]) {
  const which = skills.length === 0 ? '' : ` (${skills.join(', ')})`
  const todo = ticket === undefined ? `no ticket is taken in this session, so take the ticket it reviewed first, then call the ${RERUN_TOOL} tool with its skill${which}` : `call the ${RERUN_TOOL} tool with its skill${which}`
  const text = `tick-it: a review report ${whose} (${agentId}) was not recorded, so it counts for nothing${ticket === undefined ? '' : ` on ${ticket}`}. To have a reviewer's run recorded, ${todo}; do not call record_runs, which tick-it refuses from you.`
  await update($, pendingInstructions, pending => (pending.includes(text) ? pending : [...pending, text]))
  $.ui.toast(`tick-it: a review${ticket === undefined ? '' : ` of ${ticket}`} ${whose} was not recorded.`)
  await log($, 'warn', 'review-not-recorded', { ticket: ticket ?? 'none', agentId })
}

/**
 * The end of a turn that is not a reviewer's report yet: it ran a command in the background and waits to be woken, so its turn holds no verdict and no
 * finding, nothing was handed back and its agent is still working. Read after next(e): only then does the agent list say a finished agent completed.
 * A list that cannot be read, or does not name the agent, leaves the turn's answer as the report.
 */
async function interimTurn($: EngineInterface, agentId: string, answer: string, reason: string): Promise<boolean> {
  if (reason !== 'answer' || readVerdict(answer) !== undefined) return false
  const found = readFindings(answer)
  if (found.blocking.length + found.optional.length > 0) return false
  const listed = await $.agent.list().catch(() => undefined)
  return listed?.some(a => a.id === agentId && stillWorking(a.status)) === true
}

/** gaveVerdict of a run's report, an earlier finding still open counting as a blocking one. */
const reviewed = (reading: Reading, reason: string): boolean => gaveVerdict(reading.verdict, reason, reading.lines.blocking.length + reading.verdicts.filter(v => v.verdict === 'open').length)

/**
 * Whether the VERDICT of a time-boxed run is still recorded (TCK-175): its round is the ticket's current one, Tick-it has no later round and no run of this
 * skill in this round, the skill was not started again after it, no other session is live on the ticket, and the checkout is at the run's head. `under-fix`: a fix for the round may have moved the
 * head since. Undefined for a run that is not recorded.
 */
async function lateReport($: EngineInterface, run: ReviewRun, answer: string, reason: string): Promise<'record' | 'under-fix' | undefined> {
  if (run.status !== 'failed' || run.timeBox !== true) return undefined
  if (!reviewed(readReport(run, answer, (await read($, reviewCalls))[run.agentId]), reason)) return undefined
  const s = await read($, steward)
  if (s === null || s.ticket !== run.ticket || s.round !== run.round) return undefined
  // A reviewer started again after this run (an `incomplete` round) answers for the skill in its place: two runs of one skill would be sent, and the newer one decides the round.
  const all = await read($, reviews)
  if (all.slice(all.findIndex(r => r.agentId === run.agentId) + 1).some(r => r.ticket === run.ticket && r.round === run.round && r.skill === run.skill)) return undefined
  // A time-boxed run is never sent, so a run of this skill in this round on Tick-it is another session's, and Tick-it would refuse this one. Unreadable, Tick-it judges the run itself.
  const recorded = await recordedReviews($, run.ticket)
  if (recorded !== undefined && (lastRecordedRound(recorded) > run.round || recorded.some(r => r.round === run.round && r.agents.some(a => a.skill === run.skill)))) return undefined
  if ((await otherReviewingSession($, run.ticket, true)) !== undefined) return undefined
  if (s.phase === 'fixing' || s.fixing === true) return 'under-fix'
  await refreshPullRequest($, run.ticket).catch(() => update($, pullRequestError, () => 'could not read the pull request'))
  return (await checkoutProblem($, run.headSha)) === undefined ? 'record' : undefined
}

/** A review that could not start stops the session with no steward written, and with no stop code or need. */
async function couldNotStart($: EngineInterface, error: unknown): Promise<void> {
  await stopReview($, null, `Could not start the review: ${error instanceof Error ? error.message : String(error)}`.slice(0, 450), { code: null, need: null })
}

/** The end of a merge-only session's turn: it reports done or stopped, as it has no review of its own. */
async function endMergeOnly($: EngineInterface, ticket: string, answer: string): Promise<void> {
  // A backstop's stop is this session's last word: report() sends nothing after it, which must not read as Tick-it being unreachable.
  if ((await stoppedBy($)) !== null) return
  // Done when Tick-it says the head only merged the base (reviewCarriedOver). Stopped with review-needed and no need when the review does not carry over, as Tick-it then starts the round (tinkerbench-studio/tick-it#TCK-1912); otherwise, as when it cannot say, stopped with a person to decide. Never working.
  const pr = await read($, pullRequest)
  if (pr !== null && (await read($, pullRequestError)) === null && pr.state === 'open' && pr.reviewCarriedOver === true) {
    const sent = await report($, 'done', firstLine(answer), true)
    if (sent?.ok !== true) {
      // Tick-it refused the done (behind, conflicting again) or could not be reached: the session ends stopped with its reason, never left at working. The refusal report() queued for Claude is dropped, as no turn follows.
      await update($, pendingInstructions, pending => pending.filter(i => !i.startsWith('tick-it: Tick-it refused the done report')))
      const reason = sent === undefined || sent.ok ? 'Tick-it could not be reached' : sent.why.replace(/[^\x20-\x7e]+/g, ' ').trim().slice(0, 120)
      const note = `The merge-only session for ${ticket} could not report done: ${reason}.`
      await report($, 'stopped', note, true, { code: STOP_CODES.other, ...(pr.headSha === undefined ? {} : { head: pr.headSha }), need: { kind: 'session-stopped', note } })
    }
  } else {
    // Only an open pull request that was read, now, can say the review does not carry over (reviewCarriedOver is absent when false). One still conflicting was not merged (a conflict that is not trivial): a person decides.
    const openNow = pr !== null && (await read($, pullRequestError)) === null && pr.state === 'open'
    const notCarried = openNow && pr.conflicting !== true
    const why = notCarried ? 'the pushed head is not one whose review carries over (reviewCarriedOver is not true)' : openNow ? 'the pull request still conflicts with its base' : 'Tick-it could not say whether the review carries over'
    const note = `The merge-only session for ${ticket} ended: ${why}.`
    const head = pr?.headSha === undefined ? {} : { head: pr.headSha }
    await report($, 'stopped', note, true, notCarried ? { code: STOP_CODES.reviewNeeded, ...head } : { code: STOP_CODES.other, ...head, need: { kind: 'session-stopped', note } })
  }
}

/** A session that gave its ticket back is reported stopped: it has no review to stop. */
async function reportGivenBack($: EngineInterface, ticket: string, onTickit: string): Promise<void> {
  await report($, 'stopped', `Gave ${ticket} back: Tick-it has it ${onTickit}.`, true)
}

/** A stopped session still polls: Tick-it's answer to a stopped report is how a resume reaches it. */
async function reportStillStopped($: EngineInterface, answer: string): Promise<void> {
  await report($, 'stopped', firstLine(answer), true)
}

/**
 * Before the session goes idle: what the reports brought are handed over last (handOverPending), and first, on a ticket In review, it reports and reads whose
 * move it is, so Tick-it's next step is submitted, or a resume starts the next round. Undefined when a round was started instead.
 */
async function checkBeforeIdle($: EngineInterface): Promise<CheckIn | undefined> {
  const resumeWas = await read($, resumeAsked)
  const checked = await checkIn($).catch(() => ({}) as CheckIn)
  if (resumeWas || checked.resumeAsked === true) await update($, promptLoop, () => ({ count: 0, stopped: false }))
  if (checked.resumed === true) return undefined
  // Tick-it says the head is one no review has seen, on a ticket already In review: the mod starts the round itself (the reviews are the mod's to record), instead of handing the session an instruction it cannot meet.
  if (await takeUnseenHead($)) {
    const mine = await read($, steward)
    const t = mine === null ? undefined : (await read($, tickets)).find(one => one.id === mine.ticket)
    if (t !== undefined && mine?.phase !== 'reviewing') {
      await startRound($, t, 1, undefined, 'head-unseen').catch(error => couldNotStart($, error))
      return undefined
    }
    await log($, 'debug', 'round-not-started', { ticket: mine?.ticket ?? 'none', round: mine?.round ?? 0, why: mine === null ? 'no-steward' : t === undefined ? 'not-on-board' : 'already-reviewing' })
  }
  return checked
}

/** The steward, while its ticket is under review: the board has it In review and its pull request is not known to have merged. */
async function underReview($: EngineInterface, s: Steward | null): Promise<Steward | undefined> {
  if (s === null) return undefined
  const known = await read($, pullRequest)
  if (known?.ticket === s.ticket && known.state === 'merged') return undefined
  return (await read($, tickets)).find(t => t.id === s.ticket)?.status === 'In review' ? s : undefined
}

/** Submits the instructions held for Claude, with Tick-it's next step; while a review round runs they wait for the next turn's end. */
async function handOverPending($: EngineInterface, checked: CheckIn): Promise<void> {
  let pending = (await read($, steward))?.phase === 'reviewing' ? [] : await read($, pendingInstructions)
  // An answer handed over this way ends the waiting: the session is working on it.
  if (pending.some(i => APPROVAL_MESSAGE.test(i))) {
    await update($, approvalsTaken, taken => [...taken, ...answeredIds(pending)])
    await report($, 'working', 'The approval was answered; continuing.', true)
    pending = await read($, pendingInstructions)
  }
  if ((await read($, promptLoop)).stopped) return
  if (pending.length > 0 || checked.next !== undefined) {
    const sent = await submitPrompt($, [...pending, ...(checked.next === undefined ? [] : [checked.next])].join('\n\n'), { kind: 'turn-end' })
    // Held (stopped): the instructions wait. Repeated: they were handed over for this head already.
    if ((sent === 'sent' || sent === 'repeated') && pending.length > 0) await update($, pendingInstructions, () => [])
    // Waiting out the gap: Tick-it's next is kept with the instructions for the next turn end.
    if (sent === 'waits' && checked.next !== undefined) await update($, pendingInstructions, kept => (kept.includes(checked.next ?? '') ? kept : [...kept, checked.next ?? '']))
  }
}

/**
 * A consumed report (steward.quiet) starts no turn, so once its round is over, what that turn's end would have done is done here.
 * While a round runs, a fix is asked for or a turn is running, the end of that turn does it.
 */
async function idleWithoutTurn($: EngineInterface): Promise<void> {
  const s = await read($, steward)
  if ((s?.phase !== 'done' && s?.phase !== 'stopped') || (await read($, turnRunning))) return
  if (await parkOnQuestion($, false)) return void (await handOverQuestionAnswer($))
  const checked = await checkBeforeIdle($)
  if (checked !== undefined) await handOverPending($, checked)
}

export const registerTurn: Register = on => {
  // With steward.quiet, a report of one of the mod's own reviewers is taken: the main session gets no notice and starts no turn, as the mod has the review from
  // the reviewer's turn.complete. One that auto mode did not pass is delivered, so its warning is seen.
  on('agent.report', async ($, e, next) => {
    const delivered = await next(e)
    // Only the main conversation's: one another agent also waits for is left to reach it.
    if (e.parentAgentId !== undefined || e.copiedTo !== undefined) return delivered
    const run = (await read($, reviews)).find(r => r.agentId === e.agentId)
    const note = (await read($, noteDue)).includes(e.agentId)
    if (run?.repository === undefined || (!note && (await read($, reportedRuns)).includes(e.agentId)) || !(await stewardSetting($, run.repository, 'quiet'))) return delivered
    // A waiting note leaves the reviewer's one report still to come.
    if (note) await update($, noteDue, ids => ids.filter(id => id !== e.agentId))
    else await update($, reportedRuns, ids => [...ids, e.agentId].slice(-KEEP_REVIEWS))
    if (delivered.review !== 'cleared' && delivered.review !== 'none' && delivered.review !== 'off') return delivered
    await log($, 'debug', 'report-consumed', { ticket: run.ticket, round: run.round, skill: run.skill, review: delivered.review })
    // After the hook has answered: the engine refuses a prompt submitted from inside it.
    $.clock.after(0, () => idleWithoutTurn($).catch(error => log($, 'warn', 'quiet-hand-over-failed', { ticket: run.ticket }, { quoted: { why: error instanceof Error ? error.message : String(error) } })))
    return { consumed: 'tick-it has this review from the reviewer itself (steward.quiet)' }
  })

  // The main loop's turns by id (TCK-152): a prompt of the steward's submitted during one is queued behind it, and that turn's end starts no round.
  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      await update($, turnRunning, () => true)
      await update($, runningTurn, () => e.turnId)
      // What the last Stop left to wake Claude: a turn that is interrupted or fails runs no Stop to replace it, so each turn starts with none.
      await update($, wakes, () => null)
      const woken = await read($, wakePrompt)
      await update($, wakePrompt, () => false)
      await update($, wakeTurn, () => (woken ? e.turnId : null))
      // A message queued behind another turn: what that turn wrote is not its own (TCK-188).
      if (woken) await update($, wrote, () => false)
      // The queued prompt's own turn is now running; another one that runs first is queued past in its turn.
      if ((await read($, steward))?.queued !== undefined)
        await update($, steward, v => (v?.queued === undefined ? v : { ...v, queued: e.text.includes(v.queued.line) ? undefined : { ...v.queued, behind: e.turnId } }))
    }
    return next(e)
  })

  // With steward.fixHelper, a subagent the main conversation starts during a fix is its helper (TCM-229), and so is one a helper starts: their turns are recorded
  // as the fix's. The helper runs in the foreground, whatever the call says: a background one lets the main turn end early, and the round would start on the unfixed head.
  on('agent.spawn', async ($, e, next) => {
    const s = await read($, steward)
    const parent = e.parentAgentId === undefined ? undefined : (await read($, fixHelpers))[e.parentAgentId]
    const fixing = e.parentAgentId === undefined && s?.phase === 'fixing' && s.helper === true && s.heldAsk === undefined && !e.description.startsWith('tick-it review:')
    const fix = fixing ? { ticket: s.ticket, round: s.round } : parent
    if (fix === undefined) return next(e)
    const started = await next(fixing ? { ...e, background: false } : e)
    const { agentId } = started as { agentId?: string }
    if (agentId !== undefined) await update($, fixHelpers, held => ({ ...held, [agentId]: fix }))
    return started
  }).catch(($, e, next) => next(e))

  // A subagent on a Claude Code that offers it sends its report as this call's message and ends: the message is kept for its turn's end, once the call went through.
  on('tool.call', { tool: 'SubagentHandback' }, async ($, e, next) => {
    const ran = await next(e)
    const { agentId, message } = e as { agentId?: unknown; message?: unknown }
    if (typeof agentId === 'string' && typeof message === 'string' && 'result' in ran && ran.isError !== true) await update($, handedBack, held => ({ ...held, [agentId]: message }))
    return ran
  }).catch(($, e, next) => next(e))

  // Every model request is priced as it ends (TCM-227). The main loop's first one's size is the session's starting context (TCM-199). Keeping them never fails the call.
  on('turn.step', async function* ($, e, next) {
    const result = yield* next(e)
    const spent = usageOf(result.usage ?? undefined)
    if (result.usage !== null && spent !== undefined) await noteRequest($, loopTurn(e), result.usage.model, spent).catch(() => undefined)
    if (e.agentId === undefined && result.usage !== null) await noteStartingContext($, result.usage).catch(() => undefined)
    return result
  })

  // A review agent's run ends here: its time and tokens, its findings, and
  // whether the round is over. The main loop's turn ending while a fix round
  // runs starts the next review round.
  on('turn.complete', async ($, e, next) => {
    let counted = false
    // Set when a message started this turn, not the mod or a person: it leaves the loop count, unless it changed something (TCK-188).
    let heard: { head: string; lines: number } | null = null
    // Read before the turn end submits a prompt of its own, which clears it.
    let turnWrote = false
    try {
    const done = await next(e)
    const turnCost = await takeTurnCost($, loopTurn(e), e.usage?.model, usageOf(e.usage))
    const s = await read($, steward)
    if (e.agentId === undefined) {
      await update($, runningTurn, () => null)
      // The prompt that started this turn, if the mod submitted it: read at every main-loop turn end, so an old one is never counted later (TCK-98).
      const began = await read($, pluginPrompt)
      await update($, pluginPrompt, () => null)
      // A message that arrived during the mod's own turn keeps its mark for the turn of its own.
      heard = began === null ? await read($, messageTurn) : null
      if (heard !== null) await update($, messageTurn, () => null)
      turnWrote = await read($, wrote)
      // The pane's pull request and CI are read again at the end of each turn.
      const taken = await findCurrent($)
      if (taken !== undefined) {
        await refreshPullRequest($, taken.id).catch(error => update($, pullRequestError, () => (error instanceof Error ? error.message : String(error)).slice(0, 200)))
      } else if (s?.phase === 'done') {
        // Reviewed, and its pull request is not known to have merged: read at the turn's end, so the band says when it is queued or merged (TCK-159). Its repository is the one it was taken in, wherever the shell is now.
        const held = await read($, takenIn)
        const known = await read($, pullRequest)
        if (known?.ticket !== s.ticket || known.state !== 'merged') await refreshPullRequest($, s.ticket, held?.ticket === s.ticket ? held.repository : undefined).catch(() => undefined)
      }
      // A main-loop turn spent on a ticket: building it, fixing a review round's findings, or else woken during its review (TCK-168).
      const building = await findCurrent($)
      const finished = await read($, reviewNext)
      const fixing = s?.phase === 'fixing' ? s : null
      const ticket = building?.id ?? finished ?? fixing?.ticket
      // The unattended spend and the time limit are judged at every main-loop turn end (TCK-99).
      await addSpend($, turnCost)
      const woken = ticket === undefined && (await read($, wakeTurn)) === e.turnId ? await underReview($, s) : undefined
      const spentOn = ticket ?? woken?.ticket
      const round = woken?.round ?? (building === undefined && finished === null ? fixing?.round : undefined)
      if (spentOn !== undefined && e.usage !== undefined) {
        const work: WorkRun = {
          agentId: `turn-${e.turnId}`,
          ticket: spentOn,
          kind: woken !== undefined ? 'wake' : building !== undefined || finished !== null ? 'build' : 'fix',
          ...(round === undefined ? {} : { round }),
          model: e.usage.model,
          status: e.reason === 'answer' ? 'done' : 'failed',
          durationMs: e.durationMs,
          startedAt: (await $.clock.now()) - e.durationMs,
          usage: usageOf(e.usage),
          ...(turnCost === undefined ? {} : { costUsd: turnCost }),
        }
        await queue($, [work])
        await flush($).catch(() => undefined)
      }
      // A question is open and this turn left nothing to carry on with: no review round, report or prompt of the mod's own follows,
      // but for its answer, which Claude gets before a fix turn's next round too.
      const parked = await parkOnQuestion($, await read($, wrote))
      if ((parked || (await read($, steward))?.phase === 'fixing') && (await handOverQuestionAnswer($))) return done
      if (parked) return done
      // Claude may have moved the ticket to In review in a way the tool.call
      // hook did not see: Tick-it says, and it is /tick-it done all the same.
      let toReview = finished
      // What Tick-it said the ticket's status is, when it said: a continue session is done only on a status it confirmed.
      let onTickit: Awaited<ReturnType<typeof statusOnTickit>>
      try {
        if (toReview === null && building !== undefined) onTickit = await statusOnTickit($, building.id)
        // A merge-only session starts no review: its ticket was reviewed, and its turn ends with done or stopped below.
        if (toReview === null && building !== undefined && onTickit === 'In review' && (await read($, startedSession))?.mergeOnly !== true) {
          await recordPullRequest($, building.id)
          // A continue session's ticket is already In review: its review starts without an update_ticket, which would overwrite the ticket's changed lines with this session's own.
          const continued = (await read($, startedSession))?.continued === true
          let stillTaken = false
          if (continued) {
            await update($, current, () => null)
            await update($, baseCommit, () => null)
            await saveResume($)
            await showStatus($)
          } else {
            const moved = await finish($, 'In review')
            // Refused (a UI change with no pictures): Claude is told what is missing with its next turn.
            stillTaken = (await read($, current)) !== null
            if (stillTaken && (moved.includes(' changes the UI') || moved.includes(' was not moved to In review:')) && (await read($, lastUiRefusal)) !== moved) {
              await update($, lastUiRefusal, () => moved)
              await update($, pendingInstructions, pending => [...pending, `tick-it: ${moved}`])
            }
          }
          if (!stillTaken) {
            toReview = building.id
            await report($, 'reviewing', `Tick-it has ${building.id} In review; starting its review agents.`, true)
          }
        }
      } catch (error) {
        await couldNotStart($, error)
      }
      const session = await read($, startedSession)
      if (session !== null && toReview === null && building?.id === session.ticket) {
        await refreshDiff($).catch(() => undefined)
        // A continue session's ticket is not moved to review here (it is Ready to merge, say): its turn is the work, so it is done.
        // Only on a status Tick-it confirmed that is not In review: a failed read, or a review that could not start, leaves it working.
        if (session.mergeOnly === true) {
          await endMergeOnly($, session.ticket, e.answer)
          return done
        }
        // The ticket is Done (the preflight's already-done outcome moves it there): the turn ends done, never working, which would make Tick-it's finished session live again. A done that does not get through keeps the ticket, so the next turn's end sends it again. A continued session is reported done below.
        if (session.continued !== true && onTickit === 'Done') {
          const sent = await report($, 'done', firstLine(e.answer), true)
          if (sent?.ok === true) {
            await update($, current, () => null)
            await releaseHold($)
            await update($, baseCommit, () => null)
            await saveResume($)
            await showStatus($)
          }
          return done
        }
        // The session gave its ticket back (the preflight's too-big outcome moves it to Ready for a breakdown, which may have replaced it already): the mod reports it stopped, as the session may not report for itself. A continued session is reported done below.
        if (session.continued !== true && (onTickit === 'Ready' || onTickit === 'Superseded')) {
          await update($, current, () => null)
          await update($, baseCommit, () => null)
          await saveResume($)
          await showStatus($)
          await reportGivenBack($, session.ticket, onTickit)
          // Reported to its own repository first; from here the shell's folder names the repository again.
          await releaseHold($)
          return done
        }
        const ended = session.continued === true && onTickit !== undefined && onTickit !== 'In review'
        // A session waiting on an approval stays waiting through a turn that only read: its changed lines are as they were when it began waiting.
        const onlyRead = session.status === 'waiting' && session.waitingLines === (await read($, diffLines))
        // A working report keeps Tick-it's 2-hour release away, so a turn that wrote nothing, changed no lines and moved no HEAD sends none (a change of status always goes); a stopped session sends none until a person types or Tick-it resumes it (TCK-98).
        const headNow = (await runThere($, ['git', 'rev-parse', 'HEAD']).catch(() => undefined))?.stdout.trim() ?? ''
        const linesNow = await read($, diffLines)
        const mark = await read($, workingMark)
        const progressed = mark === null || (await read($, wrote)) || mark.head !== headNow || mark.lines !== linesNow
        const quiet = !ended && session.status === 'working' && !progressed
        const halted = !ended && (await read($, promptLoop)).stopped
        if (!onlyRead) {
          if (halted) await reportStillStopped($, e.answer)
          else if (quiet) await noteTurn($, { report: 'skipped', reportWhy: 'no-progress' })
          else {
            await report($, ended ? 'done' : 'working', firstLine(e.answer), ended)
            if (!ended) await update($, workingMark, () => ({ head: headNow, lines: linesNow }))
          }
        }
        else {
          // Still waiting, but the turn is over: a throttled report asks Tick-it whether the request has been answered, and an answer that comes back with no turn running is a toast, submitted as a prompt by the approval timer.
          await update($, turnRunning, () => false)
          stopHeartbeat()
          await report($, 'waiting', firstLine(e.answer))
        }
      }
      if (toReview !== null) {
        await update($, reviewNext, () => null)
        await saveResume($)
        const t = (await read($, tickets)).find(one => one.id === toReview)
        try {
          if (t === undefined) throw new Error(`${toReview} is not on the board this session has`)
          await startRound($, t, 1, undefined, 'moved-by-claude')
        } catch (error) {
          await couldNotStart($, error)
        }
        return done
      }
      // Read again: the stop button may have been pressed while this turn's end was handled.
      const fixingNow = await read($, steward)
      if (fixingNow?.fixing === true && fixingNow.phase === 'stopped') {
        await update($, steward, v => (v === null ? v : { ...v, fixing: false }))
        await saveResume($)
      }
      const suggested = fixingNow?.phase === 'fixing' && (await read($, pendingInstructions)).some(i => i.startsWith(BREAKDOWN_SUGGESTION))
      if (fixingNow?.noCheckout === true && (await checkoutDir($)) !== null) {
        // The checkout a round waited for is found: it starts, numbered from the rounds Tick-it has.
        const t = (await read($, tickets)).find(one => one.id === fixingNow.ticket)
        if (t !== undefined && fixingNow.resume === undefined) await startRound($, t, 1, undefined, 'moved-by-claude')
        else if (t !== undefined && fixingNow.resume !== undefined) {
          const { noCheckout: _waited, stoppedBy: _by, resume, ...rest } = fixingNow
          await setSteward($, { ...rest, phase: 'fixing' })
          await startRound($, t, fixingNow.round + 1, fixingNow.ticking, resume)
        }
      } else if (fixingNow?.phase === 'fixing' && fixingNow.queued?.behind === e.turnId) {
        // The steward's prompt is still queued behind the turn that ended: no round starts before its own turn has run (TCK-152).
        await log($, 'debug', 'round-not-started', { ticket: fixingNow.ticket, round: fixingNow.round + 1, why: 'fix-prompt-queued' })
      } else if (fixingNow?.phase === 'fixing' && fixingNow.heldAsk !== undefined) {
        // The question the prompt was held for is no longer waited on (parkOnQuestion returned above while it was): it goes now, and no round starts before its turn (TCK-169).
        const { heldAsk, ...rest } = fixingNow
        await askForTurn($, rest, heldAsk.text, heldAsk.kind)
      } else if (fixingNow?.phase === 'fixing' && suggested && !(await headMovedSinceReview($, fixingNow.ticket))) {
        // Tick-it suggests breaking the ticket down and nothing was committed since the last review: no further round starts. A fix that moved HEAD is reviewed once first, below (TCM-204).
        await offerBreakdown($, fixingNow)
      } else if (fixingNow?.phase === 'fixing') {
        const t = (await read($, tickets)).find(one => one.id === fixingNow.ticket)
        if (t !== undefined) await startRound($, t, fixingNow.round + 1, fixingNow.ticking, fixingNow.afterStop === true ? 'after-stop' : 'after-fix')
      } else {
        const checked = await checkBeforeIdle($)
        if (checked === undefined) return done
        // The plugin-prompt loop breaker (TCK-98): a plugin prompt's turn that changed nothing counts; three in a row stop the prompts.
        const from = began ?? heard
        if (from !== null) await refreshDiff($).catch(() => undefined)
        const headNow = (await runThere($, ['git', 'rev-parse', 'HEAD']).catch(() => undefined))?.stdout.trim() ?? ''
        const unchanged = from !== null && !(await read($, wrote)) && from.head === headNow && from.lines === (await read($, diffLines))
        counted = true
        // A message's turn that changed nothing neither adds to the count nor resets it.
        await update($, promptLoop, v => ({ ...v, count: !unchanged ? 0 : heard !== null ? v.count : v.count + 1 }))
        const loop = await read($, promptLoop)
        if (loop.count >= LOOP_AT && !loop.stopped) {
          await update($, promptLoop, v => ({ ...v, stopped: true }))
          const note = `The mod submitted the same kind of prompt ${loop.count} turns in a row and nothing changed (${(began?.text ?? '').split('\n')[0]?.slice(0, 100)}), so it submits no more until a person types a prompt or Tick-it asks to resume.`
          await stopReview($, null, note, { code: STOP_CODES.promptLoop, ...(headNow === '' ? {} : { head: headNow }), need: { kind: 'session-stopped', note } })
        }
        await handOverPending($, checked)
      }
      return done
    }
    const handed = (await read($, handedBack))[e.agentId]
    if (handed !== undefined) {
      const id = e.agentId
      await update($, handedBack, ({ [id]: _read, ...rest }) => rest)
    }
    // The report: the turn's answer, and what was handed back when that is empty.
    const answer = e.answer.trim() === '' ? (handed ?? '') : e.answer
    const run = (await read($, reviews)).find(r => r.agentId === e.agentId)
    if (run === undefined) {
      // A fix helper's turn (TCM-229) is spend of the fix, which only main-loop turns would otherwise record.
      const helped = (await read($, fixHelpers))[e.agentId]
      if (helped !== undefined) {
        await addSpend($, turnCost)
        if (e.usage === undefined) return done
        await queue($, [
          {
            agentId: `turn-${e.agentId}-${e.turnId}`,
            ticket: helped.ticket,
            kind: 'fix',
            round: helped.round,
            model: e.usage.model,
            status: e.reason === 'answer' ? 'done' : 'failed',
            durationMs: e.durationMs,
            startedAt: (await $.clock.now()) - e.durationMs,
            usage: usageOf(e.usage),
            ...(turnCost === undefined ? {} : { costUsd: turnCost }),
          },
        ])
        await flush($).catch(() => undefined)
        return done
      }
      // A review report from an agent the mod did not start (Claude's own Agent call) is not recorded: Claude is told so, with what to do.
      if (e.reason !== 'answer' || readVerdict(answer) === undefined) return done
      const ticket = await ticketHere($)
      // One of the mod's own reviewers that ended before it was saved is not Claude's.
      if ((await $.agent.list()).find(a => a.id === e.agentId)?.description?.startsWith('tick-it review:') === true) return done
      const found = (await findSkills($)).map(f => f.folder)
      // With no ticket and no review skill, there is no review here to record.
      if (ticket === undefined && found.length === 0) return done
      await unrecorded($, e.agentId, ticket, 'by an agent tick-it did not start', found)
      return done
    }
    // Read after next(e), as interimTurn does. A reviewer resumed after its run ended and its report was taken is not tracked: whatever it sends is delivered.
    if (run.status === 'running' || !(await read($, reportedRuns)).includes(e.agentId)) {
      const listed = await $.agent.list().catch(() => undefined)
      const working = listed?.some(a => a.id === e.agentId && stillWorking(a.status)) === true
      await update($, noteDue, ids => [...ids.filter(id => id !== e.agentId), ...(working ? [e.agentId] : [])].slice(-KEEP_REVIEWS))
    }
    // A turn that only waits (on a background command, say) is not the run's end: the report comes in a later turn. Its time and tokens are kept for that one.
    if (run.status === 'running' && handed === undefined && (await interimTurn($, e.agentId, answer, e.reason))) {
      const spent = usageOf(e.usage)
      if (spent !== undefined || turnCost !== undefined) await addSpend($, turnCost)
      await saveReviews($, list => list.map(r => (r.agentId === e.agentId ? { ...r, durationMs: (r.durationMs ?? 0) + e.durationMs, usage: addUsage(r.usage, spent), costUsd: addCost(r, spent, turnCost) } : r)))
      await log($, 'debug', 'run-waiting', { ticket: run.ticket, round: run.round, skill: run.skill })
      return done
    }
    // A run already ended (a lost agent, or an answer taken before) takes no other answer; a time-boxed one's verdict is taken while its round and head still stand (TCK-175).
    const late = run.status === 'running' ? undefined : await lateReport($, run, answer, e.reason)
    // Its report_review call, when it made one, else the text of its answer (TCM-241).
    const reading = readReport(run, answer, (await read($, reviewCalls))[run.agentId])
    await update($, reviewCalls, ({ [run.agentId]: _taken, ...rest }) => rest)
    const whole = reading.called ? `${answer}\n\n${callLines(reading)}`.trim() : answer
    if (run.status !== 'running' && late === undefined) {
      if (whole.trim() !== '') await saveReport($, run, whole)
      if (e.reason === 'answer' && reading.verdict !== undefined) await unrecorded($, e.agentId, run.ticket, `by a ${run.skill} run that had already ended`, [run.skill])
      return done
    }
    // The whole answer is kept in a file, whatever it says (TCK-163): the findings below are only part of it.
    const reportFile = whole.trim() === '' ? undefined : await saveReport($, run, whole)
    const usage = usageOf(e.usage)
    const model = e.usage?.model ?? run.model
    // A review run counts toward the unattended spend (TCK-99). The turns it waited in were counted as they ended.
    if (usage !== undefined || turnCost !== undefined) await addSpend($, turnCost)
    const total = addUsage(run.usage, usage)
    const durationMs = (run.durationMs ?? 0) + e.durationMs
    // From round 2 the prompt asks for blocking findings only: an optional one reported anyway is neither stored nor shown (optionalOnly still reads the whole answer).
    const found = { blocking: reading.lines.blocking, optional: run.round >= 2 ? [] : reading.lines.optional }
    let verdicts = reading.verdicts
    // A run that would record a clean, fixed or gone verdict over uncommitted changes or off the pull request's head records none (TCK-152), whether or not its answer counts as a review.
    // With nothing else blocking it is failed and records no verdict, so the round waits for the commit; with blocking findings of its own, a closed finding stays open.
    let voided: string | undefined
    const closes = verdicts.some(v => v.verdict !== 'open')
    // A late answer during a fix is judged on the round's head, which the fix may have moved the checkout from: it is never failed for that, but closes no earlier blocker from a changed checkout.
    if (closes || (found.blocking.length === 0 && verdicts.length === 0 && reviewed(reading, e.reason))) {
      await refreshPullRequest($, run.ticket).catch(() => update($, pullRequestError, () => 'could not read the pull request'))
      const problem = await checkoutProblem($, run.headSha)
      if (problem !== undefined) {
        if (late !== 'under-fix' && found.blocking.length === 0 && !verdicts.some(v => v.verdict === 'open')) {
          voided = problem
          verdicts = []
        } else verdicts = verdicts.map(v => (v.verdict === 'open' ? v : { ...v, verdict: 'open' as const, reason: `Not confirmed: ${problem}.`.slice(0, 500) }))
      }
    }
    const held = verdicts.filter(v => v.verdict === 'open')
    // A run is a review only when its turn ended with an answer that gave a verdict; otherwise it reviewed nothing and is failed (it is run again once, see below).
    const blockingCount = found.blocking.length + held.length
    const status = voided === undefined && reviewed(reading, e.reason) ? 'done' : 'failed'
    // A failed run is started again once in the same round. The retry is started before the failed run is saved, and both are saved together, so no moment shows the round without a running reviewer for another reviewer's end to settle on.
    let retry: ReviewRun | undefined
    // Why a run with no verdict was not run again: the log names it, as the run's end otherwise leaves no trace of the skipped retry.
    let notRetried: Record<string, unknown> | undefined
    if (status === 'failed') {
      const why = failure(answer, e.reason)
      await log($, 'info', 'run-failed', { ticket: run.ticket, round: run.round, skill: run.skill, ...why.fields, retry: run.retry === true }, { quoted: { answerEnd: why.tail } })
      const before = await read($, steward)
      // Another reviewer would read the same checkout.
      if (voided !== undefined) notRetried = { why: 'checkout-not-the-head' }
      else if (run.retry === true) notRetried = { why: 'already-run-again' }
      else if (run.prompt === undefined) notRetried = { why: 'no-saved-prompt' }
      else if (before === null || before.ticket !== run.ticket || before.round !== run.round || before.phase !== 'reviewing') notRetried = { why: 'steward-not-reviewing', steward: before === null ? 'none' : `${before.ticket}:round-${before.round}:${before.phase}` }
      // With no checkout to run it in, a second reviewer would read whatever folder the shell is in.
      else if ((await checkoutDir($)) === null) notRetried = { why: 'no-checkout' }
      else {
        const started = await $.clock.now()
        const description = run.description ?? `tick-it review: ${run.skill} on ${run.ticket}, round ${run.round}`
        // An answer with no VERDICT line, or with VERDICT: changes over OPTIONAL lines alone, is first asked once in a short turn; a run that was itself that ask, or gives no verdict after it, is run again in full.
        const correct = run.asked !== true && optionalOnly(answer, e.reason, blockingCount)
        const ask = correct ? correction(answer) : run.asked !== true && missingVerdict(answer, e.reason) ? askVerdict(answer) : undefined
        const checkout = await checkoutDir($)
        const spawned = await spawnOnModel($, { ...(typeof checkout === 'string' ? { cwd: checkout } : {}), prompt: ask ?? run.prompt, description, subagentType: 'general-purpose', model: run.model })
        // Every run of this ticket has the same description, so the agent found by it is one no saved run has.
        const known = new Set((await read($, reviews)).map(r => r.agentId))
        const agentId = spawned.deny === undefined ? (spawned.agentId ?? (await $.agent.list()).find(a => a.description === description && !known.has(a.id))?.id) : undefined
        if (agentId !== undefined) {
          retry = { ...run, description, agentId, model: spawned.model ?? run.model, startedAt: started, status: 'running', ...(ask === undefined ? { retry: true as const, asked: undefined } : { asked: true as const, retry: undefined }), kept: correct ? keptLines(answer) : undefined, failure: undefined, tail: undefined, blocking: undefined, optional: undefined, findings: undefined, items: undefined, verdicts: undefined, report: ask === undefined ? undefined : reportFile, usage: undefined, costUsd: undefined, durationMs: undefined }
        } else notRetried = { why: 'spawn-refused', error: (spawned.deny ?? 'no agent id').replace(/[^A-Za-z0-9_.:#/,-]+/g, '_').slice(0, 100) }
      }
      if (notRetried !== undefined) await log($, 'debug', 'run-not-run-again', { ticket: run.ticket, round: run.round, skill: run.skill, ...notRetried })
    }
    await saveReviews($, list => [
      ...list.map(r =>
        r.agentId === e.agentId
          ? {
              ...r,
              model,
              status,
              ...(late === undefined ? {} : { failure: undefined, tail: undefined, timeBox: undefined }),
              ...(voided === undefined ? {} : { voided }),
              // A run asked only to answer again keeps the first answer's file, the full report; its own answer is saved beside it.
              ...(reportFile === undefined || r.report !== undefined ? {} : { report: reportFile }),
              // A voided call gave its verdict, though its answer has no VERDICT line.
              ...(status === 'failed' ? { failure: reading.called ? ('run-failed' as const) : failureOf(answer, e.reason), tail: tailOf(answer) } : {}),
              durationMs,
              usage: total,
              costUsd: addCost(r, usage, turnCost),
              // An earlier blocker the reviewer verified still open is blocking in this round too: the pane counts and lists it, it goes to the fix, and it keeps the round from reading clean. Tick-it adds it to the count itself, so the outbox leaves it out of what it sends.
              blocking: found.blocking.length + held.length,
              optional: found.optional.length,
              findings: [...found.blocking.map(l => readImpact(l).text), ...openVerdictLines(held)],
              items: [
                ...[...reading.items.blocking, ...(run.round >= 2 ? [] : reading.items.optional)]
                  .filter(f => f.text !== '')
                  .slice(0, MAX_FINDINGS),
                ...held.map(v => ({ severity: 'blocking' as const, ...(v.file === undefined ? {} : { file: v.file }), text: v.text, open: true as const })),
              ],
              ...(r.earlier === undefined ? {} : { verdicts }),
            }
          : r,
      ),
      ...(retry === undefined ? [] : [retry]),
    ])
    const finished = (await read($, reviews)).find(r => r.agentId === e.agentId)
    if (finished !== undefined) await queue($, [finished])
    // Reporting never holds up stewarding: a run that cannot be sent waits in the outbox.
    await flush($).catch(() => undefined)
    // Read again: the stop button may have been pressed while the run was sent.
    const reviewing = await read($, steward)
    if (retry !== undefined) return done
    if (reviewing !== null && reviewing.ticket === run.ticket && reviewing.round === run.round && reviewing.phase === 'reviewing') await settleRound($, reviewing)
    // The round stopped for want of this verdict (TCK-175): it is settled again. A person's stop, a fix under way and a backstop's stop stay as they are.
    else if (late === 'record' && reviewing?.stoppedBy === 'mod' && reviewing.noVerdict?.includes(run.skill) === true && reviewing.ticket === run.ticket && reviewing.round === run.round && (await stoppedBy($)) === null) {
      // The stop's report held the mod's own prompts back.
      await update($, promptLoop, () => ({ count: 0, stopped: false }))
      const reopened = { ...reviewing, phase: 'reviewing' as const, stoppedBy: undefined, noVerdict: undefined, note: undefined }
      await setSteward($, reopened)
      await settleRound($, reopened)
    }
    // A report can come before this turn.complete (a hand-back): the round it settles here then has no turn's end to hand things over at.
    if ((await read($, reportedRuns)).includes(run.agentId)) await idleWithoutTurn($)

    return done
    } finally {
      // The turn is over only once its end has been handled, so a report made there still counts as inside it.
      if (e.agentId === undefined) {
        // What this turn end decided, caused by the Tick-it answer it last acted on (TCK-112).
        const facts = await takeTurn($)
        const session = await read($, startedSession)
        await log($, 'info', 'turn-ended', { ticket: session?.ticket, report: facts.report ?? 'none', reportWhy: facts.reportWhy ?? (facts.report === undefined ? (session === null ? 'no-session' : 'not-reported') : 'none'), status: facts.status ?? 'none', prompt: facts.prompt ?? 'none', promptResult: facts.promptResult ?? 'none' }, { auditOnly: true, ...(facts.answer === undefined ? {} : { cause: facts.answer }) })
        await update($, turnRunning, () => false)
        stopHeartbeat()
        // A turn end that ended in another branch (a review round, a fix, a merge-only end) is not a plugin prompt's idle turn: the count starts again.
        // A message's turn that ended there resets it only when it wrote, changed the changed lines or moved HEAD (TCK-188).
        let reset = !counted && heard === null
        if (!counted && heard !== null) {
          await refreshDiff($).catch(() => undefined)
          const head = (await runThere($, ['git', 'rev-parse', 'HEAD']).catch(() => undefined))?.stdout.trim() ?? ''
          reset = turnWrote || heard.head !== head || heard.lines !== (await read($, diffLines))
        }
        if (reset) await update($, promptLoop, v => ({ ...v, count: 0 }))
      }
    }
  })
}
