import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { PRINCIPAL_ONLY, RUN, STARTED, engine, finishTurn, reports, start, typed } from './helpers'
import type { Net } from './helpers'

// TCK-168: a main-loop turn woken by a reviewer's report or a notification during a review is recorded as a wake run.
type Ctx = Parameters<Parameters<typeof test>[1]>[0]
type Kind = 'peer' | 'task-notification' | 'composer'

const setUp = async ($: Ctx, on: On, net: Net = {}, pr?: number) => {
  const seen = engine(on, { lines: 10, ...(pr === undefined ? {} : { pr }) }, true, PRINCIPAL_ONLY, net)
  await start($)
  return seen
}
/** TCK-143 taken and moved to In review: round 1's reviewer is running. */
const review = async ($: Ctx) => {
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
}
/** As the engine does it: the prompt enters, its turn starts, its turn ends. `into` delivers it into a turn already running. */
const submit = ($: Ctx, kind: Kind, into?: string) => $.prompt.submit({ text: `a ${kind} prompt`, wait: false, origin: { kind }, ...(into === undefined ? {} : { turnId: into }) } as never)
const turnFrom = async ($: Ctx, kind: Kind, answer: string) => {
  await submit($, kind)
  const end = finishTurn(undefined, answer)
  await $.turn.start({ turnId: end.turnId, text: `a ${kind} prompt` })
  await $.turn.complete(end)
}
const work = (seen: ReturnType<typeof engine>) => seen.recorded.flatMap(c => c.args.runs).filter(r => r.kind !== undefined)
const wakeRun = (answer: string) => ({
  place: 'local',
  agentId: `turn-turn-main-${answer.length}`,
  ticket: 'TCK-143',
  kind: 'wake',
  round: 1,
  model: 'claude-opus-5-5',
  status: 'done',
  durationMs: 95_000,
  startedAt: expect.any(Number),
  usage: { input: 20_000, output: 4_000, cacheRead: 100_000, cacheWrite: 10_000 },
  costUsd: 0.23,
})

test('a turn started by a reviewer’s report during a round is one wake run with the ticket, round, model and usage', async ($, on) => {
  const seen = await setUp($, on)
  await review($)
  await turnFrom($, 'peer', 'Read the report.')
  expect(work(seen)).toEqual([wakeRun('Read the report.')])
})

test('a turn started by a notification while the ticket is under review is one wake run, during a round and after it', async ($, on) => {
  const seen = await setUp($, on, {}, 42)
  await review($)
  await turnFrom($, 'task-notification', 'CI is running.')
  expect(work(seen)).toEqual([wakeRun('CI is running.')])
  // The round is clean and the ticket stays In review until its pull request merges.
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(seen.server.find(t => t.key === 'TCK-143')?.status).toBe('In review')
  await turnFrom($, 'task-notification', 'CI passed, nothing to do.')
  expect(work(seen)).toEqual([wakeRun('CI is running.'), wakeRun('CI passed, nothing to do.')])
})

test('a turn from a typed prompt during a review records nothing, also after a notification delivered into it', async ($, on) => {
  const seen = await setUp($, on)
  await review($)
  await turnFrom($, 'composer', 'Answered the person.')
  const end = finishTurn(undefined, 'Still the person’s turn.')
  await submit($, 'composer')
  await $.turn.start({ turnId: end.turnId, text: 'a composer prompt' })
  await submit($, 'task-notification', end.turnId)
  await $.turn.complete(end)
  // Nor does the notification wake the next turn, one no prompt starts.
  const next = finishTurn(undefined, 'A continuation.')
  await $.turn.start({ turnId: next.turnId, text: '' })
  await $.turn.complete(next)
  expect(work(seen)).toEqual([])
})

test('a wake counts for its own turn only', async ($, on) => {
  const seen = await setUp($, on)
  await review($)
  await turnFrom($, 'peer', 'Read the report.')
  const end = finishTurn(undefined, 'A continuation with no prompt.')
  await $.turn.start({ turnId: end.turnId, text: '' })
  await $.turn.complete(end)
  expect(work(seen)).toEqual([wakeRun('Read the report.')])
})

test('a build turn woken by a notification is a build run only', async ($, on) => {
  const seen = await setUp($, on)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await turnFrom($, 'task-notification', 'Built the step.')
  expect(work(seen).map(r => [r.kind, r.round])).toEqual([['build', undefined]])
})

test('a fix turn woken by a reviewer’s report is a fix run only', async ($, on) => {
  const seen = await setUp($, on)
  await review($)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: a.ts:1 wrong\nVERDICT: changes'))
  await turnFrom($, 'peer', 'Fixed it.')
  expect(work(seen).map(r => [r.kind, r.round])).toEqual([['fix', 1]])
})

test('a woken turn with no ticket under review records nothing', async ($, on) => {
  const seen = await setUp($, on)
  await turnFrom($, 'peer', 'No ticket at all.')
  await turnFrom($, 'task-notification', 'Still no ticket.')
  expect(work(seen)).toEqual([])
})

test('a woken turn after the reviewed ticket is Done records nothing', async ($, on) => {
  const seen = await setUp($, on)
  await review($)
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(seen.server.find(t => t.key === 'TCK-143')?.status).toBe('Done')
  await turnFrom($, 'task-notification', 'A late notice.')
  expect(work(seen)).toEqual([])
})

test('a wake turn counts toward the unattended spend cap once', async ($, on) => {
  // One turn of finishTurn is $0.23, so a ceiling of $0.30 holds it counted once and not twice.
  const seen = await setUp($, on, { modConfig: { limits: { spendCeilingUsd: 0.3 } } })
  await $.prompt.submit(typed(STARTED.replace('TCK-151', 'TCK-143')))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  const capped = () => reports(seen).filter(r => (r.stop as { code?: string } | undefined)?.code === 'spend-cap')
  await turnFrom($, 'peer', 'Read the report.')
  expect(work(seen).map(r => r.kind)).toEqual(['wake'])
  expect(capped()).toEqual([])
  // The next turn takes it past the ceiling, so the wake turn's cost was counted.
  await $.turn.complete(finishTurn(undefined, 'One more.'))
  expect(capped()).toHaveLength(1)
})

test('a woken turn once the pull request has merged records nothing, though the board still says In review', async ($, on) => {
  const net: Net = {}
  const seen = await setUp($, on, net, 42)
  await review($)
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  net.pullRequests = [{ number: 42, state: 'merged', draft: false, ci: 'success' }]
  await turnFrom($, 'task-notification', 'Merged.')
  expect(seen.server.find(t => t.key === 'TCK-143')?.status).toBe('In review')
  expect(work(seen)).toEqual([])
})
