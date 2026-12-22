import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'
import { COPIES_SCRIPT } from './copies-check'
import { runThere } from './tickit'

/** What the mod itself ran before the move to review and found clean, per ticket: the command and the head it ran on. A check that failed, could not run or was absent has no entry. */
type Check = { head: string; command: string }
type Kept = { ticket: string; copies?: Check; pictures?: Check }
const kept = atom({ plugin: 'tick-it', key: 'preChecks' } as const, null as Kept | null)

/** The one place the pre-review line is worded: the reviewer is told a check passed on this head and is not to run it again. */
export const preReviewLine = (command: string, head: string): string => `Pre-review check (${command}) passed on ${head}: do not run it again.`

/** The copies:check command as the reviewer would run it. */
export const COPIES_COMMAND = `npm run ${COPIES_SCRIPT}`

async function headOf($: EngineInterface): Promise<string | undefined> {
  return (await runThere($, ['git', 'rev-parse', 'HEAD']).catch(() => undefined))?.stdout.trim() || undefined
}

/** Keeps one check the mod just ran for the ticket, on the current head: `passed` true only when it ran clean (copies:check; the design.requiredPictures command with nothing missing), else the entry is forgotten. Never marks a check the mod did not run. */
async function keep($: EngineInterface, ticket: string, name: 'copies' | 'pictures', command: string | undefined): Promise<void> {
  const head = await headOf($)
  await update($, kept, old => {
    const base: Kept = old?.ticket === ticket ? { ...old } : { ticket }
    delete base[name]
    if (command !== undefined && head !== undefined) base[name] = { head, command }
    return base
  })
}

export async function keepCopies($: EngineInterface, ticket: string, passed: boolean): Promise<void> {
  await keep($, ticket, 'copies', passed ? COPIES_COMMAND : undefined)
}

export async function keepPictures($: EngineInterface, ticket: string, command: string | undefined): Promise<void> {
  await keep($, ticket, 'pictures', command)
}

/** The prompt line for each check the mod ran clean on exactly `head`, for `ticket`. */
export async function preReviewLines($: EngineInterface, ticket: string, head: string | undefined): Promise<string[]> {
  const k = await read($, kept)
  if (head === undefined || k === null || k.ticket !== ticket) return []
  return [...(k.copies?.head === head ? [preReviewLine(k.copies.command, head)] : []), ...(k.pictures?.head === head ? [preReviewLine(k.pictures.command, head)] : [])]
}
