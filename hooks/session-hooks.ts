import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'
import type { DroppedRun, OutboxRun, PendingLink, PendingStop, ReviewRun, StartedSession, Ticket } from '../types'
import { APPROVAL_MESSAGE, answeredIds, STORE_KEY, STORE_REPOSITORY_KEY, STARTED_KEY, START_LINE, CONTINUE_LINE, MERGE_ONLY_MARKER, BREAKDOWN_LINE, BREAKDOWN_KEY, PANE, REPORT_TOOL, REVIEWS_KEY, OUTBOX_KEY, DROPPED_KEY, UNLINKED_KEY, STOPS_KEY, RECORD_TOOL, AGENTS_TOOL, RERUN_TOOL, NAME_MEMORIES_TOOL, UPLOAD_TOOL, QUESTION_ANSWER, UNRECORDED_REPORT } from './state'
import { callTickit, originHere, checkoutBeside, freshBriefOf, repositoryHere, sameRepository, runThere } from './tickit'
import { isTickitTool } from './tickit-tools'
import { refreshBoard, showStatus } from './board'
import { reportsForItself, instructionsOf, take, resume, noteTakeSession, report, stopWatching, watchApproval, startHeartbeat, nameMemories, uploadPicturesTool } from './work'
import { reportAgents, flush } from './outbox'
import { failRuns, rerunReviewer } from './reviews'
import { checkCall, REPORT_REVIEW_SPEC } from './report-review'
import { log, takeTurn } from './log'
import { uploadAtEnd } from './upload-reports'
import { startClock, typedPrompt } from './backstops'
import { restoreResume, resumedUntaken } from './resume'

// Declared in this file: the engine reads an atom only where it is written (a module cannot use one imported from state.ts).
const tickets = atom({ plugin: 'tick-it', key: 'tickets' } as const, [])
const boardError = atom({ plugin: 'tick-it', key: 'boardError' } as const, null)
/** The session Tick-it started this one as: set by its first message, reported to as the work goes on. */
const startedSession = atom({ plugin: 'tick-it', key: 'started' } as const, null)
const breakdownSession = atom({ plugin: 'tick-it', key: 'breakdown' } as const, null)
const current = atom({ plugin: 'tick-it', key: 'current' } as const, null)
const reviews = atom({ plugin: 'tick-it', key: 'reviews' } as const, [])
/** Each reviewer's accepted report_review call, by agent id, which hooks/turn.ts reads at the run's end. */
const reviewCalls = atom({ plugin: 'tick-it', key: 'reviewCalls' } as const, {})
/** Whether report_review was registered, so hooks/reviews.ts names it in the review prompt. */
const reportTool = atom({ plugin: 'tick-it', key: 'reportTool' } as const, false)
const pendingInstructions = atom({ plugin: 'tick-it', key: 'pendingInstructions' } as const, [] as string[])
const outbox = atom({ plugin: 'tick-it', key: 'outbox' } as const, [])
const dropped = atom({ plugin: 'tick-it', key: 'dropped' } as const, [])
/** link_pull_request calls Tick-it has not taken yet: sent again with the outbox. */
const unlinked = atom({ plugin: 'tick-it', key: 'unlinked' } as const, [])
/** Whether a turn is running: set when a prompt is submitted, cleared when the main loop's turn ends. */
const turnRunning = atom({ plugin: 'tick-it', key: 'turnRunning' } as const, false)
/** The prompt about to start a turn came from a peer message or a task notification (TCK-168): read at that turn's start. */
const wakePrompt = atom({ plugin: 'tick-it', key: 'wakePrompt' } as const, false)
/** The prompt the mod submitted to start the turn now running (with the head and changed lines it began at), so the turn's end can tell a plugin prompt from one a person typed (TCK-98). */
const pluginPrompt = atom({ plugin: 'tick-it', key: 'pluginPrompt' } as const, null as { text: string; head: string; lines: number } | null)
/** The head and changed lines when a peer's message or a task notification started a turn: that turn's end leaves the loop count unless it changed them or wrote (TCK-188). */
const messageTurn = atom({ plugin: 'tick-it', key: 'messageTurn' } as const, null as { head: string; lines: number } | null)
const diffLines = atom({ plugin: 'tick-it', key: 'diffLines' } as const, null)
/** Consecutive plugin-prompt turns that changed nothing, and whether the loop breaker has stopped the prompts until a person types or Tick-it asks to resume. */
const promptLoop = atom({ plugin: 'tick-it', key: 'promptLoop' } as const, { count: 0, stopped: false })
/** The last prompt the mod submitted (hooks/work.ts): a person's prompt clears it. */
const lastPrompt = atom({ plugin: 'tick-it', key: 'lastPrompt' } as const, null as { text: string; head: string; lines: number } | null)
/** A tool that writes ran in the turn now running. */
const wrote = atom({ plugin: 'tick-it', key: 'wrote' } as const, false)
/** Approval answers that reached the session while no turn was running: submitted as a prompt by the approval timer, or handed to Claude with a prompt typed first, once. */
const approvalAnswers = atom({ plugin: 'tick-it', key: 'approvalAnswers' } as const, [] as string[])
const approvalsTaken = atom({ plugin: 'tick-it', key: 'approvalsTaken' } as const, [] as string[])
const unsentStops = atom({ plugin: 'tick-it', key: 'unsentStops' } as const, [] as PendingStop[])
const listedIn = atom({ plugin: 'tick-it', key: 'listedIn' } as const, null as string | null)
/** The Tick-it session id of a start line whose ticket the mod could not take: that session reports for itself. */
const takeFailed = atom({ plugin: 'tick-it', key: 'takeFailed' } as const, null)

/** The running reviewer run an agent is, or why report_review is refused to the caller. */
async function reviewerRun($: EngineInterface, agentId: string | undefined): Promise<{ run: ReviewRun } | { why: string; refused: string }> {
  if (agentId === undefined) return { why: 'main-session', refused: 'tick-it recorded nothing: report_review is for its review agents, not the main session.' }
  const run = (await read($, reviews)).find(r => r.agentId === agentId && r.status === 'running')
  return run === undefined
    ? { why: 'not-a-running-reviewer', refused: 'tick-it recorded nothing: report_review is only for a running tick-it reviewer run, and this agent is not one (its run has ended, or tick-it did not start it). Write your report as "BLOCKING:", "OPTIONAL:", "FINDING:" and "VERDICT:" lines instead.' }
    : { run }
}

export const registerSession: Register = on => {
  on('session.start', async ($, e, next) => {
    if ((await read($, tickets)).length === 0) {
      const cached = await $.store.get(STORE_KEY)
      const cachedFor = await $.store.get(STORE_REPOSITORY_KEY)
      // A board cached for another repository is not shown (its tickets would carry this one's keys); one an older mod cached with none is.
      if (Array.isArray(cached) && (typeof cachedFor !== 'string' || sameRepository(cachedFor, await repositoryHere($)))) {
        await update($, tickets, () => cached as Ticket[])
        await update($, listedIn, () => (typeof cachedFor === 'string' ? cachedFor : null))
      }
    }
    if ((await read($, reviews)).length === 0) {
      const saved = await $.store.get(REVIEWS_KEY)
      if (Array.isArray(saved)) await update($, reviews, () => saved as ReviewRun[])
    }
    // A run still running from another session lost its agent with that session.
    const here = await $.session.id()
    await failRuns($, r => r.claudeSession !== here)
    if ((await read($, outbox)).length === 0) {
      const waiting = await $.store.get(OUTBOX_KEY)
      if (Array.isArray(waiting)) await update($, outbox, () => waiting as OutboxRun[])
    }
    if ((await read($, unlinked)).length === 0) {
      const waiting = await $.store.get(UNLINKED_KEY)
      if (Array.isArray(waiting)) await update($, unlinked, () => waiting as PendingLink[])
    }
    if ((await read($, unsentStops)).length === 0) {
      const waiting = await $.store.get(STOPS_KEY)
      if (Array.isArray(waiting)) await update($, unsentStops, () => waiting as PendingStop[])
    }
    if ((await read($, dropped)).length === 0) {
      const gone = await $.store.get(DROPPED_KEY)
      if (Array.isArray(gone)) await update($, dropped, () => gone as DroppedRun[])
    }
    if ((await read($, startedSession)) === null) {
      const saved = (await $.store.get(STARTED_KEY)) as StartedSession | null | undefined
      // Only into the Claude Code session it belongs to (a resume), never a new one.
      if (typeof saved === 'object' && saved !== null && saved.claudeSession === (await $.session.id())) await update($, startedSession, () => saved)
    }
    // A restart or reload drops the module's approval timer: a session restored while waiting asks for its answer again (TCK-95's timer is armed otherwise only by a waiting report, which an idle session never sends).
    if ((await read($, startedSession))?.status === 'waiting') watchApproval($)
    await restoreResume($)
    if ((await read($, breakdownSession)) === null) {
      const saved = (await $.store.get(BREAKDOWN_KEY)) as { id: string; claudeSession: string } | null | undefined
      // Only into the Claude Code session it belongs to (a resume), never a new one.
      if (typeof saved === 'object' && saved !== null && saved.claudeSession === (await $.session.id())) await update($, breakdownSession, () => saved)
    }
    await $.command.register({
      name: 'tick-it',
      description: 'Tick-it: board, take a ticket, finish it',
      argumentHint: 'board | take <id> | done | drop | budget [<dollars> <reason>] | add <size> <title> | attach <id> <note> <file> | log [n] | log why | log sessions | log attach <id> <note> | upload <id> <folder>',
    })
    // How Claude runs one reviewer again and has it recorded: a reviewer it starts itself is not. A session that cannot register it still starts.
    await $.tool
      .register({
        name: 'rerun_reviewer',
        description: 'Runs one of the repository’s review skills again on the pull request head of the ticket being worked on, as a new review round that tick-it records. Use it when asked to run a reviewer again, or when a reviewer’s run failed and holds the ticket back. A reviewer you start yourself with the Agent tool is not recorded.',
        inputSchema: { type: 'object', properties: { skill: { type: 'string', description: 'The review skill’s folder name in .tick-it/skills, such as tests.' } }, required: ['skill'] },
        isDeferred: false,
      })
      .catch(error => log($, 'warn', 'tool-not-registered', { tool: RERUN_TOOL, why: (error instanceof Error ? error.message : String(error)).replace(/[^A-Za-z0-9_.:#/,-]+/g, '-').slice(0, 100) }))
    // How Claude names the memories it relied on: it may not call report_session itself, so the mod carries them on its reports.
    await $.tool
      .register({
        name: 'name_memories',
        description: 'Names the recalled memories your plan or change relied on, by their M-ids. tick-it sends them to Tick-it as memoriesUsed with its own reports of this session. Call it before you move the ticket to In review; leave it uncalled if no memory was relied on.',
        inputSchema: { type: 'object', properties: { memories: { type: 'array', items: { type: 'string' }, description: 'The M-ids, such as ["M-3", "M-12"].' } }, required: ['memories'] },
        isDeferred: false,
      })
      .catch(error => log($, 'warn', 'tool-not-registered', { tool: NAME_MEMORIES_TOOL, why: (error instanceof Error ? error.message : String(error)).replace(/[^A-Za-z0-9_.:#/,-]+/g, '-').slice(0, 100) }))
    // How Claude uploads pictures without their presigned URLs passing through its context.
    await $.tool
      .register({
        name: 'upload_pictures',
        description: 'Uploads the picture files (PNG, JPEG, GIF, WebP, up to 4 MB each) directly in a folder to a Tick-it ticket and confirms them, without their URLs passing through you. Answers with how many were uploaded and why each failed one failed. Use it instead of calling presign_screenshot_upload and confirm_screenshot yourself.',
        inputSchema: { type: 'object', properties: { ticket: { type: 'string', description: 'The ticket key, such as ABC-12.' }, folder: { type: 'string', description: 'The folder the pictures are in: an absolute path, or one relative to the session’s current working directory.' } }, required: ['ticket', 'folder'] },
        isDeferred: false,
      })
      .catch(error => log($, 'warn', 'tool-not-registered', { tool: UPLOAD_TOOL, why: (error instanceof Error ? error.message : String(error)).replace(/[^A-Za-z0-9_.:#/,-]+/g, '-').slice(0, 100) }))
    // How a reviewer the mod started reports its findings (TCM-241). Without it, reviewers report in lines of their answer.
    const registered = await $.tool
      .register({ ...REPORT_REVIEW_SPEC, isDeferred: false })
      .then(() => true)
      .catch(error => log($, 'warn', 'tool-not-registered', { tool: REPORT_REVIEW_SPEC.name, why: (error instanceof Error ? error.message : String(error)).replace(/[^A-Za-z0-9_.:#/,-]+/g, '-').slice(0, 100) }).then(() => false))
    await update($, reportTool, () => registered)
    await showStatus($)
    const started = await next(e)
    await refreshBoard($).catch(() => undefined)
    // A repository with tickets on Tick-it gets the board pane unasked; one whose board could not be read, or is empty, does not.
    // Nor does a folder with no GitHub origin, where repositoryHere may still find a repository (a resumed session Tick-it started).
    if ((await read($, boardError)) === null && (await read($, tickets)).length > 0 && (await originHere($).catch(() => null))) await $.ui.open({ id: PANE, title: 'Tick-it' }).catch(() => undefined)
    await flush($).catch(() => undefined)
    await reportAgents($).catch(() => undefined)

    return started
  })

  // report_review is for a running reviewer run only. It is allowed there without asking: in default mode a subagent's
  // call would otherwise be refused, with nobody to ask (docs/report-review-tool.md). A deny is never overridden.
  on('tool.check', { tool: 'mcp__tick-it__report_review' }, async ($, e, next) => {
    const verdict = await next(e)
    if (verdict.decision === 'deny') return verdict
    const who = await reviewerRun($, e.agentId)
    if ('refused' in who) {
      await log($, 'debug', 'tool-denied', { tool: e.tool, why: who.why })
      return { decision: 'deny' as const, reason: who.refused }
    }
    return { decision: 'allow' as const }
  })

  on('tool.run', { tool: 'mcp__tick-it__report_review' }, async ($, e) => {
    const who = await reviewerRun($, e.agentId)
    if ('refused' in who) return { deny: who.refused }
    const checked = checkCall(e as unknown as { findings?: unknown; earlier?: unknown }, who.run.earlier?.length ?? 0)
    if ('refused' in checked) return { deny: `tick-it recorded nothing: ${checked.refused}. Correct it and call report_review again.` }
    await update($, reviewCalls, calls => ({ ...calls, [who.run.agentId]: checked.call }))
    return { result: 'Kept for this run, in place of any earlier call. Now answer with what you checked and how.' }
  })

  // Review runs are facts the mod measured; the model may not write them. The
  // rest of Tick-it's tools (tickets, epics, costs) stay the model's to use.
  on('tool.check', async ($, e, next) => {
    // Only the mod's own tools are guarded, so no other call asks whose server it is on.
    const own = [RECORD_TOOL, REPORT_TOOL, AGENTS_TOOL].find(t => e.tool.endsWith(`__${t}`))
    if (own === undefined) return next(e)
    const isTickit = await isTickitTool($, e.tool)
    // A resumed session whose started session came back with no taken ticket or stewarding: as for a start line the mod could not take, its own calls are let through.
    if (isTickit && next.origin.plugin === 'engine' && (await resumedUntaken($))) {
      await log($, 'warn', 'tool-allowed-untaken', { tool: e.tool, rule: 'resumed-untaken', why: 'resumed' })
      return next(e)
    }
    // A session Tick-it started whose ticket the mod could not take (the take was refused, or the start line named another repository): nothing is recorded or reported for it, so it reports for itself and these calls are its own.
    if (isTickit && next.origin.plugin === 'engine' && (await read($, takeFailed)) !== null && (await read($, current)) === null && (await read($, startedSession)) === null) {
      await log($, 'warn', 'tool-allowed-untaken', { tool: e.tool, rule: 'take-failed-untaken' })
      return next(e)
    }
    // With no ticket taken the mod records and reports nothing, so say that: the model must not assume reviews are being recorded.
    const untaken = async () => ((await read($, current)) === null && (await read($, startedSession)) === null ? ' The mod did not take a ticket in this session, so nothing is being recorded or reported for it: take the ticket with /tick-it take, or follow the brief without the mod.' : '')
    const denied = async (why: string, reason: string) => {
      const none = await untaken()
      await log($, 'debug', 'tool-denied', { tool: e.tool, why, ...(none === '' ? {} : { ticket: 'none' }) })
      return { decision: 'deny' as const, reason: reason + none }
    }
    if (isTickit && e.tool.endsWith(`__${RECORD_TOOL}`) && next.origin.plugin === 'engine') {
      return denied('runs-are-the-mods', 'tick-it records review runs itself, from what each review agent spent.')
    }
    if (isTickit && e.tool.endsWith(`__${AGENTS_TOOL}`) && next.origin.plugin === 'engine') {
      return denied('agents-are-the-mods', 'tick-it reports the repository’s review agents itself, from its .tick-it/skills.')
    }
    if (isTickit && e.tool.endsWith(`__${REPORT_TOOL}`) && next.origin.plugin === 'engine' && !(await reportsForItself($, e.input))) {
      return denied('reports-are-the-mods', 'tick-it reports the session’s progress itself.')
    }
    // TCK-111: a call to one of the mod's own tools that the guard let through, with the rule that let it.
    if (isTickit) await log($, 'debug', 'tool-allowed', { tool: e.tool, rule: next.origin.plugin === 'engine' ? 'reports-for-itself' : 'not-from-the-model' })
    return next(e)
  })

  // A session Tick-it started: its first message names the session and the
  // ticket. Take the ticket, hand Claude its brief with the message, and tell
  // Tick-it the session is working.
  on('prompt.submit', async ($, e, next) => {
    // A prompt starts a turn; an approval answer kept while none was running goes with it, once, and the session is working again.
    if (e.command === undefined) {
      // What a command, the pane or a poll noted since the last turn end belongs to no turn: this turn's end starts from nothing (TCK-112).
      await takeTurn($)
      const message = e.origin?.kind === 'peer' || e.origin?.kind === 'task-notification'
      // A message that arrives while a turn runs leaves what that turn wrote; one queued for a turn of its own starts from nothing at turn.start (TCK-188).
      const midTurn = message && (await read($, turnRunning))
      await update($, turnRunning, () => true)
      await startHeartbeat($).catch(() => undefined)
      if (!midTurn) await update($, wrote, () => false)
      // One delivered into a running turn (turnId) starts no turn of its own.
      if (e.turnId === undefined) await update($, wakePrompt, () => e.origin.kind === 'peer' || e.origin.kind === 'task-notification')
      // A prompt the mod did not submit is a person's: the plugin-prompt loop count starts again, and prompts may follow (TCK-98). A peer's message and a task notification are not a person's (TCK-188).
      // The mod's own prompt matches once: the same text typed again in that turn is a person's.
      const mine = await read($, pluginPrompt)
      if (mine !== null && mine.text === e.text && mine.started !== true) await update($, pluginPrompt, () => ({ ...mine, started: true }))
      else if (message) {
        // Delivered into a running turn, it starts none, so it marks none.
        if (e.turnId === undefined) {
          const head = (await runThere($, ['git', 'rev-parse', 'HEAD']).catch(() => undefined))?.stdout.trim() ?? ''
          const lines = await read($, diffLines)
          await update($, messageTurn, () => ({ head, lines }))
        }
        await startClock($)
      } else {
        await update($, pluginPrompt, () => null)
        await update($, messageTurn, () => null)
        await update($, lastPrompt, () => null)
        await update($, promptLoop, () => ({ count: 0, stopped: false }))
        await typedPrompt($)
      }
      const answers = await read($, approvalAnswers)
      if (answers.length > 0) {
        await update($, approvalAnswers, () => [])
        await update($, approvalsTaken, taken => [...taken, ...answeredIds(answers)])
        await report($, 'working', 'The approval was answered; continuing.', true)
        e = { ...e, context: [...(e.context ?? []), ...answers] }
      }
      // A question is open and a turn starts: the session is working again, and Tick-it's answer to this report is how the question's answer reaches it.
      if (typeof (await read($, startedSession))?.asked === 'object') await report($, 'working', 'Continuing with a question open.', true)
      // An answer to a question goes with this prompt, so the turn that starts has it: a fix turn's end starts a round, not a prompt of instructions.
      // So do a review report not recorded (TCK-175) and an approval answer that came while a turn ran (TCM-220): a stopped session's turn end hands nothing over.
      const answered = (await read($, pendingInstructions)).filter(i => (QUESTION_ANSWER.test(i) || UNRECORDED_REPORT.test(i) || APPROVAL_MESSAGE.test(i)) && !e.text.includes(i))
      if (answered.length > 0) {
        await update($, pendingInstructions, pending => pending.filter(i => !answered.includes(i)))
        await update($, approvalsTaken, taken => [...taken, ...answeredIds(answered)])
        e = { ...e, context: [...(e.context ?? []), ...answered] }
        // As for an answer kept while no turn ran: the session is no longer waiting on it.
        if (answered.some(i => APPROVAL_MESSAGE.test(i))) await report($, 'working', 'The approval was answered; continuing.', true)
      }
    }
    const started = START_LINE.exec(e.text)
    // A merge-only session has a start line like a build, and the marker: its ticket was reviewed, so it is taken as a continue line's is.
    const merging = started !== null && MERGE_ONLY_MARKER.test(e.text)
    const line = started ?? CONTINUE_LINE.exec(e.text)
    const continuing = line !== null && (started === null || merging)
    await log($, 'debug', 'start-line', { matched: line !== null, command: e.command !== undefined }, { detail: true })
    if (line === null && e.command === undefined) {
      // A breakdown session: the mod takes no ticket and reports nothing for it, so that session reports for itself. A message that starts a build is never one, and the first one to name a session arms it, once.
      const breakdown = BREAKDOWN_LINE.exec(e.text)
      if (breakdown !== null && (await read($, breakdownSession)) === null && (await read($, startedSession)) === null) {
        const own = { id: breakdown[1] ?? '', claudeSession: await $.session.id() }
        await update($, breakdownSession, () => own)
        await $.store.set(BREAKDOWN_KEY, own)
      }
      return next(e)
    }
    if (line === null || e.command !== undefined) return next(e)
    const [, id = '', ticket = '', repository = ''] = line
    // A line counts only while the session has no taken ticket and no started session: later it is text (a pasted log, a quoted message), and the prompt goes on unchanged.
    const held = await read($, startedSession)
    const taken = await read($, current)
    if (held !== null || taken !== null) {
      // The same line again for the session and ticket already started is a resend: ignored without a note.
      if (held === null || held.id !== id || held.ticket !== ticket.toUpperCase()) await log($, 'debug', 'start-line-ignored', { ticket, why: held !== null ? 'session-started' : 'ticket-taken' })
      return next(e)
    }
    // Before the take, which names it: a take Tick-it cannot match to its own session is refused as held.
    await noteTakeSession($, repository, ticket, id)
    const origin = await originHere($)
    if (origin !== null && !sameRepository(origin, repository)) {
      const checkout = await checkoutBeside($, repository)
      await log($, 'debug', 'start-not-taken', { ticket, why: 'other-repository', ...(checkout === undefined ? {} : { checkout }) })
      // As with a refused take, the mod records and reports nothing for this session, so its own calls are let through.
      await update($, takeFailed, () => id)
      const declined = `tick-it: this session is in ${origin ?? 'a folder whose origin is not on GitHub'}, not ${repository}, so it did not take ${ticket}.`
      const move = checkout === undefined ? '' : ` ${repository} is checked out at ${checkout}: work there and take ${ticket} with update_ticket (In progress, assignee me).`
      return next({ ...e, context: [...(e.context ?? []), `${declined}${move} The mod records and reports nothing for it: record its runs and report the session yourself, as the message says for a session without the mod.`] })
    }
    // A folder with no origin works on the repository the first message names.
    const notes = origin === null ? [`tick-it: this folder has no origin remote, so it works on ${repository} as Tick-it asked.`] : []
    const previous = await read($, startedSession)
    if (origin === null) {
      const claudeSession = await $.session.id()
      await update($, startedSession, () => ({ id, repository, ticket: ticket.toUpperCase(), status: 'working' as const, reportedAt: 0, claudeSession }))
    }
    const t = continuing ? await resume($, ticket) : await take($, ticket)
    if (typeof t === 'string') {
      await log($, 'warn', 'start-not-taken', { ticket, session: id, why: 'take-refused' })
      await update($, startedSession, () => previous)
      await update($, takeFailed, () => id)
      return next({ ...e, context: [...(e.context ?? []), ...notes, `tick-it could not take ${ticket}: ${t}`] })
    }
    await update($, takeFailed, () => null)
    await log($, 'debug', 'ticket-taken', { ticket: t.id, session: id, claudeSession: await $.session.id() })
    const summary = continuing ? `Continuing ${t.id}.` : `Took ${t.id}.`
    const s: StartedSession = { id, repository, ticket: t.id, status: 'working', summary, reportedAt: 0, claudeSession: await $.session.id(), ...(merging ? { mergeOnly: true } : continuing && !APPROVAL_MESSAGE.test(e.text) ? { continued: true } : {}) }
    await update($, startedSession, () => s)
    await $.store.set(STARTED_KEY, s)
    const sent = await callTickit($, REPORT_TOOL, {
      repository,
      session: id,
      status: 'working',
      claudeSessionId: await $.session.id(),
      summary,
    }).catch(() => ({ ok: false as const, why: 'unreachable' }))
    if (sent.ok) {
      const reported = { ...s, reportedAt: await $.clock.now() }
      await update($, startedSession, () => reported)
      await $.store.set(STARTED_KEY, reported)
    }
    // Tick-it hands over at once what it already wants of the session, such as a merge conflict to resolve: Claude gets it when this turn ends.
    await log($, sent.ok ? 'info' : 'warn', 'report', { ticket: t.id, session: id, claudeSessionId: s.claudeSession, status: 'working', sent: sent.ok })
    const asked = instructionsOf(sent)
    if (asked.length > 0) await update($, pendingInstructions, pending => [...pending, ...asked])
    return next({ ...e, context: [...(e.context ?? []), ...notes, await freshBriefOf($, t)] })
  })

  on('tool.run', { tool: 'mcp__tick-it__rerun_reviewer' }, async ($, e) => {
    const { skill } = e as unknown as { skill?: unknown }
    return { result: typeof skill === 'string' && skill.trim() !== '' ? await rerunReviewer($, skill.trim()) : 'Not started: name the review skill to run.' }
  })

  on('tool.run', { tool: 'mcp__tick-it__name_memories' }, async ($, e) => ({ result: await nameMemories($, (e as unknown as { memories?: unknown }).memories) }))

  on('tool.run', { tool: 'mcp__tick-it__upload_pictures' }, async ($, e) => ({ result: await uploadPicturesTool($, e as unknown as { ticket?: unknown; folder?: unknown }) }))

  on('session.end', async ($, e, next) => {
    stopWatching()
    await flush($).catch(() => undefined)
    await uploadAtEnd($).catch(() => undefined)
    return next(e)
  })
}
