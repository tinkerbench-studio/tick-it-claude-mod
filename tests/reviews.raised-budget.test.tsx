import { expect, test } from 'claude-code/testing'

import { PANE, RUN, SKILLS, engine, finishTurn, start } from './helpers'
import type { Net } from './helpers'

// A person raises the review budget while the session is stewarding (TCK-185): the next round is judged against the raised figures.
const served = (reviewRounds: number, reviewBudget: number) => ({ sizeBudgets: { XS: 11, S: 22, M: 33, L: 44 }, defaultReviewRounds: { XS: 2, S: 3, M: 5, L: 6 }, maxReviewRounds: 10, reviewRounds, reviewBudget, briefLines: { memories: 'm', memoryTools: 't', deferredTools: 'd', done: 'x', branch: 'b', addToTicket: ['a'] } })
const spend = (costUsd: number, budget = 3) => ({ size: 'XS', runs: 1, costUsd, unpriced: 0, lowerBound: false, budget, remaining: budget - costUsd, overBudget: costUsd > budget })
const PRINCIPAL = { '.tick-it/skills/principal/SKILL.md': SKILLS['.tick-it/skills/principal/SKILL.md'] ?? '' }
/** What Tick-it answers once a person raised the budget to $10. */
const RAISED = served(20, 10)
const SIZE_FIGURES = { reviewRounds: { XS: 1, S: 1, M: 1, L: 1 }, reviewBudgets: { XS: 3, S: 3, M: 3, L: 3 } }

type Ctx = Parameters<Parameters<typeof test>[1]>[0]
type On = Parameters<Parameters<typeof test>[1]>[1]

/** Takes TCK-143 and starts round 1 of a change of `lines` changed lines. */
const stewarding = async ($: Ctx, on: On, net: Net, lines = 10) => {
  const seen = engine(on, { lines }, true, PRINCIPAL, net)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  return seen
}

const heading = async ($: Ctx) => {
  const pane = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  const text = (await pane.find({ key: 'steward' }))?.text ?? ''
  await pane.unmount()
  return text
}

const needsHuman = (seen: Awaited<ReturnType<typeof stewarding>>) => seen.ticketCalls.filter(c => c.tool === 'set_needs_human')
const modConfigReads = (seen: Awaited<ReturnType<typeof stewarding>>) => seen.ticketCalls.filter(c => c.tool === 'get_mod_config').length

test('a budget raised between two rounds lets the next round start, and the pane shows the raised budget and ceiling', async ($, on) => {
  const net: Net = { modConfig: served(1, 3), reviewSpend: spend(1) }
  const seen = await stewarding($, on, net)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: still wrong'))
  await $.turn.complete(finishTurn(undefined, 'Fixed.'))
  // Round 2 runs past the limit of 1. The person raises the budget while it does: without the raise its finding would end the review.
  net.modConfig = RAISED
  net.reviewSpend = spend(3, 10)
  await $.turn.complete(finishTurn('agent-2', 'BLOCKING: still wrong'))
  expect(needsHuman(seen)).toEqual([])
  expect(await heading($)).toContain('round 2/20 · $3.00/$10 · ')
  await $.turn.complete(finishTurn(undefined, 'Fixed again.'))
  expect(seen.spawned).toHaveLength(3)
  expect(await heading($)).toContain('round 3/20 · $3.00/$10 · ')
})

test('a budget raised during a fix turn is read before the next round starts', async ($, on) => {
  const net: Net = { modConfig: served(3, 3), reviewSpend: spend(1) }
  await stewarding($, on, net)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: still wrong'))
  expect(await heading($)).toContain('round 1/3 · $1.00/$3 · ')
  net.modConfig = RAISED
  await $.turn.complete(finishTurn(undefined, 'Fixed.'))
  expect(await heading($)).toContain('round 2/20 · $1.00/$10 · ')
})

test('a raised budget and ceiling apply when the change measures another size than the ticket declares', async ($, on) => {
  // 500 changed lines are size M, TCK-143 declares XS: the repository's M figures ($3, 1 round) stand until the raise.
  const net: Net = { ...SIZE_FIGURES, modConfig: served(1, 3), reviewSpend: spend(1) }
  const seen = await stewarding($, on, net, 500)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: still wrong'))
  await $.turn.complete(finishTurn(undefined, 'Fixed.'))
  net.modConfig = RAISED
  net.reviewSpend = spend(5)
  await $.turn.complete(finishTurn('agent-2', 'BLOCKING: still wrong'))
  expect(needsHuman(seen)).toEqual([])
  expect(await heading($)).toContain('round 2/20 · $5.00/$10 · ')
  await $.turn.complete(finishTurn(undefined, 'Fixed again.'))
  expect(seen.spawned).toHaveLength(3)
})

test('when the reread fails, the figures already held still apply', async ($, on) => {
  const net: Net = { modConfig: RAISED, reviewSpend: spend(5, 10) }
  const seen = await stewarding($, on, net)
  net.modConfig = 'unreachable'
  const before = modConfigReads(seen)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: still wrong'))
  await $.turn.complete(finishTurn(undefined, 'Fixed.'))
  // The reads were made and failed; the raised $10 and 20 rounds stand, where $3 or the size's ceiling would have stopped the review.
  expect(modConfigReads(seen)).toBeGreaterThan(before)
  expect(seen.spawned).toHaveLength(2)
  expect(needsHuman(seen)).toEqual([])
  expect(await heading($)).toContain('round 2/20 · $5.00/$10 · ')
})

test('a budget raised since the last round is read before one reviewer runs again', async ($, on) => {
  // M by its lines, so the budget judged is the repository's $3 for M until the raise is read.
  const net: Net = { ...SIZE_FIGURES, reviewRounds: { XS: 3, S: 3, M: 3, L: 3 }, modConfig: served(3, 3), reviewSpend: spend(1), timeline: [] }
  const seen = await stewarding($, on, net, 500)
  await $.turn.complete(finishTurn('agent-1', 'No verdict here.'))
  await $.turn.complete(finishTurn('agent-2', 'No verdict here.'))
  const spawned = seen.spawned.length
  net.modConfig = RAISED
  net.reviewSpend = spend(3)
  await $.tool.call({ tool: 'mcp__tick-it__rerun_reviewer', tool_use_id: 'tu-rerun', skill: 'principal' } as never)
  expect(seen.spawned).toHaveLength(spawned + 1)
})

test('the notice for an outdated mod is shown once, not on every reread', async ($, on) => {
  const seen = await stewarding($, on, { modConfig: { ...served(3, 3), notice: 'Update the mod.' }, reviewSpend: spend(1) })
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: still wrong'))
  await $.turn.complete(finishTurn(undefined, 'Fixed.'))
  expect(seen.toasts.filter(t => t.includes('Update the mod.'))).toHaveLength(1)
})

test('the pane shows the raised budget and ceiling also when the reread is followed by no new round', async ($, on) => {
  const net: Net = { modConfig: served(3, 3), reviewSpend: spend(1), timeline: [] }
  const seen = await stewarding($, on, net)
  await $.turn.complete(finishTurn('agent-1', 'No verdict here.'))
  await $.turn.complete(finishTurn('agent-2', 'No verdict here.'))
  const spawned = seen.spawned.length
  // Raised, but spent already: the one reviewer does not run.
  net.modConfig = RAISED
  net.reviewSpend = spend(12, 10)
  await $.tool.call({ tool: 'mcp__tick-it__rerun_reviewer', tool_use_id: 'tu-rerun', skill: 'principal' } as never)
  expect(seen.spawned).toHaveLength(spawned)
  expect(await heading($)).toContain('round 1/20 · $12.00/$10 over · ')
})
