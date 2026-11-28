import { expect, test } from 'claude-code/testing'

import { PRINCIPAL_ONLY, RUN, STARTED, engine, finishTurn, reports, start, typed } from './helpers'
import type { Net } from './helpers'

// TCK-98: a stopped session is told to Claude only when it is this session, and once; plugin prompts that change nothing stop after three.
type Ctx = Parameters<Parameters<typeof test>[1]>[0]
type On = Parameters<Parameters<typeof test>[1]>[1]

const TICK = 'mcp__plugin_tick-it_tickit__set_criterion_checked'
const sent = (seen: ReturnType<typeof engine>) => seen.submitted.slice(1)
const stopped = (code: string) => JSON.stringify({ sessionStopped: { session: 's_abc12345', code, resume: 'report reviewing' } })
const tick = ($: Ctx, n: number) => $.tool.call({ tool: TICK, tool_use_id: `tu-${n}`, repository: 'acme/web-app', key: 'TCK-143', criterion: 'c1', checked: true } as never)

/** A session Tick-it started on TCK-143, its ticket taken. */
const begin = async ($: Ctx, on: On, net: Net = {}, diff: { lines: number; remoteHead?: string } = { lines: 10 }) => {
  net.skip ??= 30_000 // the gaps between the mod's own prompts (TCK-99) pass
  const seen = engine(on, diff, true, {}, net)
  await start($)
  await $.prompt.submit(typed(STARTED.replace('TCK-151', 'TCK-143')))
  return seen
}

/** A session whose ticket is In review: its turn ends check in with Tick-it, whose answer can hand over a `next` instruction every time. */
const beginS = async ($: Ctx, on: On, net: Net = {}, diff: { lines: number; headNow?: string } = { lines: 10 }) => {
  net.skip ??= 30_000 // the gaps between the mod's own prompts (TCK-99) pass
  const seen = engine(on, diff, true, PRINCIPAL_ONLY, net)
  await start($)
  await $.prompt.submit(typed(STARTED.replace('TCK-151', 'TCK-143')))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  return seen
}

/** A turn that ends after Tick-it's check-in answer brought a new instruction, as any future loop would. */
const turn = async ($: Ctx, net: Net, n: number) => {
  net.reportAnswers = [{ waitingOn: 'session', next: `Do thing ${n}.` }]
  await $.turn.complete(finishTurn(undefined, `Nothing has changed ${n}.`))
}

test('a sessionStopped for a different Tick-it session queues no prompt and is a toast only', async ($, on) => {
  const net: Net = { toolResult: JSON.stringify({ sessionStopped: { session: 's_other999', code: 'rounds-exhausted', resume: 'x' } }) }
  const seen = await begin($, on, net)
  for (let i = 0; i < 3; i++) {
    await tick($, i)
    await $.turn.complete(finishTurn(undefined, `Turn ${i}.`))
  }
  expect(sent(seen)).toEqual([])
  expect(seen.toasts.filter(t => t.includes('s_other999') && t.includes('rounds-exhausted'))).toHaveLength(1)
})

test('a sessionStopped for this session queues the prompt once for the same session, code and head', async ($, on) => {
  const net: Net = { toolResult: stopped('rounds-exhausted') }
  const seen = await begin($, on, net)
  for (let i = 0; i < 4; i++) {
    await tick($, i)
    await $.turn.complete(finishTurn(undefined, `Turn ${i}.`))
  }
  expect(sent(seen).filter(t => t.includes('is stopped'))).toHaveLength(1)
})

test('the stopped notice names the code Tick-it sends when there is no reason or note', async ($, on) => {
  const net: Net = { toolResult: stopped('rounds-exhausted') }
  const seen = await begin($, on, net)
  await tick($, 1)
  await $.turn.complete(finishTurn(undefined, 'Ticked.'))
  expect(sent(seen)[0]).toContain('is stopped (rounds-exhausted)')
  expect(sent(seen)[0]).not.toContain('no reason given')
})

test('three plugin-prompt turns in a row that change nothing stop the session and submit no more', async ($, on) => {
  const net: Net = {}
  const seen = await beginS($, on, net)
  for (let i = 1; i <= 6; i++) await turn($, net, i)
  // The first turn was the person's start prompt; the next three began with a plugin prompt, and the third of them stopped the loop.
  expect(sent(seen)).toHaveLength(3)
  const stops = reports(seen).filter(r => r.status === 'stopped' && r.stop !== undefined)
  expect(stops).toHaveLength(1)
  expect(stops[0]).toMatchObject({ stop: { code: 'prompt-loop' }, needsHuman: { kind: 'session-stopped', note: expect.stringContaining('Do thing') } })
})

test('a prompt a person types ends the stop and starts the count again', async ($, on) => {
  const net: Net = {}
  const seen = await beginS($, on, net)
  for (let i = 1; i <= 5; i++) await turn($, net, i)
  expect(sent(seen)).toHaveLength(3)
  await $.prompt.submit(typed('Carry on please.'))
  await turn($, net, 6)
  await turn($, net, 7)
  // The typed prompt is in the list too: three, it, then two plugin prompts.
  expect(sent(seen)).toHaveLength(6)
  expect(reports(seen).filter(r => r.status === 'stopped' && r.stop !== undefined)).toHaveLength(1)
})

test('a turn a person started resets the count, so two loops either side of it do not stop', async ($, on) => {
  const net: Net = {}
  const seen = await beginS($, on, net)
  for (let i = 1; i <= 3; i++) await turn($, net, i)
  await $.prompt.submit(typed('What is going on?'))
  await turn($, net, 4)
  await turn($, net, 5)
  expect(reports(seen).filter(r => r.status === 'stopped' && r.stop !== undefined)).toEqual([])
})

test('a turn that changed the diff resets the count', async ($, on) => {
  const net: Net = {}
  const diff = { lines: 10 }
  const seen = await beginS($, on, net, diff)
  for (let i = 1; i <= 8; i++) {
    diff.lines += 5
    seen.advance(5 * 60_000) // past the gap before the mod's next prompt (TCK-99)
    await turn($, net, i)
  }
  expect(reports(seen).filter(r => r.status === 'stopped' && r.stop !== undefined)).toEqual([])
  expect(sent(seen)).toHaveLength(8)
})

test('a turn that moved HEAD resets the count', async ($, on) => {
  const net: Net = {}
  const diff: { lines: number; headNow?: string } = { lines: 10 }
  const seen = await beginS($, on, net, diff)
  await turn($, net, 1)
  await turn($, net, 2)
  diff.headNow = 'cd34'.repeat(10)
  await turn($, net, 3)
  await turn($, net, 4)
  expect(reports(seen).filter(r => r.status === 'stopped' && r.stop !== undefined)).toEqual([])
})

test('a turn with a tool call that writes resets the count', async ($, on) => {
  const net: Net = {}
  const seen = await beginS($, on, net)
  for (let i = 1; i <= 8; i++) {
    await $.tool.call({ tool: 'NotebookEdit', tool_use_id: `nb${i}`, notebook_path: '/repo/a.ipynb' } as never)
    await turn($, net, i)
  }
  expect(reports(seen).filter(r => r.status === 'stopped' && r.stop !== undefined)).toEqual([])
})

test('an answer that asks to resume ends the stop, so prompts follow again', async ($, on) => {
  const net: Net = {}
  const seen = await beginS($, on, net)
  for (let i = 1; i <= 4; i++) await turn($, net, i)
  expect(sent(seen)).toHaveLength(3)
  // The check-in's answer says to resume.
  net.reportAnswers = [{ resume: true, waitingOn: 'session', next: 'Do thing 5.' }]
  seen.advance(5 * 60_000)
  await $.turn.complete(finishTurn(undefined, 'Nothing has changed 5.'))
  expect(sent(seen).length).toBeGreaterThan(3)
})

const edit = ($: Ctx, n: number) => $.tool.call({ tool: 'NotebookEdit', tool_use_id: `w${n}`, notebook_path: '/repo/a.ipynb' } as never)
const working = (seen: ReturnType<typeof engine>) => reports(seen).filter(r => r.status === 'working')

/** A turn that writes (so its working report goes out) and whose report brings the same instruction every time. */
const again = async ($: Ctx, net: Net, n: number) => {
  net.reportInstructions = ['Merge main in and resolve the conflict.']
  net.skip = 120_000
  await edit($, n)
  await $.turn.complete(finishTurn(undefined, `Turn ${n}.`))
}

test('the same prompt is not submitted again until the diff, HEAD or a typed prompt changes', async ($, on) => {
  const net: Net = {}
  const diff: { lines: number; headNow?: string } = { lines: 10 }
  const seen = await begin($, on, net, diff)
  const count = () => seen.submitted.filter(t => t === 'Merge main in and resolve the conflict.').length
  await again($, net, 1)
  expect(count()).toBe(1)
  await again($, net, 2)
  expect(count()).toBe(1)
  diff.lines = 11
  await again($, net, 3)
  expect(count()).toBe(2)
  await again($, net, 4)
  expect(count()).toBe(2)
  diff.headNow = 'cd34'.repeat(10)
  await again($, net, 5)
  expect(count()).toBe(3)
  await $.prompt.submit(typed('Anything new?'))
  await again($, net, 6)
  expect(count()).toBe(4)
})

test('a stopped session submits no prompt and sends no working report until a person types', async ($, on) => {
  const net: Net = {}
  const seen = await beginS($, on, net)
  for (let i = 1; i <= 4; i++) await turn($, net, i)
  const before = { working: working(seen).length, sent: sent(seen).length }
  net.skip = 120_000
  await edit($, 9)
  await turn($, net, 5)
  expect(working(seen)).toHaveLength(before.working)
  expect(sent(seen)).toHaveLength(before.sent)
  await $.prompt.submit(typed('Carry on.'))
  await turn($, net, 6)
  expect(sent(seen).length).toBeGreaterThan(before.sent + 1)
})

test('a turn that wrote nothing, changed no lines and moved no HEAD sends no working report; progress sends one', async ($, on) => {
  const net: Net = { skip: 120_000 }
  const diff = { lines: 10 }
  const seen = await begin($, on, net, diff)
  await $.turn.complete(finishTurn(undefined, 'First.'))
  const first = working(seen).length
  net.skip = 120_000
  await $.turn.complete(finishTurn(undefined, 'Nothing changed.'))
  expect(working(seen)).toHaveLength(first)
  diff.lines = 12
  net.skip = 120_000
  await $.turn.complete(finishTurn(undefined, 'Changed lines.'))
  expect(working(seen)).toHaveLength(first + 1)
  net.skip = 120_000
  await edit($, 1)
  await $.turn.complete(finishTurn(undefined, 'Wrote a file.'))
  expect(working(seen)).toHaveLength(first + 2)
})

test('a sessionStopped with a reason shows the reason, not the code', async ($, on) => {
  const net: Net = { toolResult: JSON.stringify({ sessionStopped: { session: 's_abc12345', code: 'rounds-exhausted', reason: 'Three rounds used' } }) }
  const seen = await begin($, on, net)
  await tick($, 1)
  await $.turn.complete(finishTurn(undefined, 'Ticked.'))
  expect(sent(seen)[0]).toContain('is stopped (Three rounds used)')
  expect(sent(seen)[0]).not.toContain('rounds-exhausted')
})

test('two plugin-prompt turns that change nothing do not stop the session', async ($, on) => {
  const net: Net = {}
  const seen = await beginS($, on, net)
  for (let i = 1; i <= 3; i++) await turn($, net, i)
  expect(sent(seen)).toHaveLength(3)
  expect(reports(seen).filter(r => r.status === 'stopped' && r.stop !== undefined)).toEqual([])
})

test('a person typing the text of the mod\'s own prompt a second time is a person', async ($, on) => {
  const net: Net = {}
  const seen = await beginS($, on, net)
  for (let i = 1; i <= 2; i++) await turn($, net, i)
  const own = sent(seen)[1] ?? ''
  expect(own).not.toBe('')
  await $.prompt.submit(typed(own))
  for (let i = 3; i <= 4; i++) await turn($, net, i)
  expect(reports(seen).filter(r => r.status === 'stopped' && r.stop !== undefined)).toEqual([])
})

test('after Tick-it says this session is stopped and the notice went out, no prompt and no working report follow until a person types', async ($, on) => {
  const net: Net = { toolResult: stopped('rounds-exhausted') }
  const seen = await begin($, on, net)
  await tick($, 1)
  await edit($, 1)
  await $.turn.complete(finishTurn(undefined, 'Ticked.'))
  expect(sent(seen).filter(t => t.includes('is stopped'))).toHaveLength(1)
  const workingBefore = working(seen).length
  net.reportInstructions = ['Merge main in and resolve the conflict.']
  net.skip = 120_000
  await edit($, 2)
  await $.turn.complete(finishTurn(undefined, 'Wrote more.'))
  expect(sent(seen).filter(t => t.includes('Merge main'))).toEqual([])
  expect(working(seen)).toHaveLength(workingBefore)
  await $.prompt.submit(typed('Carry on.'))
  await again($, net, 3)
  expect(sent(seen).filter(t => t.includes('Merge main')).length).toBeGreaterThan(0)
})
