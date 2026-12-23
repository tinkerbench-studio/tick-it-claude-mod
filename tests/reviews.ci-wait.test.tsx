import { expect, test } from 'claude-code/testing'

import { PANE, RUN, SKILLS, engine, finishTurn, reports, start, typed, STARTED } from './helpers'
import type { Net } from './helpers'

// A round started while CI on the pull request head is pending holds the tests reviewer back until CI finishes (TCK-157).
type Ctx = Parameters<Parameters<typeof test>[1]>[0]
type On = Parameters<Parameters<typeof test>[1]>[1]

const PRINCIPAL = { '.tick-it/skills/principal/SKILL.md': SKILLS['.tick-it/skills/principal/SKILL.md'] ?? '' }
const TESTS = { '.tick-it/skills/tests/SKILL.md': '---\nname: tests\ndescription: Runs the checks\nmodel: claude-sonnet-5-5\n---\nRead the CI result.' }
const BOTH = { ...PRINCIPAL, ...TESTS }
const HEAD = 'ab12'.repeat(10)
const MOVED = 'ef56'.repeat(10)
type Pr = { number: number; state: string; draft: boolean; ci: string | null; behind: boolean; headSha?: string }

/** The mocked clock: each `clock.every` wait stays pending until the test lets a minute pass, for every timer at once. */
const minutes = (on: On) => {
  const waits: (() => void)[] = []
  on('clock.every', () => new Promise<{ value: undefined }>(resolve => void waits.push(() => resolve({ value: undefined }))) as never)
  return async () => {
    for (const pass of waits.splice(0)) pass()
    await new Promise(resolve => setTimeout(resolve, 30))
  }
}

/** /tick-it done on TCK-143 with pull request #12 at the checked-out commit, its CI as given. */
const done = async ($: Ctx, on: On, skills: Record<string, string> = BOTH, extra: Partial<Net> = {}) => {
  const diff: { lines: number; headNow?: string; dirty?: boolean } = { lines: 10 }
  const pr: Pr = { number: 12, state: 'open', draft: false, ci: 'pending', behind: false, headSha: HEAD }
  const net: Net = { pullRequests: [pr], ...extra }
  const seen = engine(on, diff, true, skills, net)
  const pass = minutes(on)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  return { seen, net, pr, pass, diff }
}

type Seen = ReturnType<typeof engine>
const started = (seen: Seen) => seen.spawned.map(s => s.description)
const runs = (seen: Seen) => seen.recorded.flatMap(r => r.args.runs) as { skill?: string; round?: number; status?: string; notApplicable?: string }[]
const needs = (seen: Seen) => seen.ticketCalls.filter(c => c.tool === 'set_needs_human').map(c => c.args)
const status = (seen: Seen) => seen.server.find(t => t.key === 'TCK-143')?.status
const ROUND1 = (skill: string) => `tick-it review: ${skill} on TCK-143, round 1`

test('with CI pending on the head the tests reviewer does not start; the others do', async ($, on) => {
  const { seen, pass } = await done($, on)
  expect(started(seen)).toEqual([ROUND1('principal')])
  await pass()
  await pass()
  expect(started(seen)).toEqual([ROUND1('principal')])
})

test('CI finishing starts the tests reviewer and records its run in the same round, with no prompt and nothing pressed', async ($, on) => {
  const { seen, pr, pass } = await done($, on)
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  // The round is not settled while the tests reviewer waits.
  expect(status(seen)).toBe('In review')
  pr.ci = 'success'
  await pass()
  expect(started(seen)).toEqual([ROUND1('principal'), ROUND1('tests')])
  await $.turn.complete(finishTurn('agent-2', 'VERDICT: clean'))
  expect(runs(seen).filter(r => r.skill !== undefined).map(r => [r.skill, r.round, r.status])).toEqual([['principal', 1, 'done'], ['tests', 1, 'done']])
  expect(seen.submitted).toEqual([])
  expect(status(seen)).toBe('Done')
  // The ended wait starts nothing more.
  await pass()
  expect(seen.spawned).toHaveLength(2)
})

test('failing CI is finished CI: the tests reviewer starts and reads it', async ($, on) => {
  const { seen, pr, pass } = await done($, on)
  pr.ci = 'failure'
  await pass()
  expect(started(seen)).toEqual([ROUND1('principal'), ROUND1('tests')])
})

test('waiting costs no round and records no failed run, however long within the limit, and asks no one', async ($, on) => {
  const { seen, pr, pass } = await done($, on, TESTS)
  expect(started(seen)).toEqual([])
  for (let i = 0; i < 3; i++) {
    seen.advance(15 * 60_000)
    await pass()
  }
  expect(runs(seen).filter(r => r.skill !== undefined)).toEqual([])
  expect(needs(seen)).toEqual([])
  expect(seen.submitted).toEqual([])
  pr.ci = 'success'
  await pass()
  expect(started(seen)).toEqual([ROUND1('tests')])
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(runs(seen).filter(r => r.skill !== undefined).map(r => [r.skill, r.round, r.status])).toEqual([['tests', 1, 'done']])
  expect(status(seen)).toBe('Done')
})

test('CI not finished within 60 minutes stops the session with ci-pending, naming the head', async ($, on) => {
  const pr: Pr = { number: 12, state: 'open', draft: false, ci: 'pending', behind: false, headSha: HEAD }
  const seen = engine(on, { lines: 10 }, true, TESTS, { pullRequests: [pr] })
  const pass = minutes(on)
  await start($)
  await $.prompt.submit(typed(STARTED.replace('TCK-151', 'TCK-143')))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  seen.advance(59 * 60_000)
  await pass()
  expect(reports(seen).filter(r => r.status === 'stopped')).toEqual([])
  seen.advance(60_000)
  await pass()
  const stopped = reports(seen).filter(r => r.status === 'stopped')
  expect(stopped).toHaveLength(1)
  expect(stopped[0]?.stop).toMatchObject({ code: 'ci-pending', round: 1, head: HEAD })
  expect(stopped[0]?.needsHuman).toMatchObject({ kind: 'no-clean-round', note: expect.stringContaining(`CI on head ${HEAD.slice(0, 12)} of pull request #12 did not finish within 60 minutes`) })
  expect(runs(seen).filter(r => r.skill !== undefined)).toEqual([])
  // The chat keeps the record of it (TCK-164).
  expect(seen.notices).toHaveLength(1)
  expect(seen.notices[0]?.content[0]?.text).toContain('review, before round 1: stopped. Blocking findings: 0.')
  expect(seen.notices[0]?.content[0]?.text).toContain('What you need to do: wait for CI on the pull request to finish, then run /tick-it steward TCK-143.')
  // The wait is over: CI finishing now starts nothing by itself.
  pr.ci = 'success'
  await pass()
  expect(seen.spawned).toEqual([])
})

test('after that stop, r reviews round 1: the round that never ran was not counted', async ($, on) => {
  const { seen, pr, pass } = await done($, on, TESTS)
  seen.advance(60 * 60_000)
  await pass()
  expect(needs(seen)).toHaveLength(1)
  pr.ci = 'success'
  const ui = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  await ui.press({ key: 'review-again' })
  await $.turn.complete(finishTurn(undefined, 'Nothing to fix.'))
  expect(started(seen)).toEqual([ROUND1('tests')])
})

test('a head that moves while only the tests reviewer waits is waited for afresh, in the same round', async ($, on) => {
  const { seen, pr, pass, diff } = await done($, on, TESTS)
  seen.advance(50 * 60_000)
  pr.headSha = MOVED
  diff.headNow = MOVED
  await pass()
  // The new head has its own limit: 50 more minutes is within it.
  seen.advance(50 * 60_000)
  await pass()
  expect(needs(seen)).toEqual([])
  expect(seen.spawned).toEqual([])
  pr.ci = 'success'
  await pass()
  expect(started(seen)).toEqual([ROUND1('tests')])
})

test('a head that moves after another reviewer found nothing gets the next round, where the tests reviewer reads it', async ($, on) => {
  const { seen, pr, pass, diff } = await done($, on)
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  pr.headSha = MOVED
  diff.headNow = MOVED
  pr.ci = 'success'
  await pass()
  expect(status(seen)).toBe('In review')
  expect(started(seen).slice(1).sort()).toEqual(['tick-it review: principal on TCK-143, round 2', 'tick-it review: tests on TCK-143, round 2'])
})

test('a head that moves after another reviewer blocked sends its finding to the fix', async ($, on) => {
  const { seen, pr, pass, diff } = await done($, on)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: hooks/a.ts:1 wrong'))
  expect(seen.submitted).toEqual([])
  pr.headSha = MOVED
  diff.headNow = MOVED
  await pass()
  expect(seen.submitted).toHaveLength(1)
  expect(seen.submitted[0]).toContain('hooks/a.ts:1 wrong')
  expect(seen.spawned).toHaveLength(1)
})

test('CI finishing over uncommitted changes starts no reviewer and asks for the commit', async ($, on) => {
  const { seen, pr, pass, diff } = await done($, on, TESTS)
  diff.dirty = true
  pr.ci = 'success'
  await pass()
  expect(seen.spawned).toEqual([])
  expect(seen.submitted).toHaveLength(1)
  expect(seen.submitted[0]).toContain('uncommitted changes')
  // No reviewer answered, so no round ended and the chat is told nothing (TCK-164).
  expect(seen.notices).toEqual([])
})

test('a round that ends on uncommitted changes after the CI wait tells the chat, with what the others found', async ($, on) => {
  const { seen, pr, pass, diff } = await done($, on)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: hooks/a.ts:1 wrong'))
  expect(seen.notices).toEqual([])
  diff.dirty = true
  pr.ci = 'success'
  await pass()
  expect(seen.notices).toHaveLength(1)
  expect(seen.notices[0]?.content[0]?.text).toContain('review round 1: not clean: the working tree has uncommitted changes to tracked files; Claude is asked to commit and push. Blocking findings: 1.')
})

test('the stop button ends the wait: CI finishing afterwards starts nothing', async ($, on) => {
  const { seen, pr, pass } = await done($, on, TESTS)
  const ui = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  await ui.press({ key: 'stop-stewarding' })
  pr.ci = 'success'
  await pass()
  expect(seen.spawned).toEqual([])
})

test('r while the round waits starts no second round', async ($, on) => {
  const { seen, pass } = await done($, on, TESTS)
  const ui = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  await ui.press({ key: 'review-again' })
  await $.turn.complete(finishTurn(undefined, 'Nothing to fix.'))
  await pass()
  expect(seen.spawned).toEqual([])
  expect(seen.toasts.some(t => t.includes('waits for CI'))).toBe(true)
})

test('the rerun tool starts nothing while the round waits', async ($, on) => {
  const { seen } = await done($, on)
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  const answer = await $.tool.call({ tool: 'mcp__tick-it__rerun_reviewer', tool_use_id: 'tu-r', skill: 'principal' } as never)
  expect(JSON.stringify(answer)).toContain('waits for CI')
  expect(seen.spawned).toHaveLength(1)
})

test('a skill on the tests base waits too, whatever its folder', async ($, on) => {
  const { seen } = await done($, on, { '.tick-it/skills/checks/SKILL.md': '---\nbase: tests\n---\nOurs.' })
  expect(seen.spawned).toEqual([])
})

test('a head that moves after a blocking finding sends it to the fix although Tick-it last said the round was running', async ($, on) => {
  const { seen, pr, pass, diff } = await done($, on, BOTH, { recordExtra: { roundVerdict: 'running' } })
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: hooks/a.ts:1 wrong'))
  pr.headSha = MOVED
  diff.headNow = MOVED
  await pass()
  expect(seen.submitted).toHaveLength(1)
  expect(seen.submitted[0]).toContain('hooks/a.ts:1 wrong')
})

test('a finding raised before the limit is sent to be fixed by r after the ci-pending stop', async ($, on) => {
  const { seen, pass } = await done($, on)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: hooks/a.ts:1 wrong'))
  seen.advance(60 * 60_000)
  await pass()
  expect(needs(seen)).toHaveLength(1)
  expect(String(needs(seen)[0]?.note)).toContain('1 blocking finding')
  // The chat's record counts the finding still unfixed (TCK-164).
  expect(seen.notices).toHaveLength(1)
  expect(seen.notices[0]?.content[0]?.text).toContain('stopped. Blocking findings: 1.')
  expect(seen.submitted).toEqual([])
  const ui = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  await ui.press({ key: 'review-again' })
  expect(seen.submitted).toHaveLength(1)
  expect(seen.submitted[0]).toContain('[principal] BLOCKING: hooks/a.ts:1 wrong')
})

test('a halt Tick-it gives while the wait reads the pull request starts no reviewer', async ($, on) => {
  const { seen, pr, pass, net } = await done($, on, TESTS)
  pr.ci = 'success'
  net.pullRequestsHalt = { reason: 'runaway' }
  await pass()
  await pass()
  expect(seen.spawned).toEqual([])
})

test('the stop button during a wait in which no reviewer had started costs no round: r reviews round 1', async ($, on) => {
  const { seen, pr, pass } = await done($, on, TESTS)
  const ui = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  await ui.press({ key: 'stop-stewarding' })
  pr.ci = 'success'
  await ui.press({ key: 'review-again' })
  await $.turn.complete(finishTurn(undefined, 'Nothing to fix.'))
  await pass()
  expect(started(seen)).toEqual([ROUND1('tests')])
})

test('a head that moves after a failed run whose retry came back clean gets the next round, where the tests reviewer reads it', async ($, on) => {
  const { seen, pr, pass, diff } = await done($, on)
  await $.turn.complete(finishTurn('agent-1', 'No verdict here.'))
  await $.turn.complete(finishTurn('agent-2', 'VERDICT: clean'))
  pr.headSha = MOVED
  diff.headNow = MOVED
  pr.ci = 'success'
  await pass()
  expect(status(seen)).toBe('In review')
  expect(started(seen)).toContain('tick-it review: tests on TCK-143, round 2')
})
