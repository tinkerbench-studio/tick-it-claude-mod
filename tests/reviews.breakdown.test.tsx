import { expect, test } from 'claude-code/testing'

import { PANE, PRINCIPAL, RUN, STARTED, engine, finishTurn, start, typed, reports } from './helpers'
import type { Net } from './helpers'
import type { EngineInterface, On } from 'claude-code'

// TCM-204: a fix pushed before a suggested breakdown is reviewed once before the breakdown is offered.
const SUGGESTION = 'Tick-it suggests breaking TCK-143 down: its last 3 review rounds in a row each ended with blocking findings. Do not start another fix round.'
const FIX = 'cd34'.repeat(10)

/** Round 1 blocks, the breakdown is suggested, and the fix turn ends with HEAD at `head` (round 1's own when left out). */
async function fixed($: EngineInterface, on: On, head?: string) {
  const diff: { lines: number; headNow?: string; remoteHead?: string } = { lines: 10 }
  const net: Net = {}
  const seen = engine(on, diff, true, PRINCIPAL, net)
  await start($)
  await $.prompt.submit(typed(STARTED.replace('TCK-151', 'TCK-143')))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  net.reportInstructions = [SUGGESTION]
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: still wrong'))
  if (head !== undefined) diff.headNow = head
  await $.turn.complete(finishTurn(undefined, 'Tried to fix it.'))
  return seen
}

const offers = (seen: Awaited<ReturnType<typeof fixed>>) => seen.submitted.filter(t => t.includes('Tick-it suggests breaking TCK-143'))

test('with a breakdown suggested and HEAD moved since the last reviewed round, one review round runs before any offer', async ($, on) => {
  const seen = await fixed($, on, FIX)
  expect(seen.spawned).toHaveLength(2)
  expect(seen.spawned[1]?.description).toContain('round 2')
  expect(offers(seen)).toEqual([])
})

test('a clean round after the suggestion finishes the ticket as any clean round does, and offers no breakdown', async ($, on) => {
  const seen = await fixed($, on, FIX)
  await $.turn.complete(finishTurn('agent-2', 'VERDICT: clean'))
  expect(seen.server.find(t => t.key === 'TCK-143')?.status).toBe('Done')
  await $.turn.complete(finishTurn(undefined, 'All done.'))
  expect(offers(seen)).toEqual([])
  expect(seen.spawned).toHaveLength(2)
})

test('a blocking round after the suggestion offers the breakdown and starts no fix round', async ($, on) => {
  const seen = await fixed($, on, FIX)
  const asked = seen.submitted.length
  await $.turn.complete(finishTurn('agent-2', 'BLOCKING: still wrong'))
  expect(seen.submitted.slice(asked)).toEqual([SUGGESTION])
  expect(reports(seen).some(r => r.status === 'stopped' && r.summary?.startsWith('Breakdown suggested for TCK-143 after 2 rounds'))).toBe(true)
  await $.turn.complete(finishTurn(undefined, 'Offered the breakdown.'))
  expect(seen.spawned).toHaveLength(2)
  expect(offers(seen)).toHaveLength(1)
  expect(seen.server.find(t => t.key === 'TCK-143')?.status).toBe('In review')
})

test('with HEAD unchanged the breakdown is offered at once, with no further round', async ($, on) => {
  const seen = await fixed($, on)
  expect(seen.spawned).toHaveLength(1)
  expect(offers(seen)).toEqual([SUGGESTION])
  expect(reports(seen).some(r => r.status === 'stopped' && r.summary?.startsWith('Breakdown suggested for TCK-143 after 1 rounds'))).toBe(true)
})

test('a clean round with a check still to tick asks for the tick, and that turn offers no breakdown', async ($, on) => {
  const diff: { lines: number; headNow?: string } = { lines: 10 }
  const net: Net = {}
  const seen = engine(on, diff, true, PRINCIPAL, net)
  await start($)
  await $.prompt.submit(typed(STARTED.replace('TCK-151', 'TCK-143')))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  net.reportInstructions = [SUGGESTION]
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: still wrong'))
  diff.headNow = FIX
  await $.turn.complete(finishTurn(undefined, 'Tried to fix it.'))
  net.acceptanceItems = true
  await $.turn.complete(finishTurn('agent-2', 'VERDICT: clean'))
  expect(seen.submitted.at(-1)).toContain('acceptance checks are not ticked')
  await $.turn.complete(finishTurn(undefined, 'Could not tick them.'))
  expect(offers(seen)).toEqual([])
})

test('a round that started no reviewer here takes the reviewed head from Tick-it, so a fix after it is still reviewed', async ($, on) => {
  const diff: { lines: number; headNow?: string } = { lines: 10 }
  const failing = { number: 12, state: 'open' as const, draft: false, ci: 'failure' as const }
  const net: Net = {
    timeline: [{ type: 'review', round: 1, at: '2026-11-01T10:00:00Z', pastLimit: false, pastBudget: false, agents: [{ skill: 'principal', blocking: 0, optional: 0, verdicts: [], headSha: 'ab12'.repeat(10) }] }],
    pullRequests: [failing as never],
  }
  const seen = engine(on, diff, true, PRINCIPAL, net)
  await start($)
  await $.prompt.submit(typed(STARTED.replace('TCK-151', 'TCK-143')))
  seen.server.find(t => t.key === 'TCK-143')!.status = 'In review'
  await $.turn.complete(finishTurn(undefined, 'Moved it to In review.'))
  expect(seen.spawned).toHaveLength(0)
  expect(seen.submitted.at(-1)).toContain('[ci]')

  // r reports the fix round, and Tick-it's answer to that report carries the suggestion.
  net.reportInstructions = [SUGGESTION]
  const ui = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  await ui.press({ key: 'review-again' })
  diff.headNow = FIX
  net.pullRequests = [{ ...failing, ci: 'success', headSha: FIX } as never]
  await $.turn.complete(finishTurn(undefined, 'Fixed CI.'))
  expect(seen.spawned).toHaveLength(1)
  await ui.unmount()
})

for (const [name, pr, noHeadSha] of [
  ['waits on a bug for its failing check', { checks: [{ name: 'unit', result: 'failure', failure: 'FAIL a test' }] }, false],
  ['has CI it cannot confirm', {}, true],
] as const) {
  test(`a round after the suggestion whose pull request ${name} stops with no offer, and r starts the next round`, async ($, on) => {
    const diff: { lines: number; headNow?: string } = { lines: 10 }
    const net: Net = {}
    const seen = engine(on, diff, true, PRINCIPAL, net)
    ;(seen.server.find(t => t.key === 'TCK-143') as unknown as { waitsOnBugs: unknown }).waitsOnBugs = [{ key: 'TCK-900', check: 'unit' }]
    await start($)
    await $.prompt.submit(typed(STARTED.replace('TCK-151', 'TCK-143')))
    await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
    net.reportInstructions = [SUGGESTION]
    await $.turn.complete(finishTurn('agent-1', 'BLOCKING: still wrong'))
    diff.headNow = FIX
    await $.turn.complete(finishTurn(undefined, 'Tried to fix it.'))
    net.noHeadSha = noHeadSha
    net.pullRequests = [{ number: 12, state: 'open', draft: false, ci: 'failure', ...(noHeadSha ? {} : { headSha: FIX }), ...pr } as never]
    await $.turn.complete(finishTurn('agent-2', 'VERDICT: clean'))
    expect(reports(seen).at(-1)).toMatchObject({ status: 'stopped' })
    // r reads the pull request again: a suggestion still pending would be offered at that turn's end in place of the round.
    const ui = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
    await ui.press({ key: 'review-again' })
    await $.turn.complete(finishTurn(undefined, 'Nothing to do.'))
    expect(offers(seen)).toEqual([])
    expect(reports(seen).some(r => r.summary === 'Review round 3.')).toBe(true)
    await ui.unmount()
  })
}
