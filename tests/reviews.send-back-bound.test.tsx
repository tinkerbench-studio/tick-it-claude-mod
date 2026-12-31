import { expect, test } from 'claude-code/testing'

import { PANE, RUN, engine, finishTurn, start, PRINCIPAL, STARTED, typed } from './helpers'
import type { Net } from './helpers'

// A person sends a ticket back with a set number of extra review rounds (TCM-212): a hard bound, whatever size the change measures.
type Ctx = Parameters<Parameters<typeof test>[1]>[0]
type On = Parameters<Parameters<typeof test>[1]>[1]

/** get_mod_config's answer; `reviewRoundBound` is the last round a send-back allows, and null when none does. */
const served = (reviewRounds: number, reviewBudget: number | null = null, reviewRoundBound: number | null = null) => ({ sizeBudgets: { XS: 11, S: 22, M: 33, L: 44 }, defaultReviewRounds: { XS: 2, S: 3, M: 5, L: 6 }, maxReviewRounds: 10, reviewRounds, reviewRoundBound, reviewBudget, briefLines: { memories: 'm', memoryTools: 't', deferredTools: 'd', done: 'x', branch: 'b', addToTicket: ['a'] } })
/** A send-back's bound of `n` rounds, as Tick-it serves it: `reviewRounds` is one under it, and at least 1. */
const boundOf = (n: number, reviewBudget: number | null = null) => served(Math.max(n - 1, 1), reviewBudget, n)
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
  ['larger than declared', 'TCK-143', 500, 'L'],
  ['smaller than declared', 'TCK-149', 10, 'S'],
] as const) {
  test(`a send-back's bound of 3 rounds runs no round past it when the change measures ${title}, and no budget of that size stops it`, async ($, on) => {
    // Counted at another size than it now measures, whose own ceiling (M 5, XS 1) is not 3 and whose budget is already overshot.
    const seen = await stewardToTheEnd($, on, { ...REPOSITORY, modConfig: boundOf(3), reviewSpend: spend(counted) }, lines, key)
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

// A bound of 4 with 3 rounds counted: the next one is the person's to have, whatever number it takes.
for (const [title, timeline, freeRounds, next] of [
  ['a repeat on the same head', history(['a', 1], ['a', 1], ['b', 2], ['c', 3]), 0, 5],
  ['a free round after a base merge', history(['a', 1], ['b', 2], ['c', 3], ['d', 4]), 1, 5],
] as const) {
  test(`${title} uses none of the bound, and the round after the last counted one is the last`, async ($, on) => {
    const reviewSpend = { ...spend('M'), afterMerge: { runs: freeRounds, costUsd: 0, freeRounds, limit: 3 } }
    const seen = engine(on, { lines: 500 }, true, PRINCIPAL, { ...REPOSITORY, modConfig: boundOf(4), reviewSpend, timeline: [...timeline] })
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
  const net: Net = { ...REPOSITORY, modConfig: boundOf(4), reviewSpend: spend('M'), timeline: history(['a', 1], ['b', 2], ['c', 3], ['d', 4]) }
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
  const seen = engine(on, { lines: 500 }, true, PRINCIPAL, { ...REPOSITORY, modConfig: boundOf(25), reviewSpend: spend('M') })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  expect(seen.spawned).toHaveLength(1)
  const pane = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  expect((await pane.find({ key: 'steward' }))?.text).toContain('round 1/24')
  await pane.unmount()
})

test('the review of a fix made after the mod stopped does not run past the bound', async ($, on) => {
  const seen = engine(on, { lines: 500 }, true, PRINCIPAL, { ...REPOSITORY, modConfig: boundOf(2), reviewSpend: spend('M') })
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

for (const [title, modConfig, reviewSpend, rounds] of [
  ['of one round runs that round only', boundOf(1), spend('M'), 1],
  ["on extra dollars, which gives a budget, holds for a change that measures another size", boundOf(3, 90), spend('XS', 90), 3],
  ['is kept when costs cannot be seen', boundOf(3), null, 3],
] as const) {
  test(`a send-back's bound ${title}`, async ($, on) => {
    const seen = await stewardToTheEnd($, on, { ...REPOSITORY, modConfig, reviewSpend }, 500)
    expect(seen.spawned).toHaveLength(rounds)
    expect(needsHuman(seen)).toHaveLength(1)
  })
}

// Declared M (TCK-149), counted L, measured M: the served figure is L's ceiling, so M's own stands.
test('a ticket with no bound counted at another size takes the measured ceiling though it measures as declared', async ($, on) => {
  const seen = await stewardToTheEnd($, on, { ...REPOSITORY, reviewBudgets: {}, modConfig: served(6, 20), reviewSpend: spend('L', 20) }, 500, 'TCK-149')
  expect(seen.spawned).toHaveLength(6)
  expect(seen.submitted[4]).toContain('round 6, is the last: 5 rounds are the limit')
})

// Resumed at round 3 by a process that took nothing: it holds neither the bound nor the repository's settings until the round reads them.
for (const [title, modConfig, spawned] of [
  ["a send-back's bound of 2 rounds, starting no reviewer", boundOf(2), 0],
  ["no bound, starting the round under the repository's ceiling", served(6, 20), 1],
] as const) {
  test(`a resumed session finds ${title}`, async ($, on) => {
    const steward = { ticket: 'TCK-143', round: 3, phase: 'reviewing', maxRounds: 6 }
    const resumed = { claudeSession: 'session-1', repository: 'acme/web-app', current: null, baseCommit: null, steward, reviewNext: null }
    const stored = { 'started-session': { id: 's_abc12345', repository: 'acme/web-app', ticket: 'TCK-143', status: 'working', reportedAt: 0, claudeSession: 'session-1' }, 'resume-state': resumed }
    const seen = engine(on, { lines: 500, stored }, true, PRINCIPAL, { ...REPOSITORY, reviewRounds: { XS: 1, S: 3, M: 2, L: 6 }, modConfig, reviewSpend: spend('L', 20) })
    seen.server.find(t => t.key === 'TCK-143')!.status = 'In review'
    await start($)
    await $.turn.complete(finishTurn(undefined, 'Carried on.'))
    expect(seen.spawned).toHaveLength(spawned)
    // The repository's M ceiling of 2, not the default 5: round 3 is the one further round, the last.
    if (spawned === 1) {
      await $.turn.complete(finishTurn('agent-1', 'BLOCKING: still wrong'))
      expect(needsHuman(seen)).toHaveLength(1)
    }
  })
}

// No reviewSpend to name the counted size: it is worked out from the ticket's recorded lines (900, L), so L's served ceiling is not M's.
test('a ticket with no bound whose costs cannot be seen takes the measured ceiling though it was counted at another size', async ($, on) => {
  const seen = engine(on, { lines: 500 }, true, PRINCIPAL, { ...REPOSITORY, reviewBudgets: {}, modConfig: served(6, 20), reviewSpend: null })
  Object.assign(seen.server.find(t => t.key === 'TCK-149')!, { changedLines: 900 })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-149' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  for (let round = 1; round <= 9 && seen.spawned.length === round; round += 1) {
    await $.turn.complete(finishTurn(`agent-${round}`, 'BLOCKING: still wrong'))
    await $.turn.complete(finishTurn(undefined, 'Tried again.'))
  }
  expect(seen.spawned).toHaveLength(6)
})

// A Tick-it that serves no reviewRoundBound has no bounds.
test("an answer with no reviewRoundBound at all takes the measured size's ceiling", async ($, on) => {
  const { reviewRoundBound: _, ...modConfig } = served(1, 1)
  const seen = await stewardToTheEnd($, on, { ...REPOSITORY, reviewBudgets: {}, modConfig, reviewSpend: spend('XS', 20) }, 500)
  expect(seen.spawned).toHaveLength(6)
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
