import { expect, test } from 'claude-code/testing'

import { RUN, SKILLS, STARTED, engine, start, typed } from './helpers'
import type { Net, Seen } from './helpers'

// /tick-it budget raises the session's ticket's review budget, or shows the spend and the suggested figure (TCK-187).

type Ctx = Parameters<Parameters<typeof test>[1]>[0]
type On = Parameters<Parameters<typeof test>[1]>[1]

const spend = { size: 'XS', runs: 2, costUsd: 2.4, unpriced: 0, lowerBound: false, budget: 3, remaining: 0.6, overBudget: false }
const USAGE = 'Usage: /tick-it budget [<dollars> <reason>]'
const WRITES = ['raise_review_budget', 'defer_findings', 'continue_reviews', 'update_ticket', 'set_needs_human', 'add_comment', 'record_runs', 'report_session']

const taken = async ($: Ctx, on: On, net: Net = {}) => {
  const seen = engine(on, { lines: 10 }, true, {}, net)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  return seen
}

const budget = async ($: Ctx, args = '') => $.command.run({ ...RUN, command: 'tick-it', args: `budget ${args}` })

const raises = (seen: Seen) => seen.ticketCalls.filter(c => c.tool === 'raise_review_budget').map(c => c.args)

test('a figure and a reason raise the budget once for the session’s ticket and show the new figure', async ($, on) => {
  const seen = await taken($, on)
  const said = await budget($, '6 one blocker is  left')
  expect(raises(seen)).toEqual([{ repository: 'acme/web-app', key: 'TCK-143', budget: 6, reason: 'one blocker is  left' }])
  expect(said.text).toBe('TCK-143: the review budget is now $6.00.')
})

test('a figure written with a dollar sign is read as that many dollars', async ($, on) => {
  const seen = await taken($, on)
  await budget($, '$7 one more round')
  expect(raises(seen).map(a => a.budget)).toEqual([7])
})

test('after the ticket moved to In review, the raise is for the ticket stewarded', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, { '.tick-it/skills/principal/SKILL.md': SKILLS['.tick-it/skills/principal/SKILL.md'] ?? '' }, { noSession: true })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await budget($, '6 one blocker is left')
  expect(raises(seen).map(a => a.key)).toEqual(['TCK-143'])
})

test('with no ticket taken or stewarded, the raise is for the ticket Tick-it started the session for', async ($, on) => {
  const seen = engine(on, { lines: 0 })
  await start($)
  await $.prompt.submit(typed(STARTED))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'drop' })
  await budget($, '6 one blocker is left')
  expect(raises(seen).map(a => a.key)).toEqual(['TCK-151'])
})

test('a refusal is shown with Tick-it’s reason', async ($, on) => {
  const seen = await taken($, on, { raiseRefusal: 'The budget must be more than the $2.40 review has spent.' })
  const said = await budget($, '2 one blocker is left')
  expect(said.text).toBe('Could not raise the review budget of TCK-143: The budget must be more than the $2.40 review has spent.')
  expect(raises(seen)).toHaveLength(1)
})

test('a raise that does not reach Tick-it says so and is not sent again', async ($, on) => {
  const seen = await taken($, on, { raiseRefusal: 'unreachable' })
  const said = await budget($, '6 one blocker is left')
  expect(said.text).toContain('Could not raise the review budget of TCK-143: ')
  expect(said.text).not.toContain('is now')
  await $.command.run({ ...RUN, command: 'tick-it', args: 'sync' })
  expect(raises(seen)).toHaveLength(1)
})

for (const [name, net, shown] of [
  ['the spend, the budget and the suggested figure', { reviewSpend: spend, reviewEnded: true, reviewRecommendation: { action: 'raise', reason: 'r', raiseToUsd: 6 } }, 'TCK-143: review spend $2.40, budget $3.00. Suggested budget: $6.00.'],
  ['that there is no suggestion when Tick-it recommends nothing', { reviewSpend: spend }, 'TCK-143: review spend $2.40, budget $3.00. Tick-it suggests no figure.'],
  ['that there is no suggestion when the figure to raise to is null', { reviewSpend: spend, reviewEnded: true, reviewRecommendation: { action: 'raise', reason: 'r', raiseToUsd: null } }, 'TCK-143: review spend $2.40, budget $3.00. Tick-it suggests no figure.'],
  ['that no budget is set', { reviewSpend: { ...spend, budget: null, remaining: null } }, 'TCK-143: review spend $2.40, budget none set. Tick-it suggests no figure.'],
  ['that the spend cannot be seen', { reviewSpend: null }, 'TCK-143: review spend unknown, budget unknown. Tick-it suggests no figure.'],
] as const) {
  test(`with no figure it shows ${name}, and writes nothing`, async ($, on) => {
    const seen = await taken($, on, { ...net })
    const before = seen.ticketCalls.length
    const said = await budget($)
    expect(said.text).toBe(shown)
    expect(seen.ticketCalls.slice(before).filter(c => WRITES.includes(c.tool))).toEqual([])
    expect(seen.ticketCalls.slice(before).map(c => c.tool)).toEqual(['get_ticket'])
  })
}

test('with no figure and Tick-it unreadable it says why', async ($, on) => {
  const seen = await taken($, on)
  seen.failTicketReads = true
  expect((await budget($)).text).toBe('Could not read the review budget of TCK-143: Tick-it is down')
})

for (const [name, args] of [
  ['a figure that is not a number', 'lots one blocker is left'],
  ['a negative figure', '-6 one blocker is left'],
  ['a figure with no reason', '6'],
] as const) {
  test(`${name} gets the usage and raises nothing`, async ($, on) => {
    const seen = await taken($, on)
    expect((await budget($, args)).text).toBe(USAGE)
    expect(raises(seen)).toEqual([])
  })
}

for (const args of ['', '6 one blocker is left']) {
  test(`a session with no ticket is refused ${args === '' ? 'the figures' : 'a raise'}`, async ($, on) => {
    const seen = engine(on, { lines: 10 })
    await start($)
    expect((await budget($, args)).text).toBe('This session has no ticket, so there is no review budget to raise or show.')
    expect(raises(seen)).toEqual([])
  })
}

for (const origin of [{ kind: 'plugin', name: 'other' }, { kind: 'peer' }, { kind: 'scheduled-trigger' }] as const) {
  test(`a raise run by ${origin.kind}, not typed, is refused`, async ($, on) => {
    const seen = await taken($, on)
    const said = await $.command.run({ ...RUN, origin, command: 'tick-it', args: 'budget 6 one blocker is left' })
    expect(said.text).toBe('Only a person raises a review budget: type /tick-it budget <dollars> <reason> yourself.')
    expect(raises(seen)).toEqual([])
  })
}

test('the command submits no prompt and adds no context, and nothing but it raises the budget', async ($, on) => {
  const seen = await taken($, on, { reviewSpend: { ...spend, costUsd: 3, remaining: 0 }, reviewEnded: true, reviewRecommendation: { action: 'raise', reason: 'r', raiseToUsd: 6 } })
  const submitted = seen.submitted.length
  // The review ends at its budget with the suggestion in hand: the mod raises nothing by itself.
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  expect(raises(seen)).toEqual([])
  for (const args of ['', '6 one blocker is left']) expect((await budget($, args)).context).toBeUndefined()
  expect(seen.submitted).toHaveLength(submitted)
  expect(raises(seen)).toHaveLength(1)
})

test('the usage lists the command', async ($, on) => {
  await taken($, on)
  expect((await $.command.run({ ...RUN, command: 'tick-it', args: 'help' })).text).toContain('/tick-it budget [<dollars> <reason>]')
})
