import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import { repositoryHere } from './tickit'

/** Most to least urgent: a level logs itself and every level before it. */
export const LEVELS = ['error', 'warn', 'info', 'debug'] as const
export type Level = (typeof LEVELS)[number]
/** What logs when TICK_IT_LOG is unset or not a level: errors and warnings only. */
export const DEFAULT_LEVEL: Level = 'warn'
/** The one setting: the level, as an environment variable. */
export const LEVEL_VAR = 'TICK_IT_LOG'
/** When set, each line the level allows is also written there, as plain text (the audit file below is always written). */
export const FILE_VAR = 'TICK_IT_LOG_FILE'
/** The text file keeps this many of the newest lines. */
export const KEEP_LINES = 1000
/** The audit trail: `~/.claude/tick-it/audit/<owner>__<name>/<claude-session-id>.jsonl`, one JSON entry per line. */
export const AUDIT_DIR = '.claude/tick-it/audit'
/** A session file keeps its newest entries; the engine writes whole files, so this also bounds each write. */
export const KEEP_ENTRIES = 2000
/** A repository folder keeps its newest session files. */
export const KEEP_SESSIONS = 20

export const levelOf = (value: unknown): Level => LEVELS.find(l => l === (typeof value === 'string' ? value.trim().toLowerCase() : value)) ?? DEFAULT_LEVEL

/** Only ids, states and reasons are logged: a field that is not a short token (a title, comment, path or file's text has spaces or is long) is replaced, never written. */
const SAFE = /^[A-Za-z0-9_.:#/,-]{1,100}$/
/** A value shaped like a credential (a GitHub, API or Slack token, an AWS key id, a JWT) is never written, short token or not. */
const SHAPE = 'gh[pousr]_|github_pat_|sk-|xox[abprs]-|AKIA|eyJ'
const TOKEN = new RegExp(`^(?:${SHAPE})`)
/** For a saved report, the same shapes (and a temporary AWS key id) anywhere a word starts one (`KEY=ghp_...`, `%3Dghp_...`, a written `\n`): it covers every word `quote` replaces. */
const TOKEN_IN_WORD = new RegExp(`(?:^|[^A-Za-z0-9]|\\\\[nrt]|%[0-9A-Fa-f]{2})(?:${SHAPE}|ASIA)`)
/** Secrets a report may quote that no word shape shows: a private key block (to its end, or the text's), a bearer value and a password in a URL. */
const KEY_BLOCK = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g
const BEARER = /(\bBearer\s+)[A-Za-z0-9._~+/=-]{16,}/g
const URL_PASSWORD = /(\/\/[^\s/:@]+:)[^\s/@]+@/g
export const cleanField = (value: unknown): string | number | boolean =>
  typeof value === 'number' || typeof value === 'boolean' ? value : typeof value === 'string' && SAFE.test(value) && !TOKEN.test(value) ? value : '<omitted>'

/** One line: `<time> <level> <event> key=value ...`, where the values are ids, states and reasons (never tokens, ticket text, file contents or environment values: callers pass none, and cleanField drops what is not a short token). */
export const lineOf = (at: number, level: Level, event: string, fields: Record<string, unknown>): string =>
  [new Date(at).toISOString(), level, event, ...Object.entries(fields).map(([k, v]) => `${k}=${cleanField(v)}`)].join(' ')

/** The session Tick-it started this one as (declared here: the engine reads an atom only where it is written). */
const startedSession = atom({ plugin: 'tick-it', key: 'started' } as const, null)

/** One audit entry as the file holds it: a line of JSON. */
export type AuditEntry = { at: string; seq: number; level: Level; event: string; ticket?: string | number | boolean; tickitSession?: string | number | boolean; cause?: number; why: Record<string, string | number | boolean> }

/** What a caller may add: `cause`, the seq of the entry that led to this one, and `detail`, an entry written only at TICK_IT_LOG=debug, and `auditOnly`, an entry that gets no TICK_IT_LOG_FILE line. */
export type LogOptions = { cause?: number; detail?: boolean; auditOnly?: boolean; quoted?: Record<string, string> }

/** Words of a reviewer's answer kept in an audit entry (`quoted`): at most this many characters, control characters flattened, and a word shaped like a credential replaced. */
export const QUOTE_LIMIT = 300
export const quote = (text: string): string =>
  text
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .map(word => (TOKEN.test(word.replace(/^[^A-Za-z0-9]+/, '')) ? '<omitted>' : word))
    .join(' ')
    .slice(-QUOTE_LIMIT)

/** A reviewer's answer as its report file holds it: whole, spacing and lines kept, what is shaped like a credential replaced. */
export const redact = (text: string): string =>
  text
    .replace(KEY_BLOCK, '<omitted>')
    .replace(BEARER, '$1<omitted>')
    .replace(URL_PASSWORD, '$1<omitted>@')
    .replace(/\S+/g, word => (TOKEN_IN_WORD.test(word) ? '<omitted>' : word))

export const parse = (text: string): AuditEntry[] =>
  text.split('\n').flatMap(line => {
    try {
      const entry: unknown = JSON.parse(line)
      return typeof entry === 'object' && entry !== null && typeof (entry as AuditEntry).seq === 'number' ? [entry as AuditEntry] : []
    } catch {
      return [] // A corrupt line is skipped, never the whole file.
    }
  })

/** Audit writes run one at a time: each reads the whole file and writes it back, so two at once (three Tick-it calls made together) would lose an entry or repeat a seq. */
let writing: Promise<unknown> = Promise.resolve()

/** The last file this mod wrote: its text, its entry lines and its highest seq. A write whose file still reads as that text adds one line to it instead of parsing and stringifying every entry again (a session logs on every Tick-it call). */
let written: { file: string; text: string; lines: string[]; seq: number } | undefined

/** This session's audit folder (the repository's) and file; undefined with no home folder or no session id. */
export async function auditPlace($: EngineInterface, of?: string): Promise<{ dir: string; file: string } | undefined> {
  const home = await $.env.get('HOME')
  const session = await $.session.id()
  if (!home || !session) return undefined
  const repository = of ?? (await repositoryHere($)) ?? 'no-repository'
  const dir = `${home}/${AUDIT_DIR}/${repository.toLowerCase().replace('/', '__')}`
  return { dir, file: `${dir}/${cleanField(session) === '<omitted>' ? 'session' : session}.jsonl` }
}

/** Where a session's report files are: the folder beside its audit file, named as the file is without `.jsonl`. */
const reportsOf = (file: string): string => file.replace(/\.jsonl$/, '')

/** The paths of this session's audit file in the repository's folder and of the reports saved for the ticket beside it; only those that exist. */
export async function sessionFiles($: EngineInterface, repository: string, ticket: string): Promise<string[]> {
  const where = await auditPlace($, repository)
  if (where === undefined) return []
  const folder = reportsOf(where.file)
  const reports = (await $.fs.list(folder).catch(() => [])).filter(f => f.kind === 'file' && f.name.startsWith(`${ticket}-r`) && f.name.endsWith('.md'))
  return [...((await $.fs.exists(where.file)) ? [where.file] : []), ...reports.map(f => `${folder}/${f.name}`).sort()]
}

/**
 * Saves a reviewer's whole answer (redacted) as `<ticket>-r<round>-<skill>.md` in the session's report folder; a second run of the reviewer in the round gets `-2`, then `-3`.
 * The audit entry holds the path, relative to the audit folder; the file's full path is answered. Never throws: a report that cannot be written is logged, and answers undefined.
 */
export async function saveReport($: EngineInterface, run: { ticket: string; round: number; skill: string }, answer: string): Promise<string | undefined> {
  const fields = { ticket: run.ticket, round: run.round, skill: run.skill }
  // In the queue of the audit writes: two reports saved at once would else pick the same name.
  const turn = writing.then(async () => {
    const where = await auditPlace($)
    if (where === undefined) throw new Error('no-home-or-session')
    const folder = reportsOf(where.file)
    const name = `${run.ticket}-r${run.round}-${run.skill}`.replace(/[^A-Za-z0-9_.-]/g, '_')
    let path = `${folder}/${name}.md`
    for (let n = 2; await $.fs.exists(path); n++) path = `${folder}/${name}-${n}.md`
    await $.fs.write(path, redact(answer))
    return { path, within: path.slice(where.dir.length + 1) }
  })
  writing = turn.catch(() => undefined)
  try {
    const saved = await turn
    await log($, 'debug', 'report-saved', fields, { quoted: { report: saved.within } })
    return saved.path
  } catch (error) {
    // A file-system error names the file: the home folder (the user name) stays out of the entry, which may be attached to a ticket.
    const home = await $.env.get('HOME').catch(() => undefined)
    const message = error instanceof Error ? error.message : String(error)
    await log($, 'warn', 'report-not-saved', fields, { quoted: { error: home ? message.replaceAll(home, '~') : message } })
    return undefined
  }
}

/** Appends one entry to the session's audit file, keeping its newest entries and the repository's newest session files. Answers the entry's seq. */
function audit($: EngineInterface, at: number, level: Level, event: string, fields: Record<string, unknown>, cause: number | undefined, quoted: Record<string, string> = {}): Promise<number> {
  const turn = writing.then(() => append($, at, level, event, fields, cause, quoted))
  writing = turn.catch(() => undefined)
  return turn
}

async function append($: EngineInterface, at: number, level: Level, event: string, fields: Record<string, unknown>, cause: number | undefined, quoted: Record<string, string>): Promise<number> {
  const where = await auditPlace($)
  if (where === undefined) return 0
  const { dir, file } = where
  const held = await read($, startedSession)
  const { ticket, ...rest } = fields
  const existed = await $.fs.exists(file)
  const text = existed ? await $.fs.read(file) : ''
  let before = written !== undefined && written.file === file && written.text === text ? written : undefined
  if (before === undefined) {
    const seen = parse(text)
    before = { file, text, lines: seen.map(e => JSON.stringify(e)), seq: Math.max(0, ...seen.map(e => e.seq)) }
  }
  const seq = before.seq + 1
  const why = { ...Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, cleanField(v)])), ...Object.fromEntries(Object.entries(quoted).map(([k, v]) => [k, quote(v)])) }
  const top = ticket ?? held?.ticket
  const entry: AuditEntry = { at: new Date(at).toISOString(), seq, level, event: String(cleanField(event)), ...(top === undefined ? {} : { ticket: cleanField(top) }), ...(held?.id === undefined ? {} : { tickitSession: cleanField(held.id) }), ...(cause === undefined ? {} : { cause }), why }
  if (!existed) await prune($, dir)
  const lines = [...before.lines, JSON.stringify(entry)].slice(-KEEP_ENTRIES)
  const next = `${lines.join('\n')}\n`
  await $.fs.write(file, next)
  written = { file, text: next, lines, seq }
  return seq
}

/** A new session's first write: the repository folder keeps its newest session files, so the oldest go, each with its report files. */
async function prune($: EngineInterface, dir: string): Promise<void> {
  const files = (await $.fs.list(dir).catch(() => [])).filter(f => f.kind === 'file' && f.name.endsWith('.jsonl')).sort((a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name))
  for (const old of files.slice(0, Math.max(0, files.length - (KEEP_SESSIONS - 1)))) {
    // Reports go first: one that cannot be removed leaves the audit file, so the next new session tries again.
    const folder = reportsOf(`${dir}/${old.name}`)
    const reports = (await $.fs.list(folder).catch(() => [])).filter(f => f.kind === 'file')
    const gone = await Promise.all(reports.map(f => $.fs.remove(`${folder}/${f.name}`).then(() => true, () => false)))
    if (gone.includes(false)) continue
    // The emptied folder too, where the engine removes one.
    await $.fs.remove(folder).catch(() => undefined)
    await $.fs.remove(`${dir}/${old.name}`)
  }
}

/**
 * Records a decision: one entry in the session's audit file, always (an entry marked `detail` only at TICK_IT_LOG=debug), and, when TICK_IT_LOG_FILE is set, today's plain-text line for a level the setting allows.
 * Answers the entry's seq, counting from 1 in the session, for a later entry's `cause`; 0 when nothing was written. Never throws: a log that cannot be written must not stop the mod.
 */
export async function log($: EngineInterface, level: Level, event: string, fields: Record<string, unknown> = {}, options: LogOptions = {}): Promise<number> {
  let seq = 0
  try {
    const set = levelOf(await $.env.get('TICK_IT_LOG'))
    const at = await $.clock.now()
    if (options.detail !== true || set === 'debug') seq = await audit($, at, level, event, fields, options.cause, options.quoted).catch(() => 0)
    const file = await $.env.get('TICK_IT_LOG_FILE')
    if (file && options.auditOnly !== true && LEVELS.indexOf(level) <= LEVELS.indexOf(set)) {
      // The engine writes whole files: the file's last lines are kept, and this one added.
      const before = (await $.fs.exists(file)) ? (await $.fs.read(file)).split('\n').filter(l => l !== '') : []
      await $.fs.write(file, `${[...before, lineOf(at, level, event, fields)].slice(-KEEP_LINES).join('\n')}\n`)
    }
  } catch {
    // Nothing to tell: the log is how the mod tells.
  }
  return seq
}

/** What a turn end has decided so far (TCK-112): the seq of the latest Tick-it answer (`answer`), the report it sent or skipped and why, and the prompt it submitted or held. */
export type TurnFacts = { answer?: number; report?: string; reportWhy?: string; status?: string; prompt?: string; promptResult?: string }
const turnFacts = atom({ plugin: 'tick-it', key: 'turnFacts' } as const, {} as TurnFacts)

/** Notes a turn end's decision. `soft` keeps what is already noted: a report skipped later does not overwrite one sent. */
export async function noteTurn($: EngineInterface, facts: TurnFacts, soft = false): Promise<void> {
  await update($, turnFacts, v => (soft ? { ...facts, ...v } : { ...v, ...facts })).catch(() => undefined)
}

/** The decisions noted since the last take, which clears them. */
export async function takeTurn($: EngineInterface): Promise<TurnFacts> {
  const facts = await read($, turnFacts)
  await update($, turnFacts, () => ({}))
  return facts
}
