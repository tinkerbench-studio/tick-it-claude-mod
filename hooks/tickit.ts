import { atom, read, update } from 'claude-code'
import type { EngineInterface, ProcessRunInit, ProcessRunResult } from 'claude-code'
import type { BranchCheckout, AttachmentRef, MemoryRef, Ticket, TicketSize } from '../types'

import { heardHalt, setLimits } from './backstops'
import { sendReport } from './starting-context'
import { log, noteTurn } from './log'
import { buildRulesLines, findSkills, recordedReviews } from './reviews'
import { brief, servedConfig, storeServed } from './board'
import type { BriefLines } from './board'
import type { Design, PictureRule, RequiredPictures } from './ui-evidence'
import { measureDiff } from './work'
import { MOD_VERSION, MOD_VERSION_TEST_KEY, REPORT_TOOL, TICKIT_SERVER, TICKIT_CONNECTORS, DEFAULT_ROUNDS, MAX_ROUND_LIMIT, RAISED_ROUND_LIMIT, SIZES, sizeOfLines } from './state'

// Declared in this file: the engine reads an atom only where it is written (a module cannot use one imported from state.ts).
const branchCheckout = atom({ plugin: 'tick-it', key: 'branchCheckout' } as const, null as BranchCheckout | null)
const tickets = atom({ plugin: 'tick-it', key: 'tickets' } as const, [])
/** The repository's instructions for every brief, fetched when a ticket is taken and read locally after. */
const instructions = atom({ plugin: 'tick-it', key: 'instructions' } as const, '')
/** The repository's design section (uiPaths, checklist, pictures, workflow), fetched with the instructions; null when it sets no uiPaths, so no change is a UI change. */
const designHeld = atom({ plugin: 'tick-it', key: 'design' } as const, { repository: '', design: null } as { repository: string; design: Design | null })
/** The review rounds by ticket size, fetched with the instructions and kept as they were when Tick-it cannot say. */
const rounds = atom({ plugin: 'tick-it', key: 'rounds' } as const, { repository: '', limits: DEFAULT_ROUNDS } as { repository: string; limits: Record<TicketSize, number> })
/** The review budgets in whole dollars by size, fetched with the instructions (get_repository_settings: reviewBudgets); a size with none is absent. */
const budgetsBySize = atom({ plugin: 'tick-it', key: 'budgetsBySize' } as const, { repository: '', budgets: {} } as { repository: string; budgets: Partial<Record<TicketSize, number>> })
/** The round limit and review budget get_mod_config gave for one ticket (null when it gave none, or something that is not a whole number of 1 or more), kept as they were when Tick-it cannot say. `oneMore`: it gave no budget because a person allowed one more round; `counted`: the size Tick-it counted, which the served rounds are for (null when it cannot be told); `bound`: the last round a send-back allows (reviewRoundBound), and `uncounted`: the rounds recorded that it does not count (uncountedRounds). */
const modLimits = atom({ plugin: 'tick-it', key: 'modLimits' } as const, { repository: '', ticket: '', reviewRounds: null, reviewBudget: null, oneMore: false, counted: null, bound: null, uncounted: 0 } as { repository: string; ticket: string; reviewRounds: number | null; reviewBudget: number | null; oneMore: boolean; counted: TicketSize | null; bound: number | null; uncounted: number })
/** The files attached to the ticket just taken (and its epic) and the memories recalled for it, fetched with get_ticket when it is taken and read locally after. */
const attachments = atom({ plugin: 'tick-it', key: 'attachments' } as const, { ticket: '', files: [], memories: [] } as { ticket: string; files: AttachmentRef[]; memories: MemoryRef[] })
/** The session Tick-it started this one as: set by its first message, reported to as the work goes on. */
const startedSession = atom({ plugin: 'tick-it', key: 'started' } as const, null)
const takenIn = atom({ plugin: 'tick-it', key: 'takenIn' } as const, null as { ticket: string; repository: string; local?: string } | null)
const current = atom({ plugin: 'tick-it', key: 'current' } as const, null)
const steward = atom({ plugin: 'tick-it', key: 'steward' } as const, null)

/** The version sent as modVersion: MOD_VERSION, unless a test set MOD_VERSION_TEST_KEY. */
async function versionSent($: EngineInterface): Promise<string> {
  const set = await $.store.get(MOD_VERSION_TEST_KEY)
  return typeof set === 'string' && set !== '' ? set : MOD_VERSION
}

export type Sent = { ok: true; result: Awaited<ReturnType<EngineInterface['mcp']['call']>> } | { ok: false; why: string }

/** Calls a Tick-it tool on the plugin's own server, or when that will not connect, on the claude.ai connector; the own server's failure is the one reported. */
export async function sendTickit($: EngineInterface, tool: string, args: Record<string, unknown> | ((place: 'local' | 'cloud') => Record<string, unknown>)): Promise<Sent> {
  const version = await versionSent($)
  // Where the session runs is how it got through: the plugin's own server and the connector a local session lists (`claude.ai Tick-It`) are a machine, the connector a cloud session lists (`Tick-It`) is the cloud.
  const given = (place: 'local' | 'cloud') => {
    const made = typeof args === 'function' ? args(place) : args
    // Every report_session call names the mod release, the same string get_mod_config gets, so a problem on a session can be checked against an old mod.
    return tool === REPORT_TOOL ? { ...made, modVersion: version } : made
  }
  // A report_session call also carries the session's starting context size until Tick-it has it (TCM-199).
  const call = (server: string, place: 'local' | 'cloud') => {
    const made = given(place)
    const send = (body: Record<string, unknown>) => $.mcp.call(server, tool, body)
    return tool === REPORT_TOOL ? sendReport($, made, send) : send(made)
  }
  const own = await $.mcp.connect(TICKIT_SERVER)
  if (own.isConnected) {
    try {
      return { ok: true, result: await call(own.server, 'local') }
    } catch (error) {
      return { ok: false, why: `could not reach Tick-it (${error instanceof Error ? error.message : String(error)})` }
    }
  }
  for (const connector of TICKIT_CONNECTORS) {
    try {
      return { ok: true, result: await call(connector, connector === 'Tick-It' ? 'cloud' : 'local') }
    } catch {
      // Not a server of this session: try the next name.
    }
  }
  return { ok: false, why: `not connected to Tick-it (${own.message}). Sign in with /mcp, or add the Tick-it connector on claude.ai for cloud sessions` }
}

/** owner/name from a GitHub remote URL, https or ssh; undefined for anything else. */
export const repositoryOf = (remote: string): string | undefined => /github\.com[:/]([A-Za-z0-9-]+\/[A-Za-z0-9._-]+?)(?:\.git)?\/?$/.exec(remote.trim())?.[1]

/** `refused`: Tick-it answered with an error (a refusal), as against a call that did not get an answer. */
/** A tool call's result as a tool.call hook sees it, as text: a plain string, content blocks, or anything else as JSON. */
export const resultText = (result: unknown): string =>
  typeof result === 'string' ? result : Array.isArray(result) ? result.map(b => (typeof b === 'object' && b !== null && typeof (b as { text?: unknown }).text === 'string' ? (b as { text: string }).text : '')).join(' ') : JSON.stringify(result)

export type Called = { ok: true; value: Record<string, unknown> } | { ok: false; why: string; refused?: true }

export const textOf = (result: { content: readonly { type: string; text?: string }[] }) =>
  result.content
    .map(b => (b.type === 'text' ? (b.text ?? '') : ''))
    .join(' ')
    .trim()
    .slice(0, 300)

/** The decision fields of an answer, as short tokens for the audit trail: its status, whether it named a next step (never its text), a stopped session's code, whether the review carries over and the round verdict. */
function decisionOf(value: Record<string, unknown>): Record<string, unknown> {
  const ticket = typeof value.ticket === 'object' && value.ticket !== null ? (value.ticket as Record<string, unknown>) : {}
  const pr = Array.isArray(value.pullRequests) ? (value.pullRequests[0] as Record<string, unknown> | undefined) : undefined
  const raw = value.status ?? ticket.status
  // A status is words (In review): written with hyphens, so it is a token.
  const status = typeof raw === 'string' ? raw.trim().replace(/\s+/g, '-') : raw
  const stopped = value.sessionStopped
  const carried = value.reviewCarriedOver ?? pr?.reviewCarriedOver
  return {
    ...(status === undefined ? {} : { status }),
    ...(value.next === undefined ? {} : { next: 'given' }),
    ...(stopped === undefined || stopped === null || stopped === false ? {} : { sessionStopped: typeof stopped === 'object' && typeof (stopped as { code?: unknown }).code === 'string' ? (stopped as { code: string }).code : true }),
    ...(typeof carried === 'boolean' ? { reviewCarriedOver: carried } : {}),
    ...(value.roundVerdict === undefined ? {} : { roundVerdict: value.roundVerdict }),
  }
}

/** Calls one of Tick-it's tools over the session's MCP connection: its structured answer, or why not. Each call is logged (TCK-112): the tool, `ok` (true, `refused` or `unreached`), the milliseconds and the answer's decision fields; never the arguments or the answer's text. */
export async function callTickit($: EngineInterface, tool: string, args: Record<string, unknown>, opts: { aside?: boolean } = {}): Promise<Called> {
  const began = await $.clock.now()
  const called = await callRaw($, tool, args)
  const seq = await log($, called.ok ? 'info' : 'warn', 'tickit-call', { tool, ok: called.ok ? true : called.refused === true ? 'refused' : 'unreached', ms: Math.max(0, (await $.clock.now()) - began), ...(called.ok ? decisionOf(called.value) : {}) }, { auditOnly: true })
  // An aside (an upload) is not an answer the turn acts on, so it is not the cause the turn's end names.
  if (seq > 0 && opts.aside !== true) await noteTurn($, { answer: seq })
  // Any answer that carries `halt` stops the session (TCK-99).
  // (A report_session answer is judged where report() finishes, not inside its own call.)
  if (called.ok && tool !== REPORT_TOOL) await heardHalt($, called.value)
  return called
}

/**
 * The two notes Claude Code puts in place of a long reply, each naming the file it saved the reply to whole. The path has
 * to be an absolute .txt or .json file directly in a tool-results folder, so no other file is read on a reply's say-so.
 */
const SAVED_REPLY = /^(?:<persisted-output>\s*Output too large \([^)\n]*\)\. Full output saved to: |Error: result \([^)\n]*\) exceeds maximum allowed tokens\. Output has been saved to )((?:\/|[A-Za-z]:\\)[^\n]*[\\/]tool-results[\\/][\w-]+\.(?:txt|json))\.?(?:\r?\n|$)/

/** The tools whose too-long answer is read from that file. */
const SAVED_READ = new Set(['list_screenshots', 'presign_screenshot_upload', 'confirm_screenshot'])

/** The answer in the file a saved-reply note names; undefined with no such note, or a file that does not read as an answer. */
async function savedAnswer($: EngineInterface, note: string): Promise<Record<string, unknown> | undefined> {
  const path = SAVED_REPLY.exec(note)?.[1]
  if (path === undefined) return undefined
  try {
    const parsed: unknown = JSON.parse(await $.fs.read(path))
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

async function callRaw($: EngineInterface, tool: string, args: Record<string, unknown>): Promise<Called> {
  const sent = await sendTickit($, tool, args)
  if (!sent.ok) return { ok: false, why: sent.why }
  const result = sent.result
  if (result.isError) return { ok: false, why: textOf(result) || `Tick-it refused ${tool}`, refused: true }
  if (typeof result.structuredContent === 'object' && result.structuredContent !== null) {
    return { ok: true, value: result.structuredContent as Record<string, unknown> }
  }
  for (const block of result.content) {
    if (block.type !== 'text' || block.text === undefined) continue
    try {
      const parsed: unknown = JSON.parse(block.text)
      if (typeof parsed === 'object' && parsed !== null) return { ok: true, value: parsed as Record<string, unknown> }
    } catch {
      // Not JSON: keep looking.
    }
  }
  // Claude Code replaces a tool reply over 50,000 characters with a note (and may truncate one): the reply was never Tick-it's answer, so say so.
  const said = result.content.map(b => (b.type === 'text' ? (b.text ?? '') : '')).join(' ')
  // These answer for many pictures at once (a presigned URL or a result each) and have no shorter form, so such an answer is read from the saved file.
  if (SAVED_READ.has(tool)) {
    const saved = await savedAnswer($, said)
    if (saved !== undefined) return { ok: true, value: saved }
  }
  if (/persisted-output|truncated-output|Output too large|exceeds maximum allowed tokens/i.test(said)) {
    return { ok: false, why: `Tick-it's answer to ${tool} was too large for Claude Code to pass on whole` }
  }
  return { ok: false, why: `Tick-it's answer to ${tool} had no result in it (${result.content.length} content blocks: ${result.content.map(b => `${b.type} ${b.type === 'text' ? (b.text ?? '').length : 0} chars`).join(', ') || 'none'}; the text starts: ${textOf(result).slice(0, 80) || 'empty'})` }
}

/** The repository this session works in, as owner/name, from its origin remote. */
/** The folder's origin remote: null when it has none, undefined when it is not a GitHub repository. */
export async function originHere($: EngineInterface): Promise<string | null | undefined> {
  const remote = await $.process.run(['git', 'remote', 'get-url', 'origin'])
  return remote.exitCode === 0 ? repositoryOf(remote.stdout) : null
}

/** Whether two repository names (owner/name) are the same one: GitHub names carry no letter case, and Tick-it compares them lower-cased. */
export const sameRepository = (a: unknown, b: unknown): boolean => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase()

/** A folder whose origin is `repository`, as its path: one beside this repository's top level, or, when the shell's folder is in no repository, one directly below it. Undefined when there is none or the folders cannot be listed. */
export async function checkoutBeside($: EngineInterface, repository: string): Promise<string | undefined> {
  try {
    const top = (await $.process.run(['git', 'rev-parse', '--show-toplevel'])).stdout.trim()
    const parent = top === '' ? await $.session.cwd() : top.slice(0, top.lastIndexOf('/')) || '/'
    for (const entry of await $.fs.list(parent)) {
      if (entry.kind === 'file') continue
      const path = `${parent === '/' ? '' : parent}/${entry.name}`
      if (path === top) continue
      const remote = await $.process.run(['git', '-C', path, 'remote', 'get-url', 'origin'])
      if (remote.exitCode === 0 && sameRepository(repositoryOf(remote.stdout), repository)) return path
    }
  } catch {
    // The folders cannot be listed: the decline stands as it was.
  }
  return undefined
}

/** The checkout of `repository` directly below the shell's folder, only when that folder is in no repository. */
export async function checkoutBelow($: EngineInterface, repository: string): Promise<string | undefined> {
  const top = (await $.process.run(['git', 'rev-parse', '--show-toplevel'])).stdout.trim()
  return top === '' ? checkoutBeside($, repository) : undefined
}

/** The repository the ticket in hand was taken in; undefined with no ticket, or once its stewarding is done. It holds wherever the shell goes. */
async function heldRepository($: EngineInterface): Promise<string | undefined> {
  const held = await read($, takenIn)
  if (held === null) return undefined
  const s = await read($, steward)
  return (await read($, current)) === null && s?.ticket === held.ticket && s.phase === 'done' ? undefined : held.repository
}

/**
 * Where the ticket's git, gh and repository commands run: undefined when that is the shell's own folder, the path of the
 * repository's checkout beside or below it when the shell is elsewhere, and null when no checkout of it can be found.
 * A ticket taken in a repository with no origin (a new project) is worked in that one when no checkout with the origin is found.
 */
export async function checkoutDir($: EngineInterface): Promise<string | null | undefined> {
  const repository = await repositoryHere($)
  if (repository === undefined) return undefined
  const origin = await originHere($)
  if (sameRepository(origin, repository)) return undefined
  const found = await checkoutBeside($, repository)
  if (found !== undefined) return found
  const local = (await read($, takenIn))?.local
  if (local === undefined) return null
  return (await $.process.run(['git', 'rev-parse', '--show-toplevel'])).stdout.trim() === local ? undefined : local
}

/** $.process.run in the ticket's checkout. With none to be found nothing runs and the call fails: another repository is never read in its place. */
export async function runThere($: EngineInterface, argv: readonly string[], init?: ProcessRunInit): Promise<ProcessRunResult> {
  const dir = await checkoutDir($)
  if (dir === null) return { exitCode: 1, stdout: '', stderr: 'no checkout of the repository was found', isStdoutTruncated: false, isStderrTruncated: false }
  if (dir === undefined) return init === undefined ? $.process.run(argv) : $.process.run(argv, init)
  return $.process.run(argv, { ...init, cwd: dir })
}

/** A path of the repository's, as $.fs reads it from the shell's folder. */
export async function pathThere($: EngineInterface, path: string): Promise<string> {
  const dir = await checkoutDir($)
  return typeof dir === 'string' ? `${dir}/${path}` : path
}

/** What Claude or the person is told when the ticket's checkout cannot be found: why, and what to do. */
export async function noCheckoutText($: EngineInterface): Promise<string> {
  return `no checkout of ${(await repositoryHere($)) ?? 'the repository'} was found from ${await $.session.cwd()}. Change into its checkout, or clone it into a folder directly below this one (beside it, when this folder is another repository).`
}

/**
 * The Tick-it repository this session works in: the one its ticket was taken in,
 * else this folder's GitHub origin, or, in a folder
 * with no origin at all (a new project not yet pushed), the repository of the
 * session Tick-it started this one as.
 */
export async function repositoryHere($: EngineInterface): Promise<string | undefined> {
  const held = await heldRepository($)
  if (held !== undefined) return held
  const origin = await originHere($)
  if (origin !== null) return origin
  return (await read($, startedSession))?.repository
}

/** A stored run belongs here when stamped with this repository, or with none (an older mod's, which the repository it is first read in takes). */
export const madeHere = (run: { repository?: string }, repository: string | undefined): boolean => run.repository === undefined || repository === undefined || sameRepository(run.repository, repository)

const strings = (value: unknown): string[] | null => (Array.isArray(value) && value.every(v => typeof v === 'string' && v !== '') ? (value as string[]) : null)

/** The picture rules of a design section, each kept only when well formed (Tick-it validated them; an odd one is skipped, never guessed at). */
const pictureRules = (value: unknown): PictureRule[] =>
  Array.isArray(value)
    ? value.flatMap(rule => {
        const { when, name, why } = (rule ?? {}) as Record<string, unknown>
        const globs = strings(when)
        return globs !== null && globs.length > 0 && typeof name === 'string' && name !== '' ? [{ when: globs, name, ...(typeof why === 'string' && why !== '' ? { why } : {}) }] : []
      })
    : []

/** design.requiredPictures when well formed (a non-empty list of argument strings), else null: an odd one is skipped, never guessed at. */
const requiredOf = (value: unknown): RequiredPictures | null => {
  const { command, why } = (value ?? {}) as Record<string, unknown>
  const argv = strings(command)
  return argv !== null && argv.length > 0 ? { command: argv, ...(typeof why === 'string' && why !== '' ? { why } : {}) } : null
}

/** design.pictureChanges when it is a path inside the repository (no leading slash, no "..", no control character), else null. */
const folderOf = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' && !value.startsWith('/') && !value.split('/').includes('..') && !/[\u0000-\u001f\u007f]/.test(value) ? value : undefined)

/**
 * The design section of get_repository_settings' config (one entry per base branch: the first that sets uiPaths), or
 * null when none does: then no change is a UI change. Its checklist, pictures and workflow come from the same entry.
 */
export function designOf(value: Record<string, unknown>): Design | null {
  if (!Array.isArray(value.config)) return null
  for (const entry of value.config as unknown[]) {
    const design = (entry as { design?: Record<string, unknown> | null } | null)?.design
    if (design === null || design === undefined || typeof design !== 'object') continue
    const uiPaths = strings(design.uiPaths)
    if (uiPaths === null || uiPaths.length === 0) continue
    const pictureChanges = folderOf(design.pictureChanges)
    return { uiPaths, checklist: strings(design.checklist) ?? [], pictures: pictureRules(design.pictures), workflow: typeof design.workflow === 'string' && design.workflow !== '' ? design.workflow : null, requiredPictures: requiredOf(design.requiredPictures), ...(pictureChanges === undefined ? {} : { pictureChanges }) }
  }
  return null
}

/** The repository's design for the gate: asked of Tick-it now; as last fetched when it cannot answer; null when it sets none; why not (a string) when Tick-it cannot answer and none was held for this repository. */
export async function designHere($: EngineInterface, repository: string): Promise<Design | null | string> {
  const got = await callTickit($, 'get_repository_settings', { repository }).catch(() => ({ ok: false as const, why: 'unreachable' }))
  if (got.ok) {
    const design = designOf(got.value)
    await update($, designHeld, () => ({ repository, design }))
    return design
  }
  const held = await read($, designHeld)
  return sameRepository(held.repository, repository) ? held.design : got.why
}

/** The design last fetched, for this repository only: another repository's is not this one's. */
async function heldDesign($: EngineInterface): Promise<Design | null> {
  const held = await read($, designHeld)
  return sameRepository(held.repository, await repositoryHere($)) ? held.design : null
}

/** Fetches the repository's instructions for every brief (get_repository_settings) into the mod's state; kept as they were when Tick-it cannot say. */
export async function fetchInstructions($: EngineInterface): Promise<void> {
  const repository = await repositoryHere($)
  if (repository === undefined) return
  const got = await callTickit($, 'get_repository_settings', { repository }).catch(() => ({ ok: false as const, why: 'unreachable' }))
  if (got.ok && typeof got.value.instructions === 'string') {
    const text = got.value.instructions
    await update($, instructions, () => text)
  }
  if (got.ok) await update($, designHeld, () => ({ repository, design: designOf(got.value) }))
  const figures = got.ok ? got.value.reviewBudgets : undefined
  if (typeof figures === 'object' && figures !== null) {
    const held = figures as Record<string, unknown>
    const budgets: Partial<Record<TicketSize, number>> = {}
    for (const size of SIZES) if (typeof held[size] === 'number' && Number.isInteger(held[size]) && held[size] >= 1) budgets[size] = held[size]
    await update($, budgetsBySize, () => ({ repository, budgets }))
  }
  const given = got.ok ? got.value.reviewRounds : undefined
  if (typeof given === 'object' && given !== null) {
    const held = given as Record<string, unknown>
    // Limits kept from another repository are not this one's: they fall back to the defaults.
    await update($, rounds, kept => {
      const before = sameRepository(kept.repository, repository) ? kept.limits : DEFAULT_ROUNDS
      const limits = Object.fromEntries(SIZES.map(size => [size, typeof held[size] === 'number' && Number.isInteger(held[size]) && held[size] >= 1 ? Math.min(held[size], MAX_ROUND_LIMIT) : before[size]])) as Record<TicketSize, number>
      return { repository, limits }
    })
  }
}

/** Asks Tick-it for what the mod shares with it (get_mod_config): size budgets, review round defaults and the brief lines naming this ticket, kept as they were when it cannot say, and a notice for the person when this mod is too old, shown as a toast unless `quiet` (a reread). */
export async function fetchModConfig($: EngineInterface, ticket: string, opts: { quiet?: boolean } = {}): Promise<void> {
  // With the repository, Tick-it answers reviewRounds and reviewBudget for this ticket's size; a folder with no GitHub origin has none to give.
  const repository = await repositoryHere($)
  const got = await callTickit($, 'get_mod_config', { ...(repository === undefined ? {} : { repository }), key: ticket, modVersion: await versionSent($) }).catch(() => ({ ok: false as const, why: 'unreachable' }))
  if (!got.ok) return
  await setLimits($, (got.value as { limits?: unknown }).limits)
  const v = got.value as { sizeBudgets?: Record<string, unknown>; defaultReviewRounds?: Record<string, unknown>; briefLines?: Record<string, unknown>; notice?: unknown; reviewRounds?: unknown; reviewRoundBound?: unknown; reviewBudget?: unknown }
  // The server's word for a mod older than its minModVersion (null otherwise): shown before the rest is checked, since an old mod may not be able to read the rest.
  if (opts.quiet !== true && typeof v.notice === 'string' && v.notice.trim() !== '') $.ui.toast(`tick-it: ${v.notice.trim()}`)
  // Kept before the rest is checked: the ticket's limits stand even when the brief lines are unusable.
  const whole = (n: unknown): number | null => (typeof n === 'number' && Number.isInteger(n) && n >= 1 ? n : null)
  // Only a send-back sets this (TCM-212); a Tick-it that does not serve it has no bounds.
  const bound = whole(v.reviewRoundBound)
  const unbudgeted = repository !== undefined && v.reviewBudget === null && (v.reviewRounds === 0 || whole(v.reviewRounds) !== null)
  const spend = repository === undefined ? undefined : await spendBudget($, repository, ticket)
  // Which budget an unbudgeted answer means cannot be told without it, so what is held stays; a bound is kept all the same, or rounds could run past it.
  if (!(unbudgeted && spend === undefined) || bound !== null) {
    const uncounted = bound === null ? 0 : spend === undefined ? undefined : await uncountedRounds($, ticket, spend.freeRounds)
    await update($, modLimits, held => {
      const kept = held.ticket === ticket ? held : undefined
      return { repository: repository ?? '', ticket, reviewRounds: whole(v.reviewRounds), reviewBudget: whole(v.reviewBudget), oneMore: unbudgeted && spend?.oneMore === true, counted: spend === undefined ? (kept?.counted ?? null) : spend.counted, bound, uncounted: uncounted ?? kept?.uncounted ?? 0 }
    })
  }
  const budgets = v.sizeBudgets
  const lines = v.briefLines
  if (budgets === undefined || lines === undefined || !SIZES.every(size => typeof budgets[size] === 'number') || !['memoryTools', 'deferredTools', 'done', 'branch'].every(k => typeof lines[k] === 'string') || !Array.isArray(lines.addToTicket)) return
  await storeServed($, { sizeBudgets: budgets as Record<TicketSize, number>, ticket, briefLines: { ...(lines as never as BriefLines), beforeReview: Array.isArray(lines.beforeReview) ? lines.beforeReview.filter((l): l is string => typeof l === 'string' && l.trim() !== '') : [], afterFix: typeof lines.afterFix === 'string' && lines.afterFix.trim() !== '' ? lines.afterFix : undefined, wake: typeof lines.wake === 'string' && lines.wake.trim() !== '' ? lines.wake : undefined } })
  const defaults = v.defaultReviewRounds
  if (defaults !== undefined && SIZES.every(size => typeof defaults[size] === 'number')) await update($, rounds, kept => (kept.repository === '' ? { repository: '', limits: defaults as Record<TicketSize, number> } : kept))
}

/**
 * What get_ticket says of the ticket beside get_mod_config: the size Tick-it counted (`counted`: reviewSpend.size, or without costs the size of its recorded changed
 * lines, else its declared one), the free rounds after a base merge, and whether reviewSpend still names a budget, which for an answer with none means one more round a
 * person allowed (Run another round) is to be judged (`oneMore`). Undefined when Tick-it cannot say.
 */
async function spendBudget($: EngineInterface, repository: string, ticket: string): Promise<{ counted: TicketSize | null; oneMore: boolean; freeRounds: number } | undefined> {
  const got = await callTickit($, 'get_ticket', { repository, key: ticket, include: [] }).catch(() => undefined)
  if (got?.ok !== true) return undefined
  const read = got.value.ticket as { size?: unknown; changedLines?: unknown; reviewSpend?: { budget?: unknown; size?: unknown; afterMerge?: { freeRounds?: unknown } | null } | null } | undefined
  const spend = read?.reviewSpend
  const recorded = typeof read?.changedLines === 'number' && read.changedLines > 0 ? sizeOfLines(read.changedLines) : read?.size
  const free = spend?.afterMerge?.freeRounds
  return { counted: SIZES.find(size => size === (spend?.size ?? recorded)) ?? null, oneMore: typeof spend?.budget === 'number', freeRounds: typeof free === 'number' ? free : 0 }
}

/**
 * The rounds recorded for the ticket that Tick-it does not count against a send-back's bound: a repeat on the same head and a CI-only round (both left out of the
 * timeline's `counted`), and the free rounds after a base merge. The mod numbers its rounds with them, so a bound is that many numbers later. Undefined when Tick-it cannot say.
 */
async function uncountedRounds($: EngineInterface, ticket: string, freeRounds: number): Promise<number | undefined> {
  const recorded = await recordedReviews($, ticket)
  if (recorded === undefined) return undefined
  const counted = recorded.flatMap(r => (r.counted === undefined ? [] : [r.counted]))
  return (counted.length === 0 ? 0 : Math.max(0, counted.length - Math.max(...counted))) + freeRounds
}

/**
 * The size of the change as it is now (TCK-135): from its changed lines, measured when review starts and again on each round, not the size the ticket declares.
 * The declared size stands only while nothing is measured (no changed line yet, or a count that cannot be made).
 */
export async function actualSizeOf($: EngineInterface, t: { size: TicketSize }): Promise<TicketSize> {
  const lines = await measureDiff($)
  return lines !== null && lines > 0 ? sizeOfLines(lines) : t.size
}

/**
 * The review rounds a change of this size gets before the one past the limit, as of the last fetch. The size is the change's (actualSizeOf), not the ticket's.
 * A send-back's bound holds whatever that size is (boundLimit). Otherwise what get_mod_config gave for the ticket is used, short of a replacement (replacesSize),
 * only while the change is of the size Tick-it counted it for (the declared size when that cannot be told).
 */
export async function roundLimit($: EngineInterface, size: TicketSize, ticket?: string, declared: TicketSize = size): Promise<number> {
  const given = await heldLimits($, ticket)
  if (given !== undefined && given.bound !== null) return inModRounds(given.bound, given.uncounted)
  if (given?.reviewRounds != null && ((given.counted ?? declared) === size || replacesSize(given))) return Math.min(given.reviewRounds, RAISED_ROUND_LIMIT)
  return sizeRounds($, size)
}

/** The round limit under a send-back's bound, in the mod's round numbers: one under the bound, since one further round follows it. */
const inModRounds = (bound: number, uncounted: number): number => bound - 1 + uncounted

/** Whether this repository's settings have given its review rounds. */
export async function hasRepositoryRounds($: EngineInterface): Promise<boolean> {
  return sameRepository((await read($, rounds)).repository, (await repositoryHere($)) ?? '')
}

/** The rounds the repository's settings (else the defaults) give a size. */
async function sizeRounds($: EngineInterface, size: TicketSize): Promise<number> {
  const held = await read($, rounds)
  return (sameRepository(held.repository, await repositoryHere($)) || held.repository === '' ? held.limits : DEFAULT_ROUNDS)[size]
}

/** The repository's review budget for a size; undefined when it has none. */
async function sizeBudget($: EngineInterface, size: TicketSize): Promise<number | undefined> {
  const held = await read($, budgetsBySize)
  return sameRepository(held.repository, (await repositoryHere($)) ?? '') ? held.budgets[size] : undefined
}

/** The ticket's round limit, as a round number, when a send-back bounds it, else undefined: no reviewer starts in a round past it and the one further round. */
export async function boundLimit($: EngineInterface, ticket: string): Promise<number | undefined> {
  const given = await heldLimits($, ticket)
  return given === undefined || given.bound === null ? undefined : inModRounds(given.bound, given.uncounted)
}

/** Whether what get_mod_config gave replaces the size's figures, whatever size the change is: a person raised the ticket's budget (a ceiling over any size's), allowed one more round, or sent it back with a bound. */
const replacesSize = (held: { reviewRounds: number | null; oneMore: boolean; bound: number | null } | undefined): boolean => held !== undefined && (held.oneMore || held.bound !== null || (held.reviewRounds ?? 0) > MAX_ROUND_LIMIT)

/** What get_mod_config last gave for this ticket in this repository; undefined for any other ticket. */
async function heldLimits($: EngineInterface, ticket: string | undefined) {
  if (ticket === undefined) return undefined
  const held = await read($, modLimits)
  return held.ticket === ticket && sameRepository(held.repository, (await repositoryHere($)) ?? '') ? held : undefined
}

/** The review budget in whole dollars get_mod_config gave for this ticket (its size's, or a raised one), or null when it has none (or Tick-it could not say). */
export async function reviewBudgetOf($: EngineInterface, ticket: string, size?: TicketSize, declared: TicketSize | undefined = size): Promise<number | null> {
  const given = await heldLimits($, ticket)
  // A change of another size than the ticket declares has the repository's budget for its own size (TCK-135), not the one served for the size Tick-it counted; a raised one, a send-back's, and the none of one more round, hold for any size.
  if (size !== undefined && size !== declared && !replacesSize(given)) return (await sizeBudget($, size)) ?? null
  return given?.reviewBudget ?? null
}

/** Whether get_mod_config has been read for this ticket, so a round that begins for a ticket not taken here can read it. */
export async function hasModLimits($: EngineInterface, ticket: string): Promise<boolean> {
  return (await heldLimits($, ticket)) !== undefined
}

/** What the take of the ticket in hand did to the checkout; null when no take has said. */
export async function checkoutOf($: EngineInterface): Promise<BranchCheckout | null> {
  return read($, branchCheckout)
}

/** A ticket's brief with the repository's instructions, as of the last fetch. */
export async function briefOf($: EngineInterface, t: Ticket): Promise<string> {
  const held = await read($, attachments)
  return brief(t, await read($, tickets), await read($, instructions), held.ticket === t.id ? held.files : [], held.ticket === t.id ? held.memories : [], await servedConfig($), await heldDesign($), await reviewBudgetOf($, t.id), await roundLimit($, t.size, t.id), await rulesOf($, t), await checkoutOf($))
}

/** The review skills' build rules for the brief (TCK-100); none when the skills cannot be read. */
async function rulesOf($: EngineInterface, t: Ticket): Promise<string[]> {
  try {
    return buildRulesLines(t, await findSkills($))
  } catch {
    return []
  }
}

/** Fetches the ticket's attachments (get_ticket) into the mod's state; none when Tick-it cannot say. */
export async function fetchAttachments($: EngineInterface, t: Ticket): Promise<void> {
  const repository = await repositoryHere($)
  const got = repository === undefined ? undefined : await callTickit($, 'get_ticket', { repository, key: t.id, include: ['attachments', 'memories'] }).catch(() => undefined)
  const listed = got?.ok === true ? (got.value.ticket as { attachments?: AttachmentRef[] } | undefined)?.attachments : undefined
  const files = (listed ?? []).map(({ id, name, type }) => ({ id, name, type }))
  const recalled = got?.ok === true ? (got.value.ticket as { memories?: MemoryRef[] } | undefined)?.memories : undefined
  const memories = (recalled ?? []).slice(0, 5).map(({ key, kind, body, status, strength }) => ({ key, kind, body, status, strength }))
  await update($, attachments, () => ({ ticket: t.id, files, memories }))
}

/** The brief of a ticket just taken: the instructions are fetched afresh first. */
export async function freshBriefOf($: EngineInterface, t: Ticket): Promise<string> {
  return (await Promise.all([fetchInstructions($), fetchAttachments($, t), fetchModConfig($, t.id)]), briefOf($, t))
}
