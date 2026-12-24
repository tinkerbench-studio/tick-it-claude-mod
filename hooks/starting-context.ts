import { atom, read } from 'claude-code'
import type { EngineInterface, TurnUsage } from 'claude-code'
import { startingContextKey } from './state'
import { textOf } from './tickit'

// Declared in this file: the engine reads an atom only where it is written.
const startedSession = atom({ plugin: 'tick-it', key: 'started' } as const, null)

type Kept = { tokens: number; sent?: true }
type Answer = Awaited<ReturnType<EngineInterface['mcp']['call']>>

/** The Claude sessions whose figure is on its way, so two reports at once do not both carry it. */
const sending = new Set<string>()

async function keptOf($: EngineInterface, claudeSession: string): Promise<Kept | undefined> {
  return (await $.store.get(startingContextKey(claudeSession))) as Kept | undefined
}

/** Keeps the size of the Claude session's first model call (TCM-199): input, cache write and cache read tokens together. A later call changes nothing. */
export async function noteStartingContext($: EngineInterface, usage: TurnUsage): Promise<void> {
  const claudeSession = await $.session.id()
  if ((await keptOf($, claudeSession)) !== undefined) return
  const tokens = usage.input_tokens + usage.cache_creation_input_tokens + usage.cache_read_input_tokens
  await $.store.set(startingContextKey(claudeSession), { tokens } satisfies Kept)
}

/**
 * Sends a report_session call with startingContextTokens until Tick-it has taken one: only on a report of the session started here, never on an earlier session's kept stop.
 * A Tick-it that refuses the call because of the field gets the same report without it, and is not sent it again.
 */
export async function sendReport($: EngineInterface, args: Record<string, unknown>, call: (body: Record<string, unknown>) => Promise<Answer>): Promise<Answer> {
  const claudeSession = await $.session.id()
  const started = await read($, startedSession)
  // Nothing is awaited between the check and the claim, so of two reports at once only one goes on to carry the figure.
  if (started?.id !== args.session || sending.has(claudeSession)) return call(args)
  sending.add(claudeSession)
  try {
    const kept = await keptOf($, claudeSession)
    if (kept === undefined || kept.sent === true) return await call(args)
    let answer = await call({ ...args, startingContextTokens: kept.tokens })
    const refused = answer.isError === true && /startingContextTokens/.test(textOf(answer))
    if (refused) answer = await call(args)
    if (refused || answer.isError !== true) await $.store.set(startingContextKey(claudeSession), { ...kept, sent: true } satisfies Kept)
    return answer
  } finally {
    sending.delete(claudeSession)
  }
}
