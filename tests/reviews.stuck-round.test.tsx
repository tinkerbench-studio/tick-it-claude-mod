import { expect, test } from 'claude-code/testing'

import { RUN, SKILLS, STARTED, engine, finishTurn, reports, start, typed } from './helpers'
import type { Net } from './helpers'

// A `running` round verdict is followed only while something here is still to answer (TCK-173): a time-boxed run is never sent to Tick-it, so nothing else would settle the round.
type Ctx = Parameters<Parameters<typeof test>[1]>[0]
type On = Parameters<Parameters<typeof test>[1]>[1]

const PRINCIPAL = { '.tick-it/skills/principal/SKILL.md': SKILLS['.tick-it/skills/principal/SKILL.md'] ?? '' }
const TWO = { ...PRINCIPAL, '.tick-it/skills/security/SKILL.md': SKILLS['.tick-it/skills/security/SKILL.md'] ?? '' }
const WITH_TESTS = { ...PRINCIPAL, '.tick-it/skills/tests/SKILL.md': '---\nname: tests\ndescription: Runs the checks\nmodel: claude-sonnet-5-5\n---\nRead the CI result.' }

/** A session Tick-it started on TCK-143, its review begun by /tick-it done, where every record_runs answer says the round is `running`. `pass` moves the clock and fires the minute timers. */
const begin = async ($: Ctx, on: On, skills: Record<string, string> = TWO, net: Net = {}) => {
  const waits: (() => void)[] = []
  on('clock.every', () => new Promise<{ value: undefined }>(resolve => void waits.push(() => resolve({ value: undefined }))) as never)
  const seen = engine(on, { lines: 10 }, true, skills, { recordExtra: { roundVerdict: 'running' }, ...net })
  await start($)
  await $.prompt.submit(typed(STARTED.replace('TCK-151', 'TCK-143')))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  const pass = async (ms: number) => {
    seen.advance(ms)
    for (const one of waits.splice(0)) one()
    await new Promise(resolve => setTimeout(resolve, 30))
  }
  return { seen, pass }
}

type Seen = ReturnType<typeof engine>
const stops = (seen: Seen) => reports(seen).filter(r => r.status === 'stopped' && r.stop !== undefined)
/** The prompts the mod submitted after the one that started the session. */
const sent = (seen: Seen) => seen.submitted.slice(1)

test('a time-boxed last reviewer after a running verdict stops the round with a no-clean-round need', async ($, on) => {
  const { seen, pass } = await begin($, on)
  expect(seen.spawned).toHaveLength(2)
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(stops(seen)).toEqual([])
  await pass(11 * 60_000)
  expect(stops(seen)).toHaveLength(1)
  expect(stops(seen)[0]).toMatchObject({ stop: { code: 'reviewer-no-verdict', skills: ['security'], round: 1, failure: 'run-failed' }, needsHuman: { kind: 'no-clean-round', note: expect.stringContaining('time-box') } })
  expect(reports(seen).at(-1)?.status).toBe('stopped')
  expect(sent(seen)).toEqual([])
})

test("a time-boxed last reviewer after a running verdict starts a fix round with the other reviewer's finding", async ($, on) => {
  const { seen, pass } = await begin($, on)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: hooks/a.ts:1 wrong'))
  expect(sent(seen)).toEqual([])
  await pass(11 * 60_000)
  expect(sent(seen)).toHaveLength(1)
  expect(sent(seen)[0]).toContain('hooks/a.ts:1 wrong')
  expect(reports(seen).at(-1)?.status).toBe('fixing')
  expect(stops(seen)).toEqual([])
})

test('reviewers that never answer are ended, and the round stops with a no-clean-round need', async ($, on) => {
  const { seen, pass } = await begin($, on)
  await pass(11 * 60_000)
  expect(stops(seen)).toHaveLength(1)
  expect(stops(seen)[0]).toMatchObject({ stop: { code: 'reviewer-no-verdict', skills: ['principal', 'security'], failure: 'run-failed' }, needsHuman: { kind: 'no-clean-round' } })
  expect(sent(seen)).toEqual([])
})

test('a running verdict does not settle the round while a reviewer is still running', async ($, on) => {
  const { seen, pass } = await begin($, on)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: hooks/a.ts:1 wrong'))
  await pass(5 * 60_000)
  expect(sent(seen)).toEqual([])
  expect(stops(seen)).toEqual([])
  expect(reports(seen).at(-1)?.status).toBe('reviewing')
})

test('a running verdict does not settle the round while a reviewer still waits for CI', async ($, on) => {
  const { seen, pass } = await begin($, on, WITH_TESTS, { pullRequests: [{ number: 12, state: 'open', draft: false, ci: 'pending', behind: false, headSha: 'ab12'.repeat(10) }] })
  expect(seen.spawned).toHaveLength(1)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: hooks/a.ts:1 wrong'))
  await pass(5 * 60_000)
  expect(sent(seen)).toEqual([])
  expect(stops(seen)).toEqual([])
  expect(reports(seen).at(-1)?.status).toBe('reviewing')
})
