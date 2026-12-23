// The lasting record in the chat of how a review round ended (TCK-164). A `system` row is a notice the model never
// reads, so it starts no turn and costs no tokens. The band above the prompt says what is happening now.
// The row is named: the terminal hides an unnamed notice outside its verbose views. A named one is drawn in ui.tsx.
import type { EngineInterface } from 'claude-code'
import { STOP_CODES } from './state'
import type { StopCode } from './state'
import { log } from './log'

export type RoundNotice = {
  ticket: string
  /** 0 when no round has run yet. */
  round: number
  outcome: string
  blocking: number
  /** Null when Tick-it cannot say (or the person cannot see costs); `budget` null when the ticket has none. */
  spend: { costUsd: number; budget: number | null } | null
  detail?: string
  /** After a stop at the review budget or round ceiling, what Tick-it recommends (recommendationLine). */
  recommendation?: string
  /** What the person needs to do: every stop says. */
  todo?: string
}

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 })
const oneLine = (text: string, max: number) => text.replace(/[\p{Cc}\s]+/gu, ' ').trim().slice(0, max)
const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`)

/** get_ticket's reviewRecommendation as one line, its words kept to one line and length; undefined when there is none. An estimate that is null (Tick-it cannot make it) is left out. */
export const recommendationLine = (value: unknown): string | undefined => {
  const r = value as { action?: unknown; reason?: unknown; finishUsd?: unknown; splitUsd?: unknown; raiseToUsd?: unknown } | null | undefined
  if (typeof r?.action !== 'string' || typeof r.reason !== 'string') return undefined
  const estimates = ([['finish', r.finishUsd], ['split', r.splitUsd], ['raise to', r.raiseToUsd]] as const).flatMap(([name, amount]) => (typeof amount === 'number' ? [`${name} ${usd.format(amount)}`] : []))
  return `Tick-it recommends ${oneLine(r.action, 40)}: ${sentence(oneLine(r.reason, 300))}${estimates.length === 0 ? '' : ` Estimates: ${estimates.join(', ')}.`}`
}

export const noticeText = (n: RoundNotice): string => {
  const spend = n.spend === null ? 'unknown' : n.spend.budget === null ? `${usd.format(n.spend.costUsd)}, no budget set` : `${usd.format(n.spend.costUsd)} of ${usd.format(n.spend.budget)}`
  const detail = n.detail === undefined ? '' : ` ${sentence(oneLine(n.detail, 500))}`
  const recommendation = n.recommendation === undefined ? '' : ` ${n.recommendation}`
  const todo = n.todo === undefined ? '' : ` What you need to do: ${sentence(oneLine(n.todo, 300))}`
  return `tick-it: ${n.ticket} ${n.round === 0 ? 'review, before round 1' : `review round ${n.round}`}: ${n.outcome}. Blocking findings: ${n.blocking}. Review spend: ${spend}.${detail}${recommendation}${todo}`
}

/** What a person does about a stop, by why the mod stopped. */
export const stopTodo = (ticket: string, code: StopCode | undefined, needKind: string | undefined): string => {
  const again = `run /tick-it steward ${ticket}`
  if (needKind === 'decide-finding') return 'decide the finding on the ticket page'
  if (code === STOP_CODES.reviewerNoVerdict) return `see why the reviewer failed, then ${again} to review again`
  if (code === STOP_CODES.ciPending) return `wait for CI on the pull request to finish, then ${again}`
  if (code === STOP_CODES.roundsExhausted || code === STOP_CODES.budget) return `fix or accept the open findings on the ticket page; to have one more round, ${again}`
  if (code === STOP_CODES.pullRequestBlocking) return `fix the pull request (failing CI, a conflict or a branch behind its base), then ${again}`
  if (code === STOP_CODES.personStopped) return `nothing unless you want another round: then ${again}`
  return `put right what is said above, then ${again}`
}

/** Adds the notice to the chat. A session that refuses it, or an older Claude Code without the call, never holds the round up. */
export async function postNotice($: EngineInterface, notice: RoundNotice): Promise<void> {
  const fields = { ticket: notice.ticket, round: notice.round }
  try {
    const sent = await $.session.append({ message: { type: 'system', name: 'tick-it.round', content: [{ type: 'text', text: noticeText(notice) }] } })
    if (sent !== undefined && 'deny' in sent) await log($, 'warn', 'notice-not-shown', { ...fields, why: 'refused' })
  } catch {
    await log($, 'warn', 'notice-not-shown', { ...fields, why: 'failed' })
  }
}
