import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'
import { LIMITS } from './limits'
import type { Limits } from './limits'
import { report } from './work'
import { log } from './log'
import { runThere } from './tickit'
import { STOP_CODES } from './state'
import type { StopCode } from './state'

// Declared in this file: the engine reads an atom only where it is written (a module cannot use one imported from state.ts).
const started = atom({ plugin: 'tick-it', key: 'started' } as const, null)
type State = { prompts: number[]; spend: number; since: number | null; paused: number | null; stop: string | null }
const FRESH: State = { prompts: [], spend: 0, since: null, paused: null, stop: null }
/** The runaway backstops (TCK-99): the times of the mod's own prompts, the unattended spend, when the last typed prompt came, and the code that stopped the session. Only a typed prompt clears it: Tick-it's resume does not. */
const state = atom({ plugin: 'tick-it', key: 'backstop' } as const, FRESH as State)
/** The limits get_mod_config gave (`limits`), over the defaults in limits.ts. */
const overrides = atom({ plugin: 'tick-it', key: 'backstopLimits' } as const, {} as Partial<Limits>)

export async function limitsOf($: EngineInterface): Promise<Limits> {
  return { ...LIMITS, ...(await read($, overrides)) }
}

/** Keeps the numbers of a `limits` field that are usable (a positive number each), and nothing else. */
export async function setLimits($: EngineInterface, value: unknown): Promise<void> {
  if (typeof value !== 'object' || value === null) return
  const v = value as Record<string, unknown>
  const given: Partial<Limits> = {}
  for (const key of ['promptsPerHour', 'spendCeilingUsd', 'mergeOnlyMs', 'buildMs'] as const) {
    const n = v[key]
    // No more than ten times the default, so a served value cannot switch a backstop off.
    if (typeof n === 'number' && Number.isFinite(n) && n > 0) given[key] = Math.min(n, LIMITS[key] * 10)
  }
  await update($, overrides, () => given)
}

/** A person typed a prompt (or pressed a pane key or the band's Continue button): the counts start again and the stop ends. */
export async function typedPrompt($: EngineInterface): Promise<void> {
  const now = await $.clock.now()
  await update($, state, () => ({ ...FRESH, since: now }))
}

/** A peer's message or a task notification restarts nothing (TCK-188); it only starts the clock of a session where none runs yet, so the time limit still applies to one that no person typed into. */
export async function startClock($: EngineInterface): Promise<void> {
  const now = await $.clock.now()
  await update($, state, v => (v.since === null ? { ...v, since: now } : v))
}

/** The code a backstop stopped the session with; null while none has. */
export async function stoppedBy($: EngineInterface): Promise<string | null> {
  return (await read($, state)).stop
}

/**
 * Stops the session: the first stop wins, is reported once, and nothing is submitted or reported after it until a person types.
 * Not a review's stop, so not stopReview (TCM-223): the review stays as it was, and a queued breakdown suggestion is kept for after a person types.
 */
async function stopWith($: EngineInterface, code: StopCode, note: string, cause?: number): Promise<void> {
  if ((await read($, state)).stop !== null) return
  await update($, state, v => ({ ...v, stop: code }))
  await log($, 'info', 'backstop-stop', { code }, cause === undefined || cause === 0 ? {} : { cause })
  const head = (await runThere($, ['git', 'rev-parse', 'HEAD']).catch(() => undefined))?.stdout.trim() ?? ''
  await report($, 'stopped', note, true, { code, ...(head === '' ? {} : { head }), need: { kind: 'session-stopped', note } })
}

/** TCK-111: every backstop evaluation is logged with its measure and limit, passed or not; answers the entry's seq, the cause of a stop. */
function checked($: EngineInterface, check: string, measure: number, limit: number, passed = measure <= limit): Promise<number> {
  return log($, 'debug', 'backstop-checked', { check, measure: Math.round(measure * 100) / 100, limit, passed })
}

/** Adds what a main-loop turn or a review run cost to the unattended spend, then judges it. */
export async function addSpend($: EngineInterface, usd: number | undefined): Promise<void> {
  if (usd !== undefined) await update($, state, v => ({ ...v, spend: v.spend + usd }))
  await enforce($)
}

/** Judges the spend and, for a session Tick-it started, the time since the last typed prompt (a session waiting on an approval does not run that clock). True when the session is stopped. */
export async function enforce($: EngineInterface): Promise<boolean> {
  const s = await read($, state)
  if (s.stop !== null) return true
  const limits = await limitsOf($)
  const spendCheck = await checked($, STOP_CODES.spendCap, s.spend, limits.spendCeilingUsd)
  if (s.spend > limits.spendCeilingUsd) {
    await stopWith($, STOP_CODES.spendCap, `Unattended spend is $${s.spend.toFixed(2)}, over the $${limits.spendCeilingUsd.toFixed(2)} ceiling since the last typed prompt, so the mod submits no more until a person types a prompt.`, spendCheck)
    return true
  }
  const session = await read($, started)
  if (session === null || s.since === null) return false
  const now = await $.clock.now()
  if (session.status === 'waiting') {
    if (s.paused === null) await update($, state, v => ({ ...v, paused: now }))
    return false
  }
  // The wait for an answer does not count: the clock starts again where it stopped.
  const since = s.paused === null ? s.since : s.since + (now - s.paused)
  if (s.paused !== null) await update($, state, v => ({ ...v, since, paused: null }))
  const allowed = session.mergeOnly === true ? limits.mergeOnlyMs : limits.buildMs
  const timeCheck = await checked($, STOP_CODES.timeLimit, now - since, allowed)
  if (now - since > allowed) {
    await stopWith($, STOP_CODES.timeLimit, `The session has run ${Math.round((now - since) / 60_000)} minutes since the last typed prompt (the limit is ${Math.round(allowed / 60_000)}), so the mod submits no more until a person types a prompt.`, timeCheck)
    return true
  }
  return false
}

/** What a Tick-it answer's `halt` says: true, a reason string or `{ reason }` (as a released session is answered); undefined when it does not halt. */
const haltReason = (value: unknown): string | undefined => {
  const halt = typeof value === 'object' && value !== null ? (value as { halt?: unknown }).halt : undefined
  const text = (x: unknown) => (typeof x === 'string' ? x.replace(/\s+/g, ' ').trim().slice(0, 200) : '')
  if (halt === true) return 'Tick-it halted this session'
  if (typeof halt === 'object' && halt !== null) return text((halt as { reason?: unknown }).reason) || 'Tick-it halted this session'
  return text(halt) || undefined
}

/** Whether a halt names a ticket spending cap: its `cap` or `code` says so, or its reason does. */
const isSpendingCap = (value: unknown): boolean => {
  const halt = typeof value === 'object' && value !== null ? (value as { halt?: unknown }).halt : undefined
  if (typeof halt !== 'object' || halt === null) return typeof halt === 'string' && /spending cap/i.test(halt)
  const h = halt as { cap?: unknown; code?: unknown; reason?: unknown }
  return (h.cap !== undefined && h.cap !== null) || h.code === 'spending-cap' || (typeof h.reason === 'string' && /spending cap/i.test(h.reason))
}

/** Any Tick-it answer that carries `halt` stops the session with code `halted` and the reason. */
export async function heardHalt($: EngineInterface, value: unknown): Promise<void> {
  const reason = haltReason(value)
  if ((await read($, started)) === null) return
  // A ticket spending cap warns and never stops the session (TCK-135): Tick-it raises the need, the mod says so and goes on.
  if (reason !== undefined && isSpendingCap(value)) {
    $.ui.toast(`tick-it: a spending cap was reached (${reason}). The session goes on; Tick-it has raised the need.`)
    await log($, 'info', 'spending-cap-warned', { reason })
    return
  }
  const check = await checked($, 'remote-halt', reason === undefined ? 0 : 1, 0)
  if (reason !== undefined) await stopWith($, STOP_CODES.halted, reason, check)
}

/**
 * The gate of the mod's own prompts: 'ok' to submit, 'held' (stopped), or the milliseconds to wait for the gap since the last one. Past the hour's limit the session is stopped with `prompt-rate`.
 * A bounded prompt (a review round's own) is held only by a stop, and is not counted.
 */
export async function admit($: EngineInterface, bounded: boolean): Promise<'ok' | 'held' | number> {
  if (await enforce($)) return 'held'
  if (bounded) return 'ok'
  const limits = await limitsOf($)
  const now = await $.clock.now()
  const recent = (await read($, state)).prompts.filter(t => now - t < limits.windowMs)
  // The stop is at the limit, so this check fails once the measure reaches it.
  const rateCheck = await checked($, STOP_CODES.promptRate, recent.length, limits.promptsPerHour, recent.length < limits.promptsPerHour)
  if (recent.length >= limits.promptsPerHour) {
    await stopWith($, STOP_CODES.promptRate, `The mod submitted ${recent.length} prompts of its own in the last hour (the limit is ${limits.promptsPerHour}), so it submits no more until a person types a prompt.`, rateCheck)
    return 'held'
  }
  const gap = limits.gapsMs[Math.min(recent.length, limits.gapsMs.length - 1)] ?? 0
  const wait = (recent.at(-1) ?? -Infinity) + gap - now
  return wait > 0 ? wait : 'ok'
}

/** A prompt of the mod's own was submitted now. */
export async function noteSent($: EngineInterface): Promise<void> {
  const now = await $.clock.now()
  const window = (await limitsOf($)).windowMs
  await update($, state, v => ({ ...v, prompts: [...v.prompts.filter(t => now - t < window), now] }))
}

/** The stewarding pane's line: auto-prompts in the last hour and the unattended spend against the ceiling; undefined while no typed prompt has begun the count. */
export async function backstopLine($: EngineInterface): Promise<string | undefined> {
  const s = await read($, state)
  if (s.since === null) return undefined
  const limits = await limitsOf($)
  const now = await $.clock.now()
  const stopped = s.stop === null ? '' : ` · stopped (${s.stop})`
  return `Auto-prompts in the last hour: ${s.prompts.filter(t => now - t < limits.windowMs).length}/${limits.promptsPerHour} · unattended spend $${s.spend.toFixed(2)}/$${limits.spendCeilingUsd.toFixed(2)}${stopped}`
}
