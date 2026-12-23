import { expect, test } from 'claude-code/testing'

import { PANE, RUN, SKILLS, STARTED, engine, finishTurn, reports, start, typed } from './helpers'
import type { Net } from './helpers'

// A time-boxed reviewer's VERDICT that comes late is recorded while its round and head still stand (TCK-175).
type Ctx = Parameters<Parameters<typeof test>[1]>[0]
type On = Parameters<Parameters<typeof test>[1]>[1]

const PRINCIPAL = { '.tick-it/skills/principal/SKILL.md': SKILLS['.tick-it/skills/principal/SKILL.md'] ?? '' }
const TWO = { ...PRINCIPAL, '.tick-it/skills/security/SKILL.md': SKILLS['.tick-it/skills/security/SKILL.md'] ?? '' }
const HEAD = 'ab12'.repeat(10)
/** Principal (agent-1, 10 minutes) and tests (agent-2, 20), so one can be ended while the round still reviews. */
const SLOW_SECOND = { ...PRINCIPAL, '.tick-it/skills/tests/SKILL.md': '---\nname: tests\ndescription: Runs the checks\nmodel: claude-sonnet-5-5\n---\nRun them.' }

/** A session Tick-it started on TCK-143, its review begun by /tick-it done. `pass` moves the clock and fires the minute timers. */
const begin = async ($: Ctx, on: On, skills: Record<string, string> = PRINCIPAL, net: Net = {}, diff: Parameters<typeof engine>[1] = { lines: 10 }) => {
  const waits: (() => void)[] = []
  on('clock.every', () => new Promise<{ value: undefined }>(resolve => void waits.push(() => resolve({ value: undefined }))) as never)
  const seen = engine(on, diff, true, skills, net)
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
const runs = (seen: Seen) => seen.recorded.flatMap(r => r.args.runs)
const doneRuns = (seen: Seen) => seen.ticketCalls.filter(c => c.tool === 'update_ticket' && c.args.status === 'Done')
const said = (seen: Seen) => seen.toasts.filter(t => t.includes('had already ended'))
/** What reaches Claude of the report not recorded, with a person's next prompt: a stopped session's turn end hands nothing over. */
const told = async ($: Ctx, seen: Seen) => {
  await $.prompt.submit(typed('carry on'))
  return seen.contexts.filter(c => c.includes('had already ended'))
}

test('a clean late report is recorded and settles the round with the last reviewer', async ($, on) => {
  const { seen, pass } = await begin($, on, SLOW_SECOND)
  await pass(11 * 60_000)
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(doneRuns(seen)).toEqual([])
  await $.turn.complete(finishTurn('agent-2', 'VERDICT: clean'))
  expect(runs(seen).map(r => [r.skill, r.status, r.round])).toEqual([['principal', 'done', 1], ['tests', 'done', 1]])
  expect(doneRuns(seen)).toHaveLength(1)
  expect(stops(seen)).toEqual([])
  expect(said(seen)).toEqual([])
})

test('a clean late report after the round stopped with reviewer-no-verdict is recorded and settles it again', async ($, on) => {
  const { seen, pass } = await begin($, on)
  await pass(11 * 60_000)
  expect(stops(seen)[0]).toMatchObject({ stop: { code: 'reviewer-no-verdict', skills: ['principal'], round: 1 } })
  expect(runs(seen)).toEqual([])
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(runs(seen)).toHaveLength(1)
  expect(runs(seen)[0]).toMatchObject({ skill: 'principal', round: 1, status: 'done', headSha: HEAD })
  expect(runs(seen)[0]).not.toHaveProperty('failure')
  expect(runs(seen)[0]).not.toHaveProperty('timeBox')
  expect(reports(seen).map(r => r.status)).toContain('reviewing')
  expect(reports(seen).at(-1)?.status).not.toBe('stopped')
  expect(doneRuns(seen)).toHaveLength(1)
  expect(said(seen)).toEqual([])
  // The stop no longer holds the mod's prompts: what waits for Claude is handed over at the next turn's end.
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  await $.turn.complete(finishTurn(undefined, 'ok'))
  expect(sent(seen).filter(p => p.includes('had already ended'))).toHaveLength(1)
})

test('a late report with a blocking finding is recorded and its finding goes to a fix', async ($, on) => {
  const { seen, pass } = await begin($, on)
  await pass(11 * 60_000)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: hooks/a.ts:1 late and wrong\nVERDICT: changes'))
  expect(runs(seen)[0]).toMatchObject({ skill: 'principal', status: 'done', blocking: 1, findings: [{ severity: 'blocking', file: 'hooks/a.ts', line: 1, text: 'late and wrong' }] })
  expect(sent(seen)).toHaveLength(1)
  expect(sent(seen)[0]).toContain('hooks/a.ts:1 late and wrong')
  expect(reports(seen).at(-1)?.status).toBe('fixing')
  expect(doneRuns(seen)).toEqual([])
  // The stop is over: the fix turn's end reports on, and reviews again.
  await $.turn.complete(finishTurn(undefined, 'Fixed.'))
  expect(seen.spawned).toHaveLength(2)
  expect(reports(seen).filter(r => r.status === 'stopped')).toHaveLength(1)
})

test('a late report after the person pressed stop is recorded and the session stays stopped', async ($, on) => {
  const { seen, pass } = await begin($, on, SLOW_SECOND)
  await pass(11 * 60_000)
  const board = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  await board.press({ key: 'stop-stewarding' })
  await board.unmount()
  const reported = reports(seen).length
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: hooks/a.ts:1 late\nVERDICT: changes'))
  expect(runs(seen)).toHaveLength(1)
  expect(reports(seen)).toHaveLength(reported)
  expect(reports(seen).at(-1)?.status).toBe('stopped')
  expect(sent(seen)).toEqual([])
  expect(doneRuns(seen)).toEqual([])
})

test("a late report while the fix for another reviewer's finding is under way is recorded, and no second fix round starts", async ($, on) => {
  const moved = { lines: 10, headNow: undefined as string | undefined }
  const { seen, pass } = await begin($, on, TWO, {}, moved)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: hooks/a.ts:1 wrong'))
  await pass(11 * 60_000)
  expect(sent(seen)).toHaveLength(1)
  // The fix is committed before the late answer: the head has moved.
  moved.headNow = 'cd34'.repeat(10)
  await $.turn.complete(finishTurn('agent-2', 'BLOCKING: hooks/b.ts:2 also wrong\nVERDICT: changes'))
  expect(runs(seen).find(r => r.skill === 'security')).toMatchObject({ status: 'done', blocking: 1, round: 1 })
  expect(sent(seen)).toHaveLength(1)
  expect(seen.spawned).toHaveLength(2)
  expect(said(seen)).toEqual([])
  // The fix done: round 2 has the late finding as an earlier blocker of its reviewer.
  await $.turn.complete(finishTurn(undefined, 'Fixed.'))
  expect(seen.spawned.find(s => s.description.includes('security') && s.description.includes('round 2'))?.prompt).toContain('hooks/b.ts:2 also wrong')
})

test('a clean late report during a fix that has moved the head is recorded as done', async ($, on) => {
  const moved = { lines: 10, headNow: undefined as string | undefined }
  const { seen, pass } = await begin($, on, TWO, {}, moved)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: hooks/a.ts:1 wrong'))
  await pass(11 * 60_000)
  moved.headNow = 'cd34'.repeat(10)
  await $.turn.complete(finishTurn('agent-2', 'VERDICT: clean'))
  expect(runs(seen).find(r => r.skill === 'security')).toMatchObject({ status: 'done', headSha: HEAD })
})

test('a late report during a fix that has moved the head closes no earlier blocker', async ($, on) => {
  const moved = { lines: 10, headNow: undefined as string | undefined }
  const { seen, pass } = await begin($, on, TWO, {}, moved)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: hooks/a.ts:1 wrong'))
  await $.turn.complete(finishTurn('agent-2', 'BLOCKING: hooks/b.ts:2 also wrong'))
  await $.turn.complete(finishTurn(undefined, 'Fixed.'))
  await $.turn.complete(finishTurn('agent-3', 'BLOCKING: hooks/c.ts:3 new'))
  await pass(11 * 60_000)
  moved.headNow = 'cd34'.repeat(10)
  await $.turn.complete(finishTurn('agent-4', 'FINDING: 1 fixed it is\nVERDICT: clean'))
  expect(runs(seen).find(r => r.skill === 'security' && r.round === 2)).toMatchObject({ status: 'done', verdicts: [{ verdict: 'open', reason: expect.stringContaining('Not confirmed') }] })
})

test('a late answer with no VERDICT is left alone', async ($, on) => {
  const { seen, pass } = await begin($, on)
  await pass(11 * 60_000)
  await $.turn.complete(finishTurn('agent-1', 'I looked at the change.'))
  expect(runs(seen)).toEqual([])
  expect(seen.spawned).toHaveLength(1)
})

test("a lost reviewer's late verdict is not recorded: only a time-boxed one is", async ($, on) => {
  const { seen } = await begin($, on, TWO)
  seen.unlisted = ['agent-2']
  // The other reviewer's end finds security's agent gone.
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(stops(seen)[0]).toMatchObject({ stop: { code: 'reviewer-no-verdict', skills: ['security'] } })
  await $.turn.complete(finishTurn('agent-2', 'VERDICT: clean'))
  expect(runs(seen).map(r => r.skill)).toEqual(['principal'])
  expect(said(seen)).toHaveLength(1)
})

test('a late report for an older head is not recorded, and Claude is told so', async ($, on) => {
  const moved = { lines: 10, headNow: undefined as string | undefined }
  const { seen, pass } = await begin($, on, PRINCIPAL, {}, moved)
  await pass(11 * 60_000)
  moved.headNow = 'cd34'.repeat(10)
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(runs(seen)).toEqual([])
  expect(said(seen)).toHaveLength(1)
  expect(doneRuns(seen)).toEqual([])
  expect(stops(seen)).toHaveLength(1)
  const prompts = await told($, seen)
  expect(prompts).toHaveLength(1)
  expect(prompts[0]).toContain('agent-1')
})

test('a late report for a round this session has moved past is not recorded, and Claude is told so', async ($, on) => {
  const { seen, pass } = await begin($, on, TWO)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: hooks/a.ts:1 wrong'))
  await pass(11 * 60_000)
  await $.turn.complete(finishTurn(undefined, 'Fixed.'))
  expect(seen.spawned.length).toBeGreaterThan(2)
  const before = runs(seen).length
  await $.turn.complete(finishTurn('agent-2', 'VERDICT: clean'))
  expect(runs(seen)).toHaveLength(before)
  expect(said(seen)).toHaveLength(1)
  const prompts = await told($, seen)
  expect(prompts).toHaveLength(1)
  expect(prompts[0]).toContain('agent-2')
})

test('a late report after a stop of another kind is recorded and the session stays stopped', async ($, on) => {
  const modConfig = { sizeBudgets: { XS: 11, S: 22, M: 33, L: 44 }, defaultReviewRounds: { XS: 2, S: 3, M: 5, L: 6 }, maxReviewRounds: 10, briefLines: { memories: 'm', memoryTools: 't', deferredTools: 'd', done: 'x', branch: 'b', addToTicket: ['a'] }, reviewRounds: 3, reviewBudget: 3 }
  const { seen, pass } = await begin($, on, TWO, { modConfig, reviewSpend: { size: 'XS', runs: 2, costUsd: 3, budget: 3, remaining: 0 } })
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: hooks/a.ts:1 wrong'))
  await pass(11 * 60_000)
  expect(stops(seen)[0]).toMatchObject({ stop: { code: 'budget' } })
  await $.turn.complete(finishTurn('agent-2', 'VERDICT: clean'))
  expect(runs(seen).find(r => r.skill === 'security')).toMatchObject({ status: 'done' })
  expect(stops(seen)).toHaveLength(1)
  expect(reports(seen).at(-1)?.status).toBe('stopped')
})

test('a late report after a later stop of another kind, over a reviewer-no-verdict one, does not reopen it', async ($, on) => {
  const net: Net = {}
  const { seen, pass } = await begin($, on, PRINCIPAL, net)
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  const unseen = { instructions: ['head 1234567 is one no review has seen. Run the review skills on it and record the round with record_runs.'] }
  net.reportAnswers = [unseen, {}]
  await $.turn.complete(finishTurn(undefined, 'Pushed.'))
  await pass(11 * 60_000)
  expect(stops(seen).at(-1)).toMatchObject({ stop: { code: 'reviewer-no-verdict' } })
  // The same answer for the same head again stops the session for that instead.
  // Only a report that is not `stopped` judges it: the approval's answer, taken at this turn's end, sends one.
  net.reportAnswers = [{ instructions: ['Approval request ar_1 (Saved card picker) was answered: confirmed'] }, unseen, {}]
  await $.prompt.submit(typed('carry on'))
  await $.turn.complete(finishTurn(undefined, 'Nothing changed.'))
  expect(stops(seen).at(-1)).toMatchObject({ stop: { code: 'unseen-head-repeated' } })
  const reported = reports(seen).length
  await $.turn.complete(finishTurn('agent-2', 'VERDICT: clean'))
  expect(runs(seen).at(-1)).toMatchObject({ round: 2, status: 'done' })
  expect(reports(seen)).toHaveLength(reported)
})

test('a late report after a backstop stopped the session is recorded and the session stays stopped', async ($, on) => {
  const net: Net = {}
  const { seen, pass } = await begin($, on, PRINCIPAL, net)
  await pass(11 * 60_000)
  net.pullRequestsHalt = { reason: 'runaway' }
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(runs(seen)).toHaveLength(1)
  expect(doneRuns(seen)).toEqual([])
  expect(reports(seen).at(-1)?.status).toBe('stopped')
})

test('a late report for an earlier round is not recorded, and Claude is told so', async ($, on) => {
  // Tick-it has a later round: the retry session it started after the stop ran it.
  const net: Net = { timeline: [] }
  const { seen, pass } = await begin($, on, PRINCIPAL, net)
  await pass(11 * 60_000)
  net.timeline = [{ type: 'review', round: 2, agents: [{ skill: 'principal', blocking: 0, headSha: HEAD }] }]
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(runs(seen)).toEqual([])
  expect(said(seen)).toHaveLength(1)
  expect(doneRuns(seen)).toEqual([])
  const prompts = await told($, seen)
  expect(prompts).toHaveLength(1)
  expect(prompts[0]).toContain('agent-1')
})

test('a late report of a reviewer started again in the round is not recorded, and the newer run decides', async ($, on) => {
  const net: Net = {}
  const { seen, pass } = await begin($, on, SLOW_SECOND, net)
  await pass(11 * 60_000)
  // Tick-it reads the round as incomplete once tests answers, so principal is started again.
  net.recordExtra = { roundVerdict: 'incomplete' }
  await $.turn.complete(finishTurn('agent-2', 'VERDICT: clean'))
  expect(seen.spawned).toHaveLength(3)
  delete net.recordExtra
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(runs(seen).map(r => r.skill)).toEqual(['tests'])
  expect(said(seen)).toHaveLength(1)
  await $.turn.complete(finishTurn('agent-3', 'VERDICT: clean'))
  expect(runs(seen).map(r => [r.skill, r.status])).toEqual([['tests', 'done'], ['principal', 'done']])
  // The newer run starts clean of the original's time box, so a lost one is never read as late.
  expect(runs(seen)[1]).not.toHaveProperty('timeBox')
  expect(runs(seen)[1]).not.toHaveProperty('failure')
  expect(doneRuns(seen)).toHaveLength(1)
})

for (const [what, net] of [
  ["another session's run of the skill in this round", { timeline: [{ type: 'review', round: 1, agents: [{ skill: 'principal', blocking: 0, headSha: HEAD }] }] }],
  ['another session live on the ticket', { sessions: [{ id: 's_retry12345', status: 'working', live: true }] }],
] as const) {
  test(`a late report is not recorded with ${what}`, async ($, on) => {
    const later: Net = {}
    const { seen, pass } = await begin($, on, PRINCIPAL, later)
    await pass(11 * 60_000)
    Object.assign(later, net)
    await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
    expect(runs(seen)).toEqual([])
    expect(said(seen)).toHaveLength(1)
  })
}
