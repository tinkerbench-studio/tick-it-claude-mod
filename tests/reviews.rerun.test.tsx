import { expect, test } from 'claude-code/testing'

import { RUN, SKILLS, engine, finishTurn, reports, start } from './helpers'
import type { Net, Seen } from './helpers'

const HEAD = 'ab12'.repeat(10)
const TWO = { '.tick-it/skills/principal/SKILL.md': SKILLS['.tick-it/skills/principal/SKILL.md'] ?? '', '.tick-it/skills/security/SKILL.md': SKILLS['.tick-it/skills/security/SKILL.md'] ?? '' }
const agent = (skill: string, extra: Record<string, unknown> = {}) => ({ skill, blocking: 0, optional: 0, headSha: HEAD, ...extra })
const round2 = (...agents: Record<string, unknown>[]) => [{ type: 'review', round: 2, agents }]
/** Each timer the mod sets (the reviewers' time box, the heartbeat) stays pending. */
const timers = (on: Parameters<typeof engine>[0]) => on('clock.every', () => new Promise<{ value: undefined }>(() => undefined) as never)
const rerun = ($: Parameters<typeof start>[0] & { tool: { call: (e: never) => Promise<unknown> } }, skill: string) =>
  $.tool.call({ tool: 'mcp__tick-it__rerun_reviewer', tool_use_id: 'tu-rerun', skill } as never) as Promise<{ result?: string }>
const take = async ($: Parameters<typeof start>[0] & { command: { run: (e: never) => Promise<unknown> } }, seen: Seen, status = 'In review') => {
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' } as never)
  const ticket = seen.server.find(t => t.key === 'TCK-143')
  if (ticket !== undefined) ticket.status = status
}
const ticketOf = (seen: Seen) => seen.server.find(t => t.key === 'TCK-143') ?? {}
const net = (timeline: Net['timeline'], extra: Net = {}): Net => ({ timeline, ...extra })

test('a held ticket whose latest tests run failed: the rerun tool starts that reviewer alone on the same head and its run is recorded with record_runs as the next round', async ($, on) => {
  timers(on)
  const seen = engine(on, { lines: 10 }, true, TWO, net(round2(agent('principal'), agent('security', { failed: true }))))
  await take($, seen)
  Object.assign(ticketOf(seen), { reviewState: { heldBack: 'A reviewer’s latest run did not finish' } })
  const out = await rerun($, 'security')
  expect(out.result).toContain('Round 3: security reviewing TCK-143')
  expect(seen.spawned.map(s => s.description)).toEqual(['tick-it review: security on TCK-143, round 3'])
  Object.assign(ticketOf(seen), { reviewState: {} })
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  const runs = seen.recorded.flatMap(r => r.args.runs).filter(r => r.skill !== undefined)
  expect(runs).toHaveLength(1)
  expect(runs[0]).toMatchObject({ skill: 'security', round: 3, headSha: HEAD, ticket: 'TCK-143' })
})

for (const [why, timeline] of [
  ['finished clean', round2(agent('security'))],
  ['finished blocking', round2(agent('security', { blocking: 1 }))],
] as const) {
  test(`the rerun tool does not run a reviewer again whose run on this head ${why}`, async ($, on) => {
    timers(on)
  const seen = engine(on, { lines: 10 }, true, TWO, net([...timeline]))
    await take($, seen)
    const out = await rerun($, 'security')
    expect(out.result).toContain('already reviewed this head')
    expect(seen.spawned).toEqual([])
    expect(seen.recorded).toEqual([])
  })
}

for (const [why, status, timeline, skill, said] of [
  ['the ticket is not In review', 'In progress', round2(agent('security', { failed: true })), 'security', 'is In progress, not In review'],
  ['there is no such review skill', 'In review', round2(), 'nope', 'no review skill "nope"'],
  ['the recorded rounds cannot be read', 'In review', 'unreachable', 'security', 'could not be read'],
] as const) {
  test(`the rerun tool starts nothing when ${why}`, async ($, on) => {
    timers(on)
  const seen = engine(on, { lines: 10 }, true, TWO, net(timeline === 'unreachable' ? timeline : [...timeline]))
    await take($, seen, status)
    const out = await rerun($, skill)
    expect(out.result).toContain(said)
    expect(seen.spawned).toEqual([])
    expect(seen.recorded).toEqual([])
  })
}

test('the rerun tool starts nothing for a reviewer that already failed on this head in two rounds', async ($, on) => {
  timers(on)
  const seen = engine(on, { lines: 10 }, true, TWO, net([...round2(agent('security', { failed: true })), { type: 'review', round: 3, agents: [agent('security', { failed: true })] }]))
  await take($, seen)
  const out = await rerun($, 'security')
  expect(out.result).toContain('has failed on this head')
  expect(seen.spawned).toEqual([])
  expect(seen.recorded).toEqual([])
})

test('a recorded failed run is no clean review of the head: /tick-it done starts the reviewers again', async ($, on) => {
  timers(on)
  const seen = engine(on, { lines: 10 }, true, TWO, net(round2(agent('principal'), agent('security', { failed: true })), { acceptanceItems: false }))
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  expect(seen.spawned.map(s => s.description)).toContain('tick-it review: security on TCK-143, round 3')
})

test('a review report from an agent the mod did not start is not recorded, and Claude is told so and what to do', async ($, on) => {
  timers(on)
  const seen = engine(on, { lines: 10 }, true, TWO)
  await take($, seen, 'In progress')
  await $.turn.complete(finishTurn('claudes-own', 'OPTIONAL: hooks/a.ts:1 a nit\nVERDICT: clean'))
  expect(seen.recorded).toEqual([])
  expect(seen.toasts.some(t => t.includes('was not recorded'))).toBe(true)
  await $.turn.complete(finishTurn(undefined, 'The reviewer says it is clean.'))
  const told = seen.submitted.find(p => p.includes('was not recorded')) ?? ''
  expect(told).toContain('claudes-own')
  expect(told).toContain('mcp__tick-it__rerun_reviewer tool with its skill (principal, security)')
  expect(told).toContain('do not call record_runs')
})

test('an agent that is no review says nothing: no note and no toast', async ($, on) => {
  timers(on)
  const seen = engine(on, { lines: 10 }, true, TWO)
  await take($, seen, 'In progress')
  await $.turn.complete(finishTurn('explorer', 'I found the file in hooks/a.ts.'))
  await $.turn.complete(finishTurn(undefined, 'ok'))
  expect(seen.toasts.some(t => t.includes('not recorded'))).toBe(false)
  expect(seen.submitted.some(p => p.includes('not recorded'))).toBe(false)
})

const OWN = 'Its latest session (s_taken12345) is reviewing, not done.'
const FOREIGN = 'A reviewer’s latest run did not finish or found something required.'

/** A clean round on TCK-143 while Tick-it holds the ticket for this session; once a done is reported the hold is `after`. */
const cleanWhileHeld = async ($: Parameters<Parameters<typeof test>[1]>[0], on: Parameters<typeof engine>[0], after: string | undefined) => {
  timers(on)
  const seen = engine(on, { lines: 10 }, true, { '.tick-it/skills/principal/SKILL.md': TWO['.tick-it/skills/principal/SKILL.md'] })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  Object.defineProperty(ticketOf(seen), 'reviewState', { enumerable: true, get: () => (reports(seen).some(r => r.status === 'done') ? (after === undefined ? {} : { heldBack: after }) : { heldBack: OWN }) })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  return seen
}
const movedDone = (seen: Seen) => seen.ticketCalls.some(c => c.tool === 'update_ticket' && c.args.status === 'Done')

test('a clean round on a ticket Tick-it still holds back is not reported clean or done: the report names the hold', async ($, on) => {
  const seen = await cleanWhileHeld($, on, FOREIGN)
  expect(movedDone(seen)).toBe(false)
  const last = reports(seen).at(-1)
  expect(last?.status).toBe('stopped')
  expect(last?.summary).toBe(`Not clean: Tick-it holds TCK-143 back: ${FOREIGN}`)
  expect(reports(seen).some(r => String(r.summary).startsWith('Clean'))).toBe(false)
  expect(seen.toasts.some(t => t.includes('were clean'))).toBe(false)
})

test('a hold that only waits for this session to say done clears, and the round is then reported clean', async ($, on) => {
  const seen = await cleanWhileHeld($, on, undefined)
  expect(movedDone(seen)).toBe(true)
  expect(reports(seen).at(-1)?.status).toBe('done')
  expect(String(reports(seen).at(-1)?.summary)).toContain('Clean after 1 round')
})
