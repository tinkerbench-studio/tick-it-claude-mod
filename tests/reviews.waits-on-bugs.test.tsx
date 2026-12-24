import { expect, test } from 'claude-code/testing'

import { PRINCIPAL_ONLY, RUN, engine, finishTurn, reports, start, typed, STARTED } from './helpers'
import type { Net } from './helpers'

// A CI failure the ticket already waits on a bug for starts no fix round (TCM-201).
type Ctx = Parameters<Parameters<typeof test>[1]>[0]
type On = Parameters<Parameters<typeof test>[1]>[1]
type Waits = { key: string; check: string }[]

const BUG = { key: 'TCK-900', check: 'unit' }
const fail = (name: string) => ({ name, result: 'failure', failure: 'FAIL a test' })

/** A session Tick-it started on TCK-143, its pull request #12 failing the checks named, the ticket waiting on `waits`; one round, its reviewer answering `answer`. */
const round = async ($: Ctx, on: On, { checks = [fail('unit')], waits = [BUG] as Waits | null, pr = {}, answer = 'VERDICT: clean' } = {}) => {
  const net: Net = { pullRequests: [{ number: 12, state: 'open', draft: false, ci: 'failure', checks, ...pr } as never] }
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL_ONLY, net)
  // The time-box timer of a running round never fires here.
  on('clock.every', () => new Promise<{ value: undefined }>(() => undefined) as never)
  const ticket = seen.server.find(t => t.key === 'TCK-143') as unknown as { waitsOnBugs?: Waits }
  if (waits !== null) ticket.waitsOnBugs = waits
  await start($)
  await $.prompt.submit(typed(STARTED.replace('TCK-151', 'TCK-143')))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', answer))
  return { seen, ticket, net }
}

type Seen = ReturnType<typeof engine>
/** The prompts the mod submitted: the first recorded is the typed start message. */
const asked = (seen: Seen) => seen.submitted.slice(1)
const told = (seen: Seen) => seen.notices.filter(n => JSON.stringify(n).includes('TCK-900'))
const toasted = (seen: Seen) => seen.toasts.filter(t => t.includes('TCK-900'))
const needs = (seen: Seen) => seen.ticketCalls.filter(c => c.tool === 'set_needs_human')
const status = (seen: Seen) => seen.server.find(t => t.key === 'TCK-143')?.status
const claudeMovesToReview = ($: Ctx) => $.tool.call({ tool: 'mcp__plugin_tick-it_tickit__update_ticket', tool_use_id: 'tu-again', repository: 'acme/web-app', key: 'TCK-143', status: 'In review' } as never)

test('when every failing check waits on a bug no fix is asked for, the person is told the bug, and the round is not clean', async ($, on) => {
  const { seen } = await round($, on)
  expect(asked(seen)).toHaveLength(0)
  expect(told(seen)).toHaveLength(1)
  expect(toasted(seen)).toHaveLength(1)
  expect(status(seen)).toBe('In review')
  expect(reports(seen).at(-1)).toMatchObject({ status: 'stopped', stop: { code: 'other', round: 1 } })
  expect(needs(seen)).toHaveLength(0)
})

// Tick-it lists a reported check normalised (lower case, numbers as `#`, punctuation as spaces); a wait on a known flake lists the raw name.
for (const [name, listed] of [['Application / qa', 'application qa'], ['Report', 'report'], ['type-check (node 22.4)', 'type check node #'], ['e2e 1f3a9c2d', 'e#e #'], ['build `web` "eu"', 'build #'], ['Unit / Node 20', 'Unit / Node 20']] as const) {
  test(`a failing check "${name}" waits on the bug listed for "${listed}"`, async ($, on) => {
    const { seen } = await round($, on, { checks: [fail(name)], waits: [{ key: 'TCK-900', check: listed }] })
    expect(asked(seen)).toHaveLength(0)
    expect(told(seen)).toHaveLength(1)
  })
}

test('two check names that normalising leaves nothing of do not match each other', async ($, on) => {
  const { seen } = await round($, on, { checks: [fail('测试')], waits: [{ key: 'TCK-900', check: '构建' }] })
  expect(asked(seen)).toHaveLength(1)
  expect(asked(seen)[0]).toContain('[ci]')
})

test('the person is told once: a later round that still waits on the same bug says nothing more', async ($, on) => {
  const { seen } = await round($, on)
  await claudeMovesToReview($)
  await $.turn.complete(finishTurn(undefined, 'Nothing to do.'))
  await $.turn.complete(finishTurn('agent-2', 'VERDICT: clean'))
  expect(reports(seen).filter(r => r.status === 'stopped').length).toBeGreaterThanOrEqual(2)
  expect(asked(seen)).toHaveLength(0)
  expect(told(seen)).toHaveLength(1)
  expect(toasted(seen)).toHaveLength(1)
})

test('a failing check with no bug is fixed, though another waits on one', async ($, on) => {
  const { seen } = await round($, on, { checks: [fail('unit'), fail('lint')] })
  expect(asked(seen)).toHaveLength(1)
  expect(asked(seen)[0]).toContain('[ci] CI is failing on pull request #12')
})

test('a failing check past the ten named, with no bug, is fixed', async ($, on) => {
  const names = Array.from({ length: 11 }, (_, i) => `job-${'abcdefghijk'[i]}`)
  const waits = names.slice(0, 10).map(check => ({ key: 'TCK-900', check }))
  const { seen } = await round($, on, { checks: names.map(fail), waits })
  expect(asked(seen)).toHaveLength(1)
  expect(asked(seen)[0]).toContain('[ci]')
})

test('reviewer findings are asked to be fixed as before', async ($, on) => {
  const { seen } = await round($, on, { answer: 'BLOCKING: the step is lost\nVERDICT: changes' })
  expect(asked(seen)).toHaveLength(1)
  expect(asked(seen)[0]).toContain('the step is lost')
  expect(told(seen)).toHaveLength(0)
})

for (const [what, pr] of [['conflicting with its base', { mergeState: 'conflicting' }], ['behind its base', { behind: true }], ['queued and conflicting', { mergeState: 'conflicting', mergeQueue: { place: 1 } }]] as const) {
  test(`a pull request ${what} is asked to be fixed as before, its CI finding included`, async ($, on) => {
    const { seen } = await round($, on, { pr })
    expect(asked(seen)).toHaveLength(1)
    expect(asked(seen)[0]).toContain('[ci]')
    expect(told(seen)).toHaveLength(0)
  })
}

test('once the bug is no longer listed, a check that still fails is fixed, though the stop was the mod’s', async ($, on) => {
  const { seen, ticket } = await round($, on)
  delete ticket.waitsOnBugs
  await claudeMovesToReview($)
  await $.turn.complete(finishTurn(undefined, 'Merged the base.'))
  await $.turn.complete(finishTurn('agent-2', 'VERDICT: clean'))
  expect(asked(seen)).toHaveLength(1)
  expect(asked(seen)[0]).toContain('[ci]')
})

test('the move to In review after waiting on a bug is not the one review after a stop: a reviewer finding is still fixed', async ($, on) => {
  const { seen, ticket } = await round($, on)
  delete ticket.waitsOnBugs
  await claudeMovesToReview($)
  await $.turn.complete(finishTurn(undefined, 'Merged the base.'))
  await $.turn.complete(finishTurn('agent-2', 'BLOCKING: broke in the merge\nVERDICT: changes'))
  expect(asked(seen)).toHaveLength(1)
  expect(asked(seen)[0]).toContain('broke in the merge')
  expect(needs(seen)).toHaveLength(0)
})

test('when Tick-it sends no waitsOnBugs the failure is fixed as before', async ($, on) => {
  const { seen } = await round($, on, { waits: null })
  expect(asked(seen)).toHaveLength(1)
  expect(asked(seen)[0]).toContain('[ci]')
})

test('when Tick-it names no failing check the failure is fixed as before', async ($, on) => {
  const { seen } = await round($, on, { checks: [] })
  expect(asked(seen)).toHaveLength(1)
  expect(asked(seen)[0]).toContain('[ci]')
})

test('waiting on a bug in the one review after a stop still lets the next move to In review start a round', async ($, on) => {
  // Round 1 costs the whole budget, so the mod stops itself with a blocking finding open.
  const net: Net = {
    modConfig: { sizeBudgets: { XS: 11, S: 22, M: 33, L: 44 }, defaultReviewRounds: { XS: 2, S: 3, M: 5, L: 6 }, maxReviewRounds: 10, briefLines: { memories: 'm', memoryTools: 't', deferredTools: 'd', done: 'x', branch: 'b', addToTicket: ['a'] }, reviewRounds: 3, reviewBudget: 3 },
    reviewSpend: { size: 'XS', runs: 1, costUsd: 3, unpriced: 0, lowerBound: false, budget: 3, remaining: 0, overBudget: false },
    pullRequests: [{ number: 12, state: 'open', draft: false, ci: 'failure', checks: [fail('unit')] } as never],
  }
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL_ONLY, net)
  on('clock.every', () => new Promise<{ value: undefined }>(() => undefined) as never)
  const ticket = seen.server.find(t => t.key === 'TCK-143') as unknown as { waitsOnBugs?: Waits }
  ticket.waitsOnBugs = [BUG]
  await start($)
  await $.prompt.submit(typed(STARTED.replace('TCK-151', 'TCK-143')))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: still wrong'))
  await claudeMovesToReview($)
  await $.turn.complete(finishTurn(undefined, 'Fixed it and pushed.'))
  await $.turn.complete(finishTurn('agent-2', 'VERDICT: clean'))
  expect(told(seen)).toHaveLength(1)
  expect(asked(seen)).toHaveLength(0)
  delete ticket.waitsOnBugs
  await claudeMovesToReview($)
  await $.turn.complete(finishTurn(undefined, 'Merged the base.'))
  await $.turn.complete(finishTurn('agent-3', 'VERDICT: clean'))
  expect(asked(seen)).toHaveLength(1)
  expect(asked(seen)[0]).toContain('[ci]')
})
