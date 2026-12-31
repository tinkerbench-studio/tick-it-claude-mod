import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { PANE, PRINCIPAL_ONLY, RUN, SKILLS, STARTED, engine, finishTurn, start, typed } from './helpers'

test('a main-loop turn on a taken ticket is recorded as a build turn, priced like the reviews', async ($, on) => {
  const seen = engine(on, { lines: 0 })
  await start($)
  await $.turn.complete(finishTurn(undefined, 'No ticket yet.'))
  expect(seen.recorded).toEqual([])
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.turn.complete(finishTurn(undefined, 'Wrote the session step.'))
  expect(seen.recorded.flatMap(c => c.args.runs)).toEqual([
    {
      place: 'local',
      agentId: 'turn-turn-main-23',
      ticket: 'TCK-143',
      kind: 'build',
      model: 'claude-opus-5-5',
      status: 'done',
      durationMs: 95_000,
      startedAt: expect.any(Number),
      usage: { input: 20_000, output: 4_000, cacheRead: 100_000, cacheWrite: 10_000 },
      costUsd: 0.23,
    },
  ])
})

test('a main-loop turn fixing a review round is recorded as a fix turn of that round', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, { '.tick-it/skills/principal/SKILL.md': SKILLS['.tick-it/skills/principal/SKILL.md'] ?? '' })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: a.ts:1 wrong'))
  await $.turn.complete(finishTurn(undefined, 'Fixed it.'))
  const runs = seen.recorded.flatMap(c => c.args.runs)
  expect(runs.map(r => [r.kind ?? 'review', r.ticket, r.round])).toEqual([
    ['review', 'TCK-143', 1],
    ['fix', 'TCK-143', 1],
  ])
  // A fix says when it began, on this machine's clock like the reviews, so Tick-it can tell a fix no review has seen.
  expect(typeof runs.find(r => r.kind === 'fix')?.startedAt).toBe('number')
})

// TCM-227: each request is priced by its own size. claude-haiku-5-5 costs five times more over 100,000 prompt tokens (input, cache reads and writes).
type Ctx = Parameters<Parameters<typeof test>[1]>[0]
const HAIKU = 'claude-haiku-5-5'

type Tokens = { input: number; output: number; cacheRead: number; cacheWrite: number }
/** Exactly 100,000 prompt tokens: $0.002625 at the lower prices. */
const AT_LIMIT: Tokens = { input: 1_000, output: 1_000, cacheRead: 90_000, cacheWrite: 9_000 }
/** One more: $0.0131255 at the higher ones. */
const OVER_LIMIT: Tokens = { ...AT_LIMIT, input: 1_001 }
const AT_COST = 0.002625
const OVER_COST = 0.0131255
/** A cost without the last places floating-point adding leaves. */
const exact = (usd: number | undefined) => (usd === undefined ? undefined : Math.round(usd * 1e10) / 1e10)

/** The engine's requests: each turn.step answers with the usage set for it. */
const requests = (on: On) => {
  let next: Tokens = AT_LIMIT
  let model = HAIKU
  on('turn.step', async function* (_$, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn' as never, usage: { model, input_tokens: next.input, output_tokens: next.output, cache_read_input_tokens: next.cacheRead, cache_creation_input_tokens: next.cacheWrite } }
  })
  return async ($: Ctx, turnId: string, tokens: Tokens, agentId?: string, answeredBy = HAIKU) => {
    next = tokens
    model = answeredBy
    const stream = $.turn.step({ turnId, index: 0, model: answeredBy, messageCount: 1, ...(agentId === undefined ? {} : { agentId }) })
    for await (const _chunk of stream) void _chunk
  }
}
/** A turn's end carrying its requests' tokens added up, as the engine gives it. */
const ending = (agentId: string | undefined, answer: string, of: Tokens[], model = HAIKU) => {
  const sum = (key: keyof Tokens) => of.reduce((total, t) => total + t[key], 0)
  return { ...finishTurn(agentId, answer), usage: { model, input_tokens: sum('input'), output_tokens: sum('output'), cache_read_input_tokens: sum('cacheRead'), cache_creation_input_tokens: sum('cacheWrite') } }
}
const taken = async ($: Ctx, on: On) => {
  const request = requests(on)
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL_ONLY)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  return { seen, request }
}
/** The costs of the runs recorded, by kind, in the order sent. */
const costs = (seen: ReturnType<typeof engine>, kind: string) => seen.recorded.flatMap(c => c.args.runs).filter(r => (r.kind ?? 'review') === kind).map(r => r.costUsd as number)

/** The stewarding pane's section, which says the unattended spend. */
const spendLine = async ($: Ctx) => {
  const pane = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  // The pane's lines are read asynchronously: look again until the section has the line.
  let text = ''
  for (let tries = 0; tries < 40 && !text.includes('unattended spend'); tries++) {
    text = (await pane.find({ key: 'steward' }))?.text ?? ''
    if (!text.includes('unattended spend')) await new Promise(resolve => setTimeout(resolve, 25))
  }
  await pane.unmount()
  return text
}

for (const [name, tokens, cost] of [
  ['of exactly 100,000 prompt tokens is priced at the lower prices', AT_LIMIT, AT_COST],
  ['over 100,000 prompt tokens is priced at the higher prices', OVER_LIMIT, OVER_COST],
] as const) {
  test(`a claude-haiku-5-5 request ${name}`, async ($, on) => {
    const { seen, request } = await taken($, on)
    const end = ending(undefined, 'Built it.', [tokens])
    await request($, end.turnId, tokens)
    await $.turn.complete(end)
    expect(costs(seen, 'build')).toHaveLength(1)
    expect(exact(costs(seen, 'build')[0])).toBe(cost)
  })
}

test('a turn mixing small and large requests costs each at its own size and model, and the next turn starts from nothing', async ($, on) => {
  const { seen, request } = await taken($, on)
  const mixed = ending(undefined, 'Built it.', [AT_LIMIT, OVER_LIMIT, AT_LIMIT], 'claude-sonnet-5-5')
  await request($, mixed.turnId, AT_LIMIT)
  await request($, mixed.turnId, OVER_LIMIT)
  // Sonnet 5.5, which has no long-prompt price: 1K x $2 + 1K x $10 + 90K x $0.20 + 9K x $2.50 = $0.0525.
  await request($, mixed.turnId, AT_LIMIT, undefined, 'claude-sonnet-5-5')
  await $.turn.complete(mixed)
  // The same turn id again, so anything kept of the first turn would show.
  const after = ending(undefined, 'Built on.', [AT_LIMIT])
  expect(after.turnId).toBe(mixed.turnId)
  await request($, after.turnId, AT_LIMIT)
  await $.turn.complete(after)
  const [first, second] = costs(seen, 'build')
  expect(exact(first)).toBe(exact(AT_COST + OVER_COST + 0.0525))
  expect(exact(second)).toBe(AT_COST)
})

test('a turn with no request seen is priced from its summed tokens at the lower prices', async ($, on) => {
  const { seen } = await taken($, on)
  await $.turn.complete(ending(undefined, 'Built it.', [OVER_LIMIT, OVER_LIMIT]))
  // 2,002 x $0.10 + 2K x $0.50 + 180K x $0.01 + 18K x $0.125 per million.
  expect(exact(costs(seen, 'build')[0])).toBe(0.0052502)
})

test('a turn with a request whose model has no price records no cost', async ($, on) => {
  const { seen, request } = await taken($, on)
  const end = ending(undefined, 'Built it.', [AT_LIMIT, AT_LIMIT])
  await request($, end.turnId, AT_LIMIT, undefined, 'some-other-model')
  await request($, end.turnId, AT_LIMIT)
  await $.turn.complete(end)
  expect(seen.recorded.flatMap(c => c.args.runs)).toHaveLength(1)
  expect(costs(seen, 'build')).toEqual([undefined])
})

test('a review run adds up the requests of every turn it took, a waiting one included', async ($, on) => {
  const { seen, request } = await taken($, on)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  // The reviewer runs a command in the background and is woken: its first turn is not its report.
  seen.waiting = ['agent-1']
  const waiting = ending('agent-1', 'Waiting.', [OVER_LIMIT])
  await request($, waiting.turnId, OVER_LIMIT, 'agent-1')
  await $.turn.complete(waiting)
  seen.waiting = []
  const report = ending('agent-1', 'VERDICT: clean', [AT_LIMIT, OVER_LIMIT])
  await request($, report.turnId, AT_LIMIT, 'agent-1')
  // Another loop's request in between is not the reviewer's.
  await request($, report.turnId, OVER_LIMIT, 'agent-9')
  await request($, report.turnId, OVER_LIMIT, 'agent-1')
  await $.turn.complete(report)
  expect(costs(seen, 'review')).toHaveLength(1)
  expect(exact(costs(seen, 'review')[0])).toBe(exact(AT_COST + 2 * OVER_COST))
})

test('the unattended session spend adds up each request at its own size', async ($, on) => {
  const request = requests(on)
  engine(on, { lines: 10 }, true, PRINCIPAL_ONLY)
  await start($)
  await $.prompt.submit(typed(STARTED.replace('TCK-151', 'TCK-143')))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  // $0.50 at the lower prices and $2.60 at the higher: all lower would give $1.02, all higher $5.10.
  const small: Tokens = { input: 0, output: 1_000_000, cacheRead: 0, cacheWrite: 0 }
  const large: Tokens = { ...small, input: 200_000 }
  const end = ending(undefined, 'Spent.', [small, large])
  await request($, end.turnId, small)
  await request($, end.turnId, large)
  await $.turn.complete(end)
  expect(await spendLine($)).toContain('unattended spend $3.10/')
})

test('the unattended session spend adds up a review run’s requests, a waiting turn’s included', async ($, on) => {
  const request = requests(on)
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL_ONLY)
  await start($)
  await $.prompt.submit(typed(STARTED.replace('TCK-151', 'TCK-143')))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  const small: Tokens = { input: 0, output: 1_000_000, cacheRead: 0, cacheWrite: 0 }
  const large: Tokens = { ...small, input: 200_000 }
  // The waiting turn is one request at the higher prices, $0.60 ($0.12 at the lower); the report's two are $3.10 ($1.02 both at the lower).
  const short: Tokens = { ...large, output: 200_000 }
  seen.waiting = ['agent-1']
  const waiting = ending('agent-1', 'Waiting.', [short])
  await request($, waiting.turnId, short, 'agent-1')
  await $.turn.complete(waiting)
  seen.waiting = []
  const report = ending('agent-1', 'BLOCKING: a.ts:1 wrong', [small, large])
  await request($, report.turnId, small, 'agent-1')
  await request($, report.turnId, large, 'agent-1')
  await $.turn.complete(report)
  expect(await spendLine($)).toContain('unattended spend $3.70/')
})
