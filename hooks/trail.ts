import type { EngineInterface } from 'claude-code'

import { LEVELS, auditPlace, parse } from './log'
import type { AuditEntry } from './log'
import { attachFile } from './work'

const USAGE = 'Usage: /tick-it log [n] [--ticket <id>] [--event <name>] [--level <level>] [--session <id>] | why | sessions | attach <id> <note>'
const NONE = 'No entry has been written in this session.'
const SHOWN = 20
/** The entries `log why` starts from: a round, a prompt or a stop. */
const DECISION = /^(?:round-|prompt-)|(?:^|-)stop$/
/** `log why` follows at most this many entries of a cause chain. */
const CHAIN = 20

/** One entry as a readable line: `#seq time level event ticket=... key=value ... cause=#n`. */
export const lineOfEntry = (e: AuditEntry): string =>
  [`#${e.seq}`, e.at, e.level, e.event, ...(e.ticket === undefined ? [] : [`ticket=${e.ticket}`]), ...Object.entries(e.why).map(([k, v]) => `${k}=${v}`), ...(e.cause === undefined ? [] : [`cause=#${e.cause}`])].join(' ')

/** `/tick-it log ...`: reads the audit trail without opening the file, or attaches this session's file to a ticket. */
export async function logCommand($: EngineInterface, args: string[]): Promise<string> {
  const where = await auditPlace($)
  const [first = ''] = args
  if (first.toLowerCase() === 'attach') {
    if (args.length !== 3) return USAGE
    if (where === undefined || !(await $.fs.exists(where.file))) return NONE
    return attachFile($, (args[1] ?? '').toUpperCase(), args[2] ?? '', where.file)
  }
  if (first.toLowerCase() === 'sessions') return args.length === 1 ? sessions($, where?.dir) : USAGE
  if (first.toLowerCase() === 'why') return args.length === 1 ? why($, where?.file) : USAGE
  return read($, args, where)
}

async function entriesOf($: EngineInterface, file: string | undefined): Promise<AuditEntry[]> {
  return file !== undefined && (await $.fs.exists(file)) ? parse(await $.fs.read(file)) : []
}

async function read($: EngineInterface, args: string[], where: { dir: string; file: string } | undefined): Promise<string> {
  let count = SHOWN
  const want: { ticket?: string; event?: string; level?: string; session?: string } = {}
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? ''
    const flag = /^--(ticket|event|level|session)$/.exec(a)?.[1] as keyof typeof want | undefined
    if (flag !== undefined) {
      const value = args[++i]
      if (value === undefined || value.startsWith('--')) return USAGE
      want[flag] = value
    } else if (i === 0 && /^\d+$/.test(a) && Number(a) > 0) count = Number(a)
    else return USAGE
  }
  if (want.level !== undefined && !(LEVELS as readonly string[]).includes(want.level.toLowerCase())) return USAGE
  let file = where?.file
  if (want.session !== undefined) {
    const known = where === undefined ? [] : (await $.fs.list(where.dir).catch(() => [])).filter(f => f.kind === 'file' && f.name === `${want.session}.jsonl`)
    if (where === undefined || known.length === 0) return `No kept session ${want.session}. /tick-it log sessions lists them.`
    file = `${where.dir}/${want.session}.jsonl`
  }
  const all = await entriesOf($, file)
  if (all.length === 0) return want.session === undefined ? NONE : `Session ${want.session} has no entry.`
  const shown = all.filter(e => (want.ticket === undefined || e.ticket === want.ticket.toUpperCase()) && (want.event === undefined || e.event === want.event) && (want.level === undefined || e.level === want.level.toLowerCase())).slice(-count)
  return shown.length === 0 ? 'No entry matches.' : shown.map(lineOfEntry).join('\n')
}

async function why($: EngineInterface, file: string | undefined): Promise<string> {
  const all = await entriesOf($, file)
  if (all.length === 0) return NONE
  const latest = [...all].reverse().find(e => DECISION.test(e.event))
  if (latest === undefined) return 'No round, prompt or stop entry has been written in this session.'
  const chain = [latest]
  for (let at: AuditEntry | undefined = latest; at?.cause !== undefined && chain.length < CHAIN; ) {
    at = all.find(e => e.seq === at?.cause)
    if (at === undefined) break // Its cause was dropped from the file (the newest entries are kept).
    chain.push(at)
  }
  return [...chain.map(lineOfEntry), ...(latest.cause === undefined ? ['It has no cause: it is the root.'] : [])].join('\n')
}

async function sessions($: EngineInterface, dir: string | undefined): Promise<string> {
  const files = dir === undefined ? [] : (await $.fs.list(dir).catch(() => [])).filter(f => f.kind === 'file' && f.name.endsWith('.jsonl'))
  const rows = []
  for (const f of files) {
    const entries = parse(await $.fs.read(`${dir}/${f.name}`))
    if (entries.length === 0) continue
    const tickets = [...new Set(entries.flatMap(e => (e.ticket === undefined ? [] : [String(e.ticket)])))]
    rows.push({ id: f.name.slice(0, -'.jsonl'.length), tickets, first: entries[0]?.at ?? '', last: entries.at(-1)?.at ?? '', count: entries.length })
  }
  if (rows.length === 0) return NONE
  rows.sort((a, b) => b.last.localeCompare(a.last) || a.id.localeCompare(b.id))
  return rows.map(r => `${r.id}  tickets=${r.tickets.join(',') || 'none'}  first ${r.first}  last ${r.last}  entries ${r.count}`).join('\n')
}
