import { expect, test } from 'claude-code/testing'

import { LIMITS } from '../hooks/limits'
import { PANE, PRINCIPAL_ONLY, RUN, STARTED, engine, finishTurn, reports, start, typed } from './helpers'
import type { Net } from './helpers'

// TCK-99: the runaway backstops on the one gate for the mod's own prompts.
type Ctx = Parameters<Parameters<typeof test>[1]>[0]
type On = Parameters<Parameters<typeof test>[1]>[1]

/** A session Tick-it started, its ticket In review: its turn ends check in with Tick-it, whose answer can hand over a `next` every time. */
const begin = async ($: Ctx, on: On, net: Net = {}) => {
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL_ONLY, net)
  await start($)
  await $.prompt.submit(typed(STARTED.replace('TCK-151', 'TCK-143')))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  return seen
}
const edit = ($: Ctx, n: number) => $.tool.call({ tool: 'NotebookEdit', tool_use_id: `w${n}`, notebook_path: '/repo/a.ipynb' } as never)
/** A turn that wrote something (so TCK-98's loop breaker stays quiet) and whose check-in brings a new instruction. */
const turn = async ($: Ctx, net: Net, n: number) => {
  net.reportAnswers = [{ waitingOn: 'session', next: `Do thing ${n}.` }]
  await edit($, n)
  await $.turn.complete(finishTurn(undefined, `Turn ${n}.`))
}
const stops = (seen: ReturnType<typeof engine>) => reports(seen).filter(r => r.status === 'stopped' && r.stop !== undefined)
const MIN = 60_000

test('the gate allows the hourly limit with gaps, then stops with prompt-rate and a session-stopped need; a typed prompt resets it', async ($, on) => {
  const net: Net = {}
  const seen = await begin($, on, net)
  const own = () => seen.submitted.filter(t => t.startsWith('Do thing'))
  // A turn right after the last one is held for the gap: nothing more is submitted.
  await turn($, net, 1)
  await turn($, net, 2)
  expect(own()).toHaveLength(1)
  for (let i = 3; i <= 12; i++) {
    seen.advance(5 * MIN)
    await turn($, net, i)
  }
  expect(own()).toHaveLength(LIMITS.promptsPerHour)
  expect(stops(seen)).toHaveLength(1)
  expect(stops(seen)[0]).toMatchObject({ stop: { code: 'prompt-rate' }, needsHuman: { kind: 'session-stopped' } })
  seen.advance(5 * MIN)
  await turn($, net, 13)
  expect(own()).toHaveLength(LIMITS.promptsPerHour)
  await $.prompt.submit(typed('Carry on.'))
  seen.advance(5 * MIN)
  await turn($, net, 14)
  expect(own()).toHaveLength(LIMITS.promptsPerHour + 1)
})

test('main-loop turns past the spend ceiling stop with spend-cap and submit nothing more', async ($, on) => {
  const net: Net = {}
  const seen = await begin($, on, net)
  // Each turn is priced at $0.23 (claude-opus-5-5 usage of finishTurn), so the 22nd passes $5.
  for (let i = 1; i <= 25; i++) await $.turn.complete(finishTurn(undefined, `Spent ${i}.`))
  expect(stops(seen)).toHaveLength(1)
  expect(stops(seen)[0]).toMatchObject({ stop: { code: 'spend-cap' }, needsHuman: { kind: 'session-stopped' } })
  const before = { submitted: seen.submitted.length, reports: reports(seen).length }
  seen.advance(5 * MIN)
  await turn($, net, 1)
  expect(seen.submitted).toHaveLength(before.submitted)
  expect(reports(seen)).toHaveLength(before.reports)
})

test('a session Tick-it started stops with time-limit after the build limit since the last typed prompt', async ($, on) => {
  const net: Net = {}
  const seen = await begin($, on, net)
  seen.advance(LIMITS.buildMs + MIN)
  await turn($, net, 1)
  expect(stops(seen)).toHaveLength(1)
  expect(stops(seen)[0]).toMatchObject({ stop: { code: 'time-limit' } })
  expect(seen.submitted.filter(t => t.startsWith('Do thing'))).toEqual([])
})

test('a backstop stop Tick-it did not take is kept and sent again with its need', async ($, on) => {
  const net: Net = {}
  const seen = await begin($, on, net)
  seen.advance(LIMITS.buildMs + MIN)
  net.reportFails = 1
  await turn($, net, 1)
  expect(stops(seen)).toHaveLength(1)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'sync' })
  expect(stops(seen)).toHaveLength(2)
  expect(stops(seen)[1]).toMatchObject({ stop: { code: 'time-limit' }, needsHuman: { kind: 'session-stopped' } })
})

test('a halt answered to a report leaves the session stopped, not working, once the report is done', async ($, on) => {
  const net: Net = {}
  const seen = await begin($, on, net)
  net.reportAnswers = [{ halt: true }]
  await edit($, 1)
  await $.turn.complete(finishTurn(undefined, 'Turn 1.'))
  expect(stops(seen)).toHaveLength(1)
  expect(reports(seen).at(-1)).toMatchObject({ status: 'stopped', stop: { code: 'halted' } })
})

test('a session within the build limit is not stopped', async ($, on) => {
  const net: Net = {}
  const seen = await begin($, on, net)
  seen.advance(LIMITS.buildMs - 10 * MIN)
  await turn($, net, 1)
  expect(stops(seen)).toEqual([])
})

test('a session waiting on an approval is exempt from the time limit while it waits', async ($, on) => {
  const seen = engine(on, { lines: 0 }, true, PRINCIPAL_ONLY)
  await start($)
  await $.prompt.submit(typed(STARTED))
  await $.tool.call({ tool: 'mcp__plugin_tick-it_tickit__request_review', tool_use_id: 'tu-r', repository: 'acme/web-app', key: 'TCK-151', session: 's_abc12345' } as never)
  seen.advance(LIMITS.buildMs + 60 * MIN)
  await $.turn.complete(finishTurn(undefined, 'Read the page again.'))
  expect(stops(seen)).toEqual([])
})

test('a Tick-it answer carrying halt stops with halted and the reason, and nothing is submitted or reported until a person types', async ($, on) => {
  const net: Net = {}
  const seen = await begin($, on, net)
  net.reportAnswers = [{ halt: 'Released by a person', waitingOn: 'session', next: 'Do thing 1.' }]
  await edit($, 1)
  await $.turn.complete(finishTurn(undefined, 'Turn 1.'))
  expect(stops(seen)).toHaveLength(1)
  expect(stops(seen)[0]).toMatchObject({ stop: { code: 'halted' }, needsHuman: { note: expect.stringContaining('Released by a person') } })
  const before = { submitted: seen.submitted.length, reports: reports(seen).length }
  for (let i = 2; i <= 4; i++) {
    seen.advance(5 * MIN)
    await turn($, net, i)
  }
  expect(seen.submitted).toHaveLength(before.submitted)
  expect(reports(seen)).toHaveLength(before.reports)
  // A typed prompt ends it.
  net.reportAnswers = [{}]
  await $.prompt.submit(typed('Carry on.'))
  await edit($, 5)
  await $.turn.complete(finishTurn(undefined, 'Turn 5.'))
  expect(reports(seen).length).toBeGreaterThan(before.reports)
})

test('200 turn ends with mixed Tick-it answers submit at most the hourly limit and end stopped', async ($, on) => {
  const net: Net = {}
  const seen = await begin($, on, net)
  const before = seen.submitted.length
  for (let i = 1; i <= 200; i++) {
    // The fixed set: an instruction, a resume, a move that is not the session's, a refusal, a conflict instruction.
    const kind = i % 5
    net.reportAnswers = kind === 0 ? [{ waitingOn: 'session', next: `Do ${i}.` }] : kind === 1 ? [{ resume: true, waitingOn: 'session', next: `Again ${i}.` }] : kind === 2 ? [{ waitingOn: 'queue' }] : [{ waitingOn: 'session', next: `Then ${i}.` }]
    if (kind === 3) net.reportFails = 1
    if (kind === 4) net.reportInstructions = ['Merge main in and resolve the conflict.']
    if (i % 2 === 0) await edit($, i)
    seen.advance(30_000)
    await $.turn.complete(finishTurn(undefined, `Turn ${i}.`))
  }
  expect(seen.submitted.length - before).toBeLessThanOrEqual(LIMITS.promptsPerHour)
  expect(reports(seen).at(-1)).toMatchObject({ status: 'stopped' })
})

test('the stewarding pane shows the auto-prompts of the last hour and the unattended spend against the ceiling, and the stop', async ($, on) => {
  const net: Net = {}
  const seen = await begin($, on, net)
  await turn($, net, 1)
  const text = async () => {
    const pane = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
    // The pane's lines are read asynchronously: look again until the section has the line, so the read is not a race.
    let found = ''
    for (let tries = 0; tries < 40 && !found.includes('Auto-prompts'); tries++) {
      found = (await pane.find({ key: 'steward' }))?.text ?? ''
      if (!found.includes('Auto-prompts')) await new Promise(resolve => setTimeout(resolve, 25))
    }
    await pane.unmount()
    return found
  }
  // One prompt of its own, and the first turn's cost ($0.23) so far.
  expect(await text()).toContain(`Auto-prompts in the last hour: 1/${LIMITS.promptsPerHour} · unattended spend $0.`)
  expect(await text()).toContain(`/$${LIMITS.spendCeilingUsd.toFixed(2)}`)
  expect(await text()).not.toContain('stopped')
  seen.advance(LIMITS.buildMs + MIN)
  await turn($, net, 2)
  expect(await text()).toContain('stopped (time-limit)')
})

// TCK-135: a ticket spending cap warns and never stops the session.
test('a Tick-it answer whose halt names a spending cap warns and the session goes on', async ($, on) => {
  const net: Net = {}
  const seen = await begin($, on, net)
  net.reportAnswers = [{ halt: { reason: 'The ticket reached its spending cap of $20', cap: { figure: 20, spent: 21 } }, waitingOn: 'session', next: 'Do thing 1.' }]
  await edit($, 1)
  await $.turn.complete(finishTurn(undefined, 'Turn 1.'))
  expect(stops(seen)).toHaveLength(0)
  expect(seen.toasts.some(t => t.includes('spending cap was reached'))).toBe(true)
  expect(seen.submitted).toContain('Do thing 1.')
})

test('a halt string that names a spending cap warns; any other halt still stops', async ($, on) => {
  const net: Net = {}
  const seen = await begin($, on, net)
  net.reportAnswers = [{ halt: 'The ticket reached its spending cap', waitingOn: 'session', next: 'Do thing 1.' }]
  await edit($, 1)
  await $.turn.complete(finishTurn(undefined, 'Turn 1.'))
  expect(stops(seen)).toHaveLength(0)
  net.reportAnswers = [{ halt: { reason: 'Released by a person' }, waitingOn: 'session', next: 'Do thing 2.' }]
  await edit($, 2)
  await $.turn.complete(finishTurn(undefined, 'Turn 2.'))
  expect(stops(seen)[0]).toMatchObject({ stop: { code: 'halted' } })
})
