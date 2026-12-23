import { expect, test } from 'claude-code/testing'
import type { AgentReportReview, AgentReportResult, On } from 'claude-code'

import type { Net } from './helpers'

import { PRINCIPAL, RUN, SKILLS, STARTED, engine, finishTurn, start, typed } from './helpers'

// With steward.quiet, a report of one of the mod's own reviewers is taken, so it starts no turn of the main session (TCK-166).
type Ctx = Parameters<Parameters<typeof test>[1]>[0]

const ON = '{ "steward": { "quiet": true } }'
const HELD = 'Look at the deploy note before you stop.'

/** The engine with two reviewers (principal and security), and auto mode's review of each report as `reviews` says ('cleared' when it says nothing). */
const setUp = async ($: Ctx, on: On, config: string | undefined, reviews: Record<string, AgentReportReview> = {}, net: Net = {}, skills: Record<string, string> = SKILLS) => {
  on('agent.report', (_$, e) => ({ text: e.text, review: reviews[e.agentId] ?? 'cleared' }))
  // What a taken report leaves for later runs at once, after the hook has answered.
  on('clock.after', () => ({ value: undefined }))
  const seen = engine(on, { lines: 10 }, true, { ...skills, ...(config === undefined ? {} : { '.tick-it/config.json': config }) }, net)
  await start($)
  return seen
}
type Seen = ReturnType<typeof engine>

/** TCK-143 built and moved to In review: round 1's reviewers are running. */
const review = async ($: Ctx) => {
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
}
const report = ($: Ctx, agentId: string, more: Record<string, unknown> = {}): Promise<AgentReportResult> =>
  $.agent.report({ agentId, subagentType: 'general-purpose', provider: { kind: 'engine' }, status: 'completed', text: `the report of ${agentId}`, ...more } as never)
/** As the engine does it: the reviewer's turn ends, then its report goes to the main session. */
const answers = async ($: Ctx, agentId: string, answer: string, more: Record<string, unknown> = {}) => {
  await $.turn.complete(finishTurn(agentId, answer))
  return report($, agentId, more)
}
const taken = (r: AgentReportResult) => r.consumed !== undefined
const delivered = (r: AgentReportResult, agentId: string) => {
  expect(r.consumed).toBeUndefined()
  expect(r.text).toBe(`the report of ${agentId}`)
}
/** Lets what a taken report scheduled finish. */
const settled = () => new Promise(resolve => setTimeout(resolve, 100))
const status = (seen: Seen, key = 'TCK-143') => seen.server.find(t => t.key === key)?.status
const CLEAN = 'Checked.\nVERDICT: clean'
const BLOCKED = 'BLOCKING: a.ts:1 wrong\nVERDICT: changes'

test('a quiet round of two reviewers with blocking findings takes both reports and submits one prompt, the fix', async ($, on) => {
  const seen = await setUp($, on, ON)
  await review($)
  expect(seen.spawned).toHaveLength(2)
  expect(taken(await answers($, 'agent-1', BLOCKED))).toBe(true)
  expect(seen.submitted).toEqual([])
  expect(taken(await answers($, 'agent-2', CLEAN))).toBe(true)
  await settled()
  expect(seen.submitted).toHaveLength(1)
  expect(seen.submitted[0]).toContain('Fix each one')
  expect(seen.submitted[0]).toContain('a.ts:1 wrong')
})

test('a quiet clean round takes every report and submits nothing', async ($, on) => {
  const seen = await setUp($, on, ON)
  await review($)
  for (const id of ['agent-1', 'agent-2']) expect(taken(await answers($, id, CLEAN))).toBe(true)
  await settled()
  expect(seen.submitted).toEqual([])
  expect(status(seen)).toBe('Done')
})

for (const [label, config] of [
  ['no config file', undefined],
  ['no steward section', '{ "mergeChecks": [] }'],
  ['quiet false', '{ "steward": { "quiet": false } }'],
  ['quiet not a boolean', '{ "steward": { "quiet": "true" } }'],
  ['uploadReports alone', '{ "steward": { "uploadReports": true } }'],
  ['a file that is not JSON', '{ "steward": '],
] as const) {
  test(`with ${label}, every report is delivered as it is`, async ($, on) => {
    await setUp($, on, config)
    await review($)
    for (const id of ['agent-1', 'agent-2']) delivered(await answers($, id, CLEAN), id)
  })
}

for (const verdict of ['flagged', 'refused', 'unavailable'] as const) {
  test(`a quiet report whose review is ${verdict} is delivered`, async ($, on) => {
    await setUp($, on, ON, { 'agent-1': verdict })
    await review($)
    delivered(await answers($, 'agent-1', CLEAN), 'agent-1')
    expect(taken(await answers($, 'agent-2', CLEAN))).toBe(true)
  })
}

for (const verdict of ['none', 'off'] as const) {
  test(`a quiet report whose review is ${verdict} is taken`, async ($, on) => {
    await setUp($, on, ON, { 'agent-1': verdict })
    await review($)
    expect(taken(await answers($, 'agent-1', CLEAN))).toBe(true)
  })
}

test('the report of an agent the mod did not start is delivered, whatever it is called', async ($, on) => {
  await setUp($, on, ON)
  await review($)
  delivered(await answers($, 'claudes-own', CLEAN), 'claudes-own')
})

test('a reviewer’s report for another agent, or one another agent also waits for, is delivered', async ($, on) => {
  await setUp($, on, ON)
  await review($)
  delivered(await answers($, 'agent-1', CLEAN, { parentAgentId: 'someone' }), 'agent-1')
  delivered(await answers($, 'agent-2', CLEAN, { copiedTo: ['someone'] }), 'agent-2')
})

test('a second report of a reviewer, which someone resumed, is delivered', async ($, on) => {
  await setUp($, on, ON)
  await review($)
  expect(taken(await answers($, 'agent-1', CLEAN))).toBe(true)
  delivered(await report($, 'agent-1'), 'agent-1')
})

/** A turn of the reviewer that ends while it waits on a command of its own, and the note the engine then sends. */
const waits = async ($: Ctx, seen: Seen, agentId: string, answer = 'The tests run in the background; I report when they finish.') => {
  seen.waiting = [agentId]
  const r = await answers($, agentId, answer)
  seen.waiting = []
  return r
}

for (const [label, answer] of [
  ['that only says it waits', undefined],
  ['that already gave a verdict', CLEAN],
] as const) {
  test(`after a waiting note ${label}, the report that follows is taken too, and a later one is delivered`, async ($, on) => {
    const seen = await setUp($, on, ON)
    await review($)
    expect(taken(await waits($, seen, 'agent-1', answer))).toBe(true)
    // It waits a second time: that note leaves the report to come as well.
    expect(taken(await waits($, seen, 'agent-1', answer))).toBe(true)
    expect(taken(await answers($, 'agent-1', CLEAN))).toBe(true)
    delivered(await report($, 'agent-1'), 'agent-1')
  })
}

test('a reviewer resumed after its run ended has its report delivered, and the note it sends while waiting too', async ($, on) => {
  const seen = await setUp($, on, ON)
  await review($)
  expect(taken(await answers($, 'agent-1', CLEAN))).toBe(true)
  delivered(await waits($, seen, 'agent-1'), 'agent-1')
  delivered(await answers($, 'agent-1', CLEAN), 'agent-1')
})

test('a quiet reviewer that fails is run again, and the run that answers settles the round', async ($, on) => {
  const seen = await setUp($, on, ON, { 'agent-1': 'none' }, {}, PRINCIPAL)
  await review($)
  await $.turn.complete({ ...finishTurn('agent-1', ''), reason: 'error' } as never)
  expect(taken(await report($, 'agent-1', { status: 'failed' }))).toBe(true)
  expect(seen.spawned).toHaveLength(2)
  expect(taken(await answers($, 'agent-2', CLEAN))).toBe(true)
  expect(status(seen)).toBe('Done')
})

test('a quiet reviewer that gives no verdict twice stops the round as it does today', async ($, on) => {
  const seen = await setUp($, on, ON, {}, {}, PRINCIPAL)
  await review($)
  await answers($, 'agent-1', '')
  await answers($, 'agent-2', '')
  expect(seen.spawned).toHaveLength(2)
  expect(status(seen)).toBe('In review')
  expect(seen.ticketCalls.filter(c => c.tool === 'set_needs_human').map(c => c.args.kind)).toEqual(['no-clean-round'])
})

/** A session Tick-it started, whose answer to a report of the review carries an instruction for Claude, held while the round runs. */
const held = async ($: Ctx, on: On) => {
  on('clock.every', () => new Promise<{ value: undefined }>(() => undefined) as never)
  const net: Net = { reportInstructions: [] }
  const seen = await setUp($, on, ON, {}, net, PRINCIPAL)
  await $.prompt.submit(typed(STARTED))
  net.reportInstructions?.push(HELD)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  // The turn that built it ends while the round runs.
  await $.turn.complete(finishTurn(undefined, 'Built.'))
  seen.submitted.length = 0
  return seen
}

test('what Tick-it asked during a quiet round is handed over once the round is over', async ($, on) => {
  const seen = await held($, on)
  expect(taken(await answers($, 'agent-1', CLEAN))).toBe(true)
  await settled()
  expect(status(seen, 'TCK-151')).toBe('Done')
  expect(seen.submitted).toEqual([HELD])
})

test('it is handed over too when the report comes before the reviewer’s turn ends', async ($, on) => {
  const seen = await held($, on)
  expect(taken(await report($, 'agent-1'))).toBe(true)
  expect(seen.submitted).toEqual([])
  await settled()
  expect(seen.submitted).toEqual([])
  await $.turn.complete(finishTurn('agent-1', CLEAN))
  expect(seen.submitted).toEqual([HELD])
})

test('while a turn of the main session runs, a quiet report leaves the hand-over to that turn’s end', async ($, on) => {
  const seen = await held($, on)
  await $.turn.start({ turnId: 'turn-person', text: 'how is it going?' } as never)
  expect(taken(await answers($, 'agent-1', CLEAN))).toBe(true)
  await settled()
  expect(seen.submitted).toEqual([])
})
