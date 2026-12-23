import type { PullRequestView, ReviewRun, StartedSession, Steward, Ticket } from '../types'
import { COLOR } from './state'

/** `detail` is cut short when the band is narrow; `keep`, after it, is not. What the band says of the session's ticket: the current step, a little more about it, and the one button beside it (TCK-159). */
export type Progress = { ticket: string; mark: '◆' | '◇' | '▲' | '✓'; tone: keyof typeof COLOR; step: string; detail: string; keep?: string; button: 'board' | 'ticket' | 'review' | 'continue' }

/** Everything the band reads: all of it already held by the mod, so drawing asks neither Tick-it nor GitHub. */
export type ProgressFacts = {
  /** The ticket in hand. */
  taken?: Ticket
  /** The ticket being stewarded, as the board has it. */
  stewarded?: Ticket
  steward: Steward | null
  /** A ticket moved to In review whose first round starts when the turn ends. */
  reviewNext: string | null
  started: StartedSession | null
  /** The stewarded ticket's review runs. */
  runs: ReviewRun[]
  pullRequest: PullRequestView | null
  lines: number | null
  /** The review spend against its budget (`$1.27/$3`), when both are known. */
  spend?: string
  /** A turn of the main conversation, or an agent of it, is running. */
  isWorking: boolean
  /** What Claude left running or scheduled when it last stopped, which wakes it by itself. */
  wakes?: string
  /** The pull request whose activity this session is subscribed to. */
  watched?: number
  /** How long ago the open approval was asked for (`5 minutes`). */
  approvalAsked?: string
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

/** The parts that have something to say, joined as the band joins them. */
const join = (...parts: (string | undefined)[]) => parts.filter(p => p !== undefined && p !== '').join(' · ')

const MAX_NOTE = 160
/** A note or summary as one short line, without its full stop. */
const short = (note: string) => {
  const flat = note.replace(/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]+/g, ' ').trim().replace(/\.$/, '')
  return flat.length > MAX_NOTE ? `${flat.slice(0, MAX_NOTE - 1).trimEnd()}…` : flat
}

/** The time a pull request was last read, `as of 14:02`; a machine on UTC (a cloud session) says so, as the person's own clock may differ. */
export const asOf = (at: number | undefined): string | undefined => {
  if (at === undefined) return undefined
  const d = new Date(at)
  const two = (n: number) => String(n).padStart(2, '0')
  return `as of ${two(d.getHours())}:${two(d.getMinutes())}${d.getTimezoneOffset() === 0 ? ' UTC' : ''}`
}

/** The round's reviewers that apply, each by its latest run: a reviewer run again counts once. */
const latestRuns = (runs: ReviewRun[], round: number): ReviewRun[] => [...new Map(runs.filter(r => r.round === round && r.notApplicable === undefined).map(r => [r.skill, r])).values()]

/** What the person is asked for: the answer to an approval request or to a question, or undefined. */
function askedOf({ started, isWorking, approvalAsked }: ProgressFacts, ticket: string): string | undefined {
  if (started?.ticket !== ticket) return undefined
  // A question Tick-it would not take `done` beside goes as `waiting` too (report in hooks/work.ts), so the question is looked for first.
  if (typeof started.asked === 'object' && (started.status === 'waiting' || !isWorking)) return 'Claude asked you a question'
  if (started.status !== 'waiting') return undefined
  return approvalAsked === undefined ? 'an approval is open' : `approval asked ${approvalAsked} ago`
}

function building(facts: ProgressFacts, t: Ticket): Progress {
  const { started, isWorking, lines, wakes, watched, pullRequest: pr } = facts
  if (!isWorking && started?.ticket === t.id && started.status === 'stopped') return { ticket: t.id, mark: '▲', tone: 'over', step: 'Stopped', detail: short(started.summary ?? 'the session was stopped'), button: 'ticket' }
  const step = t.status === 'In progress' ? 'Building' : 'Working'
  if (!isWorking) {
    const waiting = { ticket: t.id, mark: '◇', tone: 'accent', button: 'board' } as const
    if (wakes !== undefined) return { ...waiting, step: 'Waiting', detail: `nothing to do, Claude carries on after: ${short(wakes)}` }
    if (watched !== undefined && pr?.number === watched && pr.state === 'open' && pr.ci === 'pending') return { ...waiting, step: 'Waiting for CI', detail: `nothing to do, Claude carries on when PR #${watched} reports` }
    return { ticket: t.id, mark: '◆', tone: 'warn', step: 'Your turn', detail: 'Claude stopped: press Continue, or type what to do next', button: 'continue' }
  }
  return { ticket: t.id, mark: '◆', tone: 'accent', step, detail: short(t.title), keep: join(lines === null ? undefined : plural(lines, 'line'), `est. ${t.size}`), button: 'board' }
}

function reviewing({ runs, spend }: ProgressFacts, s: Steward): Progress {
  const round = `round ${s.round} of ${s.maxRounds}`
  const reviewers = latestRuns(runs, s.round)
  const done = reviewers.filter(r => r.status !== 'running').length
  const held = s.ciWait?.held.map(h => h.skill) ?? []
  const base = { ticket: s.ticket, mark: '◇', tone: 'accent', button: 'board' } as const
  if (held.length > 0 && done === reviewers.length) return { ...base, step: 'Waiting for CI', detail: join(round, `the ${held.join(' and ')} reviewer${held.length === 1 ? ' starts' : 's start'} when it finishes`, spend) }
  const total = reviewers.length + held.length
  return { ...base, step: `Review ${round}`, detail: join(total === 0 ? 'reading the pull request' : `${done} of ${plural(total, 'reviewer')} done`, spend) }
}

function fixing({ runs, spend }: ProgressFacts, s: Steward): Progress {
  const base = { ticket: s.ticket, mark: '◇', tone: 'accent', button: 'board' } as const
  const next = `round ${s.round + 1} starts when Claude finishes`
  if (s.ticking === true) return { ...base, step: 'Checking the acceptance list', detail: join(`round ${s.round} was clean`, next) }
  if (s.round === 0) return { ...base, step: 'Review starts next', detail: next }
  const found = latestRuns(runs, s.round).reduce((n, r) => n + (r.blocking ?? 0), 0)
  // With no reviewer's finding, what blocks is the pull request's own: its CI, or its base.
  return { ...base, step: found === 0 ? 'Fixing the pull request' : `Fixing ${plural(found, 'finding')}`, detail: join(`from round ${s.round}`, s.pullRequestOnly === true ? 'it is read again when Claude finishes' : next, spend) }
}

function stopped(s: Steward): Progress {
  const base = { ticket: s.ticket, mark: '▲', tone: 'over', step: 'Stopped', button: 'review' } as const
  if (s.byPerson === true) return { ...base, detail: `you stopped the review at round ${s.round}` }
  const forPerson = s.stoppedBy === 'mod' && s.noCheckout !== true && (s.waitingOn === undefined || s.waitingOn === 'person')
  return { ...base, detail: join(short(s.note ?? s.tickitStopped ?? `after round ${s.round}`), forPerson ? 'you decide what happens next' : undefined) }
}

const CI_WORDS = { success: 'CI passing', pending: 'CI running', failure: 'CI failing' } as const

function settled({ pullRequest: pr, stewarded }: ProgressFacts, s: Steward): Progress {
  const base = { ticket: s.ticket, mark: '✓', tone: 'ok', button: 'ticket' } as const
  const number = pr === null ? undefined : `PR #${pr.number}`
  const read = asOf(pr?.readAt)
  if (pr?.state === 'merged') return { ...base, step: 'Merged', detail: join(number, read) }
  if (pr?.queued === true) return { ...base, step: 'In the merge queue', detail: join(number, read) }
  if (s.unticked === true) return { ...base, mark: '▲', tone: 'warn', step: 'Waiting on you', detail: short(s.note ?? 'an acceptance check is not ticked') }
  if (pr?.state === 'closed') return { ...base, mark: '▲', tone: 'warn', step: 'Pull request closed', detail: join(number, 'not merged', read) }
  // Not by this session's runs: a review carried over, or recorded by another session, settles clean with none here.
  const reviewed = s.unreviewed !== true
  const clean = !reviewed ? 'no reviewer applied' : s.round === 0 ? 'clean' : `clean after ${plural(s.round, 'round')}`
  if (pr === null || pr.state !== 'open') return { ...base, step: stewarded?.status === 'Done' ? 'Done' : reviewed ? 'Reviewed' : 'Not reviewed', detail: clean }
  if (pr.ci === 'failure' || pr.conflicting) return { ...base, mark: '▲', tone: 'warn', step: pr.conflicting ? 'Cannot merge yet' : 'CI is failing', detail: join(clean, number, pr.conflicting ? 'conflicts with its base' : undefined, read) }
  if (s.waitingOn === 'person') return { ...base, mark: '▲', tone: 'warn', step: 'Waiting on you', detail: join(clean, `${number} needs your review`) }
  return { ...base, step: reviewed ? 'Reviewed, waiting to merge' : 'Waiting to merge', detail: join(clean, number, pr.ci === null ? undefined : CI_WORDS[pr.ci], read) }
}

/** The band's words for where the session's ticket stands, or undefined when it has none. */
export function progressOf(facts: ProgressFacts): Progress | undefined {
  const { taken, steward: s, reviewNext } = facts
  const ticket = taken?.id ?? reviewNext ?? s?.ticket
  if (ticket === undefined) return undefined
  const asked = askedOf(facts, ticket)
  if (asked !== undefined) return { ticket, mark: '▲', tone: 'warn', step: 'Waiting on you', detail: asked, button: 'ticket' }
  if (taken !== undefined) return building(facts, taken)
  if (reviewNext !== null) return { ticket, mark: '◇', tone: 'accent', step: 'Review starts next', detail: 'round 1 starts when Claude finishes', button: 'board' }
  if (s === null) return undefined
  return s.phase === 'reviewing' ? reviewing(facts, s) : s.phase === 'fixing' ? fixing(facts, s) : s.phase === 'stopped' ? stopped(s) : settled(facts, s)
}
