import { expect, test } from 'claude-code/testing'

import { PANE, RUN, SKILLS, engine, finishTurn, reports, start } from './helpers'

// TCK-138: a reviewer that gave no verdict is told why, and a missing VERDICT line is asked for before the reviewer runs again.
const PRINCIPAL = { '.tick-it/skills/principal/SKILL.md': SKILLS['.tick-it/skills/principal/SKILL.md'] ?? '' }
const needs = (seen: ReturnType<typeof engine>) => seen.ticketCalls.filter(c => c.tool === 'set_needs_human')
const stops = (seen: ReturnType<typeof engine>) => reports(seen).filter(r => r.status === 'stopped' && r.stop !== undefined)
const status = (seen: ReturnType<typeof engine>) => seen.server.find(t => t.key === 'TCK-143')?.status
const FINDINGS = 'OPTIONAL: hooks/a.ts:3 rename this\nOPTIONAL: hooks/b.ts:9 add a test\nThe change is otherwise sound.'

const toReview = async ($: Parameters<typeof start>[0] & { command: { run: (e: never) => Promise<unknown> } }) => {
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' } as never)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' } as never)
}

test('an answer with findings but no VERDICT line is asked once for the verdict line, and the reviewer is not run again when that gives one', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL)
  await toReview($)
  await $.turn.complete(finishTurn('agent-1', FINDINGS))
  expect(seen.spawned).toHaveLength(2)
  const ask = seen.spawned[1]?.prompt ?? ''
  expect(ask).toContain('ended with no "VERDICT:" line')
  expect(ask).toContain('OPTIONAL: hooks/b.ts:9 add a test')
  expect(ask.length).toBeLessThan((seen.spawned[0]?.prompt ?? '').length)
  await $.turn.complete(finishTurn('agent-2', `${FINDINGS}\nVERDICT: clean`))
  expect(seen.spawned).toHaveLength(2)
  expect(status(seen)).toBe('Done')
  expect(needs(seen)).toEqual([])
})

test('an answer that gives no verdict after the one request is run again in full once, and a second failure stops with no-verdict-line and the last 3 lines', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL)
  await toReview($)
  await $.turn.complete(finishTurn('agent-1', FINDINGS))
  await $.turn.complete(finishTurn('agent-2', `${FINDINGS}\nStill no verdict line.`))
  expect(seen.spawned).toHaveLength(3)
  expect(seen.spawned[2]?.prompt).toBe(seen.spawned[0]?.prompt)
  expect(stops(seen)).toHaveLength(0)
  await $.turn.complete(finishTurn('agent-3', 'a\nb\nOPTIONAL: x/y.ts:1 one\nThe last words.\nOne more.'))
  expect(seen.spawned).toHaveLength(3)
  expect(stops(seen)).toHaveLength(1)
  expect(stops(seen)[0]).toMatchObject({ stop: { code: 'reviewer-no-verdict', skills: ['principal'], failure: 'no-verdict-line' }, needsHuman: { kind: 'no-clean-round', note: expect.stringContaining('Last lines: OPTIONAL: x/y.ts:1 one | The last words. | One more.') } })
  expect(status(seen)).toBe('In review')
})

test('a run whose turn did not end with an answer stops with run-failed', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL)
  await toReview($)
  await $.turn.complete({ ...finishTurn('agent-1', FINDINGS), reason: 'error' as never })
  expect(seen.spawned).toHaveLength(2)
  await $.turn.complete({ ...finishTurn('agent-2', FINDINGS), reason: 'error' as never })
  expect(stops(seen)[0]).toMatchObject({ stop: { code: 'reviewer-no-verdict', failure: 'run-failed' } })
})

const report = async ($: Parameters<typeof start>[0] & { command: { run: (e: never) => Promise<{ text?: string }> } }) => (await $.command.run({ ...RUN, command: 'tick-it', args: 'reviews TCK-143' } as never)).text ?? ''

test('a reviewer run that has used 10 minutes is ended as failed (run-failed, time-box) when r is pressed', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL)
  await toReview($)
  expect(await report($ as never)).toContain('running')
  seen.advance(11 * 60_000)
  const ui = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  await ui.press({ key: 'review-again' })
  const text = await report($ as never)
  expect(text).toContain('✗ principal')
  expect(text).not.toContain('running')
  expect(seen.spawned).toHaveLength(1)
  await ui.unmount()
})

test('a run under 10 minutes is left running', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL)
  await toReview($)
  seen.advance(5 * 60_000)
  const ui = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  await ui.press({ key: 'review-again' })
  expect(await report($ as never)).toContain('running')
  await ui.unmount()
})

test('the timer ends a stuck reviewer past 10 minutes with no other event, and the round stops with run-failed and the time-box in the note', async ($, on) => {
  const waits: (() => void)[] = []
  on('clock.every', () => new Promise<{ value: undefined }>(resolve => waits.push(() => resolve({ value: undefined }))) as never)
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL)
  await toReview($)
  expect(waits).toHaveLength(1)
  // Under 10 minutes: the minute passes and the reviewer is left running.
  seen.advance(5 * 60_000)
  waits.shift()?.()
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(stops(seen)).toHaveLength(0)
  seen.advance(6 * 60_000)
  waits.shift()?.()
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(stops(seen)).toHaveLength(1)
  expect(stops(seen)[0]).toMatchObject({ stop: { code: 'reviewer-no-verdict', skills: ['principal'], failure: 'run-failed' }, needsHuman: { kind: 'no-clean-round', note: expect.stringContaining('Cause: run-failed, time-box.') } })
  expect(seen.spawned).toHaveLength(1)
})

// TCK-174: the tests reviewer runs the checks, so it has 20 minutes where the others have 10.
const TESTS = { '.tick-it/skills/tests/SKILL.md': '---\nname: tests\ndescription: Runs the checks\n---\nRun them.' }

/** The mod's once-a-minute timer, held until `tick` fires it after `minutes`. */
const timed = (on: Parameters<typeof engine>[0]) => {
  const waits: (() => void)[] = []
  on('clock.every', () => new Promise<{ value: undefined }>(resolve => waits.push(() => resolve({ value: undefined }))) as never)
  const seen = engine(on, { lines: 10 }, true, TESTS)
  const tick = async (minutes: number) => {
    seen.advance(minutes * 60_000)
    waits.shift()?.()
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  return { seen, tick }
}

test('a tests reviewer that takes 13 minutes is not ended and its verdict is recorded', async ($, on) => {
  const { seen, tick } = timed(on)
  await toReview($)
  await tick(13)
  expect(stops(seen)).toHaveLength(0)
  expect(await report($ as never)).toContain('running')
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(await report($ as never)).toContain('✓ tests')
  expect(status(seen)).toBe('Done')
  expect(needs(seen)).toEqual([])
})

test('the tests reviewer run again after a failed turn has 20 minutes too', async ($, on) => {
  const { seen, tick } = timed(on)
  await toReview($)
  await $.turn.complete({ ...finishTurn('agent-1', ''), reason: 'error' as never })
  expect(seen.spawned).toHaveLength(2)
  await tick(13)
  expect(stops(seen)).toHaveLength(0)
  expect(await report($ as never)).toContain('running')
})

test('a tests reviewer that never answers is ended at 20 minutes and the round stops with a no-clean-round need', async ($, on) => {
  const { seen, tick } = timed(on)
  await toReview($)
  await tick(19)
  expect(stops(seen)).toHaveLength(0)
  await tick(1)
  expect(stops(seen)).toHaveLength(1)
  expect(stops(seen)[0]).toMatchObject({ stop: { code: 'reviewer-no-verdict', skills: ['tests'], failure: 'run-failed' }, needsHuman: { kind: 'no-clean-round', note: expect.stringContaining('Cause: run-failed, time-box.') } })
  expect(seen.spawned).toHaveLength(1)
  expect(status(seen)).toBe('In review')
})
