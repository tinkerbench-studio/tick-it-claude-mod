import { atom, read } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import { log, sessionFiles } from './log'
import { FILE_TYPES, MAX_ATTACH_BYTES } from './state'
import { callTickit, checkoutBeside, originHere, repositoryHere, sameRepository } from './tickit'

// Declared in this file: the engine reads an atom only where it is written.
const takenIn = atom({ plugin: 'tick-it', key: 'takenIn' } as const, null as { ticket: string; repository: string; local?: string } | null)
const startedSession = atom({ plugin: 'tick-it', key: 'started' } as const, null)
const current = atom({ plugin: 'tick-it', key: 'current' } as const, null)
const steward = atom({ plugin: 'tick-it', key: 'steward' } as const, null)

/** A file as add_attachment takes it: its bytes in base64, its size and its type by extension; or why it cannot go. Shared with /tick-it attach. */
export async function fileToAttach($: EngineInterface, path: string): Promise<{ content: string; size: number; name: string; type: string } | { why: string }> {
  let content: string
  try {
    content = (await $.fs.read(path, { as: 'bytes' })).base64
  } catch (error) {
    return { why: error instanceof Error ? error.message : 'it cannot be read' }
  }
  if (content === '') return { why: 'it is empty' }
  const size = Math.floor((content.length * 3) / 4) - (content.endsWith('==') ? 2 : content.endsWith('=') ? 1 : 0)
  if (size > MAX_ATTACH_BYTES) return { why: 'it is over 3 MB' }
  const name = path.split(/[/\\]/).pop() ?? path
  return { content, size, name, type: FILE_TYPES[name.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream' }
}

/** The repository the ticket belongs to, wherever the shell is now (a finished stewarding no longer holds it for repositoryHere). */
export async function repositoryOfTicket($: EngineInterface, ticket: string): Promise<string | undefined> {
  const held = await read($, takenIn)
  if (held?.ticket === ticket) return held.repository
  const started = await read($, startedSession)
  return started?.ticket === ticket ? started.repository : repositoryHere($)
}

/** Whether `steward.<key>` is true in .tick-it/config.json of the ticket's checkout (not of its base branch). Off when there is no checkout, no file, or it is not JSON. */
export async function stewardSetting($: EngineInterface, repository: string, key: 'uploadReports' | 'quiet' | 'fixHelper'): Promise<boolean> {
  try {
    const top = (await $.process.run(['git', 'rev-parse', '--show-toplevel'])).stdout.trim()
    const root = sameRepository(await originHere($), repository) ? top : ((await checkoutBeside($, repository)) ?? (await read($, takenIn))?.local)
    if (root === undefined || root === '') return false
    const config = JSON.parse(await $.fs.read(`${root}/.tick-it/config.json`)) as { steward?: Record<string, unknown> } | null
    return config?.steward?.[key] === true
  } catch {
    return false
  }
}

/** Why something failed, without the home folder (it names the user): the audit file it is logged to may be uploaded. */
async function whyOf($: EngineInterface, why: string): Promise<string> {
  const home = await $.env.get('HOME').catch(() => undefined)
  return home ? why.replaceAll(home, '~') : why
}

async function failed($: EngineInterface, ticket: string, file: string, why: string): Promise<void> {
  await log($, 'warn', 'upload-failed', { ticket, file }, { quoted: { why: await whyOf($, why) } })
}

type Listed = { id: string; name: string; size: number; linked?: boolean }

/** A short mark of some content (FNV-1a), in an attachment's name: the ticket's list gives a name and a size, not what a file holds. */
export function markOf(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193)
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/**
 * The name a file goes under, and which copies on the ticket it replaces. A report is marked by its content and replaces none. The audit file is
 * marked by its last line, and replaces a copy whose last line it still holds: an earlier state of the same file. A copy it does not hold (a file
 * started again, or trimmed past it) stays.
 */
function named(name: string, content: string): { name: string; replaces: (other: string) => boolean } {
  const dot = name.lastIndexOf('.')
  const [stem, ext] = [name.slice(0, dot), name.slice(dot)]
  if (ext !== '.jsonl') return { name: `${stem}.${markOf(content)}${ext}`, replaces: () => false }
  const lines = atob(content).split('\n').filter(l => l !== '')
  const held = new Set(lines.map(l => `${stem}.${markOf(l)}${ext}`))
  return { name: `${stem}.${markOf(lines.at(-1) ?? '')}${ext}`, replaces: other => held.has(other) }
}

/**
 * Attaches the session's audit file and the ticket's saved reports to the ticket. The ticket's own list says what is there already, so an ending
 * that comes again (in this process or a later one) adds nothing that is unchanged, and a newer audit file replaces the copy it carries on from.
 */
async function upload($: EngineInterface, ticket: string): Promise<void> {
  const repository = await repositoryOfTicket($, ticket)
  if (repository === undefined || !(await stewardSetting($, repository, 'uploadReports'))) return
  const session = await $.session.id()
  const files = await sessionFiles($, repository, ticket)
  if (files.length === 0) return
  const got = await callTickit($, 'list_attachments', { repository, ticket }, { aside: true })
  if (!got.ok || !Array.isArray(got.value.attachments)) return failed($, ticket, 'all', got.ok ? 'list_attachments answered no list' : got.why)
  const there = (got.value.attachments as Listed[]).filter(a => a.linked !== true)
  for (const path of files) {
    // A report is named by ticket, round and skill, which another session's can repeat: the session id keeps them apart.
    const base = path.split(/[/\\]/).pop() ?? path
    const plain = base === `${session}.jsonl` ? base : `${session}-${base}`
    const file = await fileToAttach($, path)
    if ('why' in file) {
      await failed($, ticket, plain, file.why)
      continue
    }
    const { name, replaces } = named(plain, file.content)
    const copies = there.filter(a => a.name === name || replaces(a.name))
    let keep = copies.find(a => a.name === name)?.id
    if (keep === undefined) {
      const sent = await callTickit($, 'add_attachment', { repository, ticket, name, type: file.type, content: file.content }, { aside: true })
      // The older copy stays when the new one did not get there.
      if (!sent.ok) {
        await failed($, ticket, name, sent.why)
        continue
      }
      keep = (sent.value.attachment as { id?: string } | undefined)?.id
      await log($, 'debug', 'uploaded', { ticket, file: name })
    }
    for (const old of copies.filter(a => a.id !== keep)) {
      const gone = await callTickit($, 'remove_attachment', { repository, id: old.id }, { aside: true })
      if (!gone.ok) await failed($, ticket, name, gone.why)
    }
  }
}

/** The upload under way, and the tickets that ended while it ran. One runs at a time, so two endings never both add the same file. */
let running: Promise<void> | undefined
const waiting = new Set<string>()

/**
 * Stewarding or the session ended for this ticket: upload what the repository opted in to. Never throws: an upload is no part of the session's
 * outcome. A call that comes while one runs is taken up by that one and returns at once, so a call made from inside an upload cannot wait on itself.
 */
export async function uploadReports($: EngineInterface, ticket: string): Promise<void> {
  waiting.add(ticket)
  if (running !== undefined) return
  running = (async () => {
    for (const next of waiting) {
      waiting.delete(next)
      await upload($, next).catch(error => failed($, next, 'all', error instanceof Error ? error.message : String(error)))
    }
  })()
  try {
    await running
  } finally {
    running = undefined
  }
}

/** The session is ending: the ticket in hand, or the last one stewarded or taken, and whatever upload is still under way. */
export async function uploadAtEnd($: EngineInterface): Promise<void> {
  await running
  const ticket = (await read($, current))?.id ?? (await read($, steward))?.ticket ?? (await read($, takenIn))?.ticket ?? (await read($, startedSession))?.ticket
  if (ticket !== undefined) await uploadReports($, ticket)
}
