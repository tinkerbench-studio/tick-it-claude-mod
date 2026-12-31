import { expect, test } from 'claude-code/testing'

import { PANE, RUN, engine, finishTurn, start, PRINCIPAL, STARTED, typed } from './helpers'
import type { Net } from './helpers'

// A person sends a ticket back with a set number of extra review rounds (TCM-212): a hard bound, whatever size the change measures.
type Ctx = Parameters<Parameters<typeof test>[1]>[0]
type On = Parameters<Parameters<typeof test>[1]>[1]

/** get_mod_config's answer: `reviewRounds` is one under a send-back's bound. */
const served = (reviewRounds: number, reviewBudget: number | null = null) => ({ sizeBudgets: { XS: 11, S: 22, M: 33, L: 44 }, defaultReviewRounds: { XS: 2, S: 3, M: 5, L: 6 }, maxReviewRounds: 10, reviewRounds, reviewBudget, briefLines: { memories: 'm', memoryTools: 't', deferredTools: 'd', done: 'x', branch: 'b', addToTicket: ['a'] } })
/** get_ticket's reviewSpend: `size` is the one Tick-it counted, and a send-back's extra rounds name no budget. */
const spend = (size: string, budget: number | null = null) => ({ size, runs: 2, costUsd: 9, unpriced: 0, lowerBound: false, budget, remaining: budget === null ? null : budget - 9, overBudget: false })
const REPOSITORY = { reviewRounds: { XS: 1, S: 3, M: 5, L: 6 }, reviewBudgets: { XS: 1, S: 3, M: 5 } }

const needsHuman = (seen: ReturnType<typeof engine>) => seen.ticketCalls.filter(c => c.tool === 'set_needs_human').map(c => c.args)

/** Takes the ticket and has every round's reviewer find a blocking finding, until the mod starts no more. */
const stewardToTheEnd = async ($: Ctx, on: On, net: Net, lines: number, key = 'TCK-143') => {
  const seen = engine(on, { lines }, true, PRINCIPAL, net)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: `take ${key}` })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  for (let round = 1; round <= 9 && seen.spawned.length === round; round += 1) {
    await $.turn.complete(finishTurn(`agent-${round}`, 'BLOCKING: still wrong'))
    await $.turn.complete(finishTurn(undefined, 'Tried again.'))
  }
  return seen
}

for (const [title, key, lines, counted] of [
  ['larger than declared', 'TCK-143', 500, 'M'],
  ['smaller than declared', 'TCK-149', 10, 'XS'],
] as const) {
  test(`a send-back's bound of 3 rounds runs no round past it when the change measures ${title}, and no budget of that size stops it`, async ($, on) => {
    // The measured size's own ceiling (M 5, XS 1) is not 3, and its budget is already overshot.
    const seen = await stewardToTheEnd($, on, { ...REPOSITORY, modConfig: served(2), reviewSpend: spend(counted) }, lines, key)
    expect(seen.spawned).toHaveLength(3)
    expect(seen.submitted[1]).toContain('round 3, is the last: 2 rounds are the limit')
    expect(needsHuman(seen)).toHaveLength(1)
    expect(needsHuman(seen)[0]).toMatchObject({ kind: 'no-clean-round' })
    // A new run of the review command starts no reviewer either.
    await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
    expect(seen.spawned).toHaveLength(3)
  })
}

/** Recorded rounds as get_ticket_timeline gives them: each round's head, and how many count against the limit up to it. */
const history = (...rounds: [head: string, counted: number][]) => rounds.map(([head, counted], i) => ({ type: 'review', round: i + 1, counted, agents: [{ skill: 'principal', blocking: 1, optional: 0, verdicts: [], headSha: head.repeat(40) }] }))

// A bound of 4, served as 3, with 3 rounds counted: the next one is the person's to have, whatever number it takes.
for (const [title, timeline, freeRounds, next] of [
  ['a repeat on the same head', history(['a', 1], ['a', 1], ['b', 2], ['c', 3]), 0, 5],
  ['a free round after a base merge', history(['a', 1], ['b', 2], ['c', 3], ['d', 4]), 1, 5],
] as const) {
  test(`${title} uses none of the bound, and the round after the last counted one is the last`, async ($, on) => {
    const reviewSpend = { ...spend('M'), afterMerge: { runs: freeRounds, costUsd: 0, freeRounds, limit: 3 } }
    const seen = engine(on, { lines: 500 }, true, PRINCIPAL, { ...REPOSITORY, modConfig: served(3), reviewSpend, timeline: [...timeline] })
    await start($)
    await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
    await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
    expect(seen.spawned.map(s => s.description)).toEqual([expect.stringContaining(`round ${next}`)])
    await $.turn.complete(finishTurn('agent-1', 'BLOCKING: still wrong'))
    expect(needsHuman(seen)).toHaveLength(1)
    expect(seen.submitted).toHaveLength(0)
  })
}

test('one reviewer is not run again once the bound is used, and nobody is asked twice', async ($, on) => {
  const net: Net = { ...REPOSITORY, modConfig: served(3), reviewSpend: spend('M'), timeline: history(['a', 1], ['b', 2], ['c', 3], ['d', 4]) }
  const seen = engine(on, { lines: 500 }, true, PRINCIPAL, net)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  const ran = (await $.tool.call({ tool: 'mcp__tick-it__rerun_reviewer', tool_use_id: 'tu-rerun', skill: 'principal' } as never)) as unknown
  expect(JSON.stringify(ran)).toContain('has used its 3 review rounds')
  expect(seen.spawned).toHaveLength(0)
  expect(needsHuman(seen)).toEqual([])
})

// The size Tick-it counted (M, the declared one, as no lines are recorded yet) has no budget, and neither has the one the mod measures (L).
test('a ticket with no bound whose counted and measured sizes have no budget takes the measured ceiling', async ($, on) => {
  const seen = await stewardToTheEnd($, on, { ...REPOSITORY, reviewBudgets: { XS: 1, S: 3 }, modConfig: served(5), reviewSpend: spend('M') }, 900, 'TCK-149')
  expect(seen.spawned).toHaveLength(7)
  expect(seen.submitted[5]).toContain('round 7, is the last: 6 rounds are the limit')
})

// The figure is served for the size Tick-it counted (L), not the declared one (M, TCK-149): L's own ceiling is no bound, so the measured XS ceiling stands.
test("a ticket with no bound served its counted size's ceiling, not its declared size's, takes the measured ceiling", async ($, on) => {
  const seen = await stewardToTheEnd($, on, { ...REPOSITORY, reviewBudgets: { S: 3 }, modConfig: served(6), reviewSpend: spend('L') }, 10, 'TCK-149')
  expect(seen.spawned).toHaveLength(2)
  expect(needsHuman(seen)).toHaveLength(1)
})

test('a bound over 20 rounds is not cut to the raised ceiling', async ($, on) => {
  const seen = engine(on, { lines: 500 }, true, PRINCIPAL, { ...REPOSITORY, modConfig: served(24), reviewSpend: spend('M') })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  expect(seen.spawned).toHaveLength(1)
  const pane = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  expect((await pane.find({ key: 'steward' }))?.text).toContain('round 1/24')
  await pane.unmount()
})

test('the review of a fix made after the mod stopped does not run past the bound', async ($, on) => {
  const seen = engine(on, { lines: 500 }, true, PRINCIPAL, { ...REPOSITORY, modConfig: served(1), reviewSpend: spend('M') })
  await start($)
  await $.prompt.submit(typed(STARTED.replace('TCK-151', 'TCK-143')))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: still wrong'))
  await $.turn.complete(finishTurn(undefined, 'Tried again.'))
  await $.turn.complete(finishTurn('agent-2', 'BLOCKING: still wrong'))
  expect(needsHuman(seen)).toHaveLength(1)
  const moved = (await $.tool.call({ tool: 'mcp__plugin_tick-it_tickit__update_ticket', tool_use_id: 'tu-again', repository: 'acme/web-app', key: 'TCK-143', status: 'In review' } as never)) as { context?: string[] }
  expect(moved.context?.join(' ')).toContain('its fix is not reviewed')
  await $.turn.complete(finishTurn(undefined, 'Fixed it and pushed.'))
  expect(seen.spawned).toHaveLength(2)
})

// No bound and no raise: the ceiling of the size the change measures (M: 5), not the figure served for another.
for (const [title, modConfig, reviewSpend] of [
  ['whose reviewSpend names a budget', served(1, 1), spend('XS', 20)],
  ['of a size with no budget, served its own ceiling', served(6), spend('L')],
  ['whose costs cannot be seen', served(1), null],
] as const) {
  test(`a ticket with no bound ${title} takes the ceiling of the change's measured size`, async ($, on) => {
    const seen = await stewardToTheEnd($, on, { ...REPOSITORY, reviewBudgets: {}, modConfig, reviewSpend }, 500)
    expect(seen.spawned).toHaveLength(6)
    expect(seen.submitted[4]).toContain('round 6, is the last: 5 rounds are the limit')
  })
}
