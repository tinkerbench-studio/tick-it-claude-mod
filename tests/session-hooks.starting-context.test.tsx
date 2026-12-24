import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { PRINCIPAL_ONLY, STARTED, engine, finishTurn, reports, start, typed } from './helpers'
import type { Net } from './helpers'

// TCM-199: the session's first model call's input, cache write and cache read tokens go to Tick-it with report_session, once.
type Ctx = Parameters<Parameters<typeof test>[1]>[0]

const setUp = async ($: Ctx, on: On, net: Net = {}, stored: Record<string, unknown> = {}) => {
  // The heartbeat's timer never fires here.
  on('clock.every', () => new Promise<never>(() => undefined))
  const usage: { next: [number, number, number] } = { next: [3, 20_000, 5_000] }
  on('turn.step', async function* (_$, e) {
    const [input_tokens, cache_creation_input_tokens, cache_read_input_tokens] = usage.next
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn' as never, usage: { model: e.model, input_tokens, output_tokens: 700, cache_creation_input_tokens, cache_read_input_tokens } }
  })
  const kept = new Map<string, unknown>(Object.entries(stored))
  const seen = engine(on, { lines: 10, kept }, true, PRINCIPAL_ONLY, net)
  await start($)
  await $.prompt.submit(typed(STARTED))
  return { seen, usage }
}
const step = async ($: Ctx, index = 0, agentId?: string) => {
  const stream = $.turn.step({ turnId: 'turn-1', index, model: 'claude-opus-5-5', messageCount: 1, ...(agentId === undefined ? {} : { agentId }) })
  for await (const _chunk of stream) void _chunk
}
/** A turn that wrote, ending past the reports' throttle, so it reports working. */
const endTurn = async ($: Ctx, seen: ReturnType<typeof engine>, answer: string) => {
  await $.tool.call({ tool: 'Write', tool_use_id: `tu-${answer}`, file_path: '/repo/a.ts', content: 'a' } as never)
  seen.advance(10 * 60_000)
  const end = finishTurn(undefined, answer)
  await $.turn.start({ turnId: end.turnId, text: 'go' })
  await $.turn.complete(end)
}
/** The figure each report_session call carried, in the order sent. */
const sizes = (seen: ReturnType<typeof engine>) => reports(seen).map(r => r.startingContextTokens)

test('the first report after the first model call carries its input, cache write and cache read tokens together', async ($, on) => {
  const { seen } = await setUp($, on)
  // Nothing is known before the first call: the report that takes the ticket carries no figure.
  expect(sizes(seen)).toEqual([undefined])
  await step($)
  await endTurn($, seen, 'Built it.')
  expect(sizes(seen)).toEqual([undefined, 25_003])
})

test('it is sent once, and it is the first main-loop call’s size, not a later or a subagent’s', async ($, on) => {
  const { seen, usage } = await setUp($, on)
  usage.next = [1, 1, 1]
  await step($, 0, 'agent-9')
  usage.next = [3, 20_000, 5_000]
  await step($)
  usage.next = [9, 90_000, 9_000]
  await step($, 1)
  await endTurn($, seen, 'Built it.')
  await endTurn($, seen, 'Built more of it.')
  expect(sizes(seen).length).toBeGreaterThan(2)
  expect(sizes(seen).filter(n => n !== undefined)).toEqual([25_003])
})

test('a report refused because of the field is sent again without it, and the field is not tried again', async ($, on) => {
  const { seen } = await setUp($, on, { startingContextRefusal: 'MCP error -32602: Invalid arguments for tool report_session: startingContextTokens' })
  await step($)
  await endTurn($, seen, 'Built it.')
  const [, refused, again] = reports(seen)
  expect(refused?.startingContextTokens).toBe(25_003)
  const { startingContextTokens: _field, ...without } = refused ?? {}
  expect(again).toEqual(without)
  await endTurn($, seen, 'Built more of it.')
  expect(sizes(seen).filter(n => n !== undefined)).toEqual([25_003])
})

test('a report refused for another reason is not sent again without the field, and the next one carries it', async ($, on) => {
  const net: Net = {}
  const { seen } = await setUp($, on, net)
  await step($)
  net.reportFails = 1
  await endTurn($, seen, 'Built it.')
  expect(sizes(seen)).toEqual([undefined, 25_003])
  await endTurn($, seen, 'Built more of it.')
  expect(sizes(seen)[2]).toBe(25_003)
})

test('a stop kept for an earlier Tick-it session does not carry this Claude session’s figure', async ($, on) => {
  const net: Net = { reportUnreachable: 99 }
  const args = { repository: 'acme/web-app', session: 's_earlier1234', status: 'stopped', summary: 'Ran out.' }
  const { seen } = await setUp($, on, net, { 'unsent-stops': [{ repository: 'acme/web-app', session: 's_earlier1234', args }] })
  await step($)
  net.reportUnreachable = 0
  await endTurn($, seen, 'Built it.')
  const earlier = reports(seen).filter(r => r.session === 's_earlier1234')
  expect(earlier.length).toBeGreaterThan(0)
  expect(earlier.map(r => r.startingContextTokens).filter(n => n !== undefined)).toEqual([])
  expect(sizes(seen).filter(n => n !== undefined)).toEqual([25_003])
})

test('a report made while the one carrying the figure is still on its way does not carry it too', async ($, on) => {
  let release = () => undefined as void
  let held = false
  const net: Net = {
    during: (_tool, args) => {
      if (args.startingContextTokens === undefined || held) return undefined
      held = true
      return new Promise<void>(resolve => (release = resolve))
    },
  }
  const { seen } = await setUp($, on, net)
  await step($)
  const first = endTurn($, seen, 'Built it.')
  while (!held) await Promise.resolve()
  await endTurn($, seen, 'Built more of it.')
  release()
  await first
  expect(sizes(seen).filter(n => n !== undefined)).toEqual([25_003])
  expect(reports(seen).length).toBeGreaterThan(2)
})

test('two reports made at once carry the figure once', async ($, on) => {
  // Each read of the started session takes a while, so the two reports overlap where they decide who carries the figure.
  let slow = false
  on('state.get', async (_$, e, next) => {
    if (slow && JSON.stringify(e).includes('"started"')) for (let i = 0; i < 2000; i++) await null
    return next(e)
  })
  const { seen } = await setUp($, on)
  await step($)
  slow = true
  await Promise.all([endTurn($, seen, 'Built it.'), endTurn($, seen, 'Built more of it.')])
  expect(reports(seen).length).toBeGreaterThan(2)
  expect(sizes(seen).filter(n => n !== undefined)).toEqual([25_003])
})
