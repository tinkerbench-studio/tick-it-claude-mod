import { expect, test } from 'claude-code/testing'

import { pullRequestFindings } from '../hooks/register'
import { RUN, SKILLS, STARTED, engine, finishTurn, cleanRoundWith, PR, start, typed } from './helpers'
import type { Net } from './helpers'

// TCK-120: with the repository's merge queue on, a pull request that is only behind its base is the queue's to bring up to date.
const HEAD = 'ab12'.repeat(10)
const PRINCIPAL = { '.tick-it/skills/principal/SKILL.md': SKILLS['.tick-it/skills/principal/SKILL.md'] ?? '' }
const find = (extra: Record<string, unknown>) => pullRequestFindings({ ...PR, headSha: HEAD, ...extra }, HEAD)

test('behind with the queue on is no finding; with the queue off, or not said, it is the [base] finding', () => {
  expect(find({ behind: true, queueOn: true })).toEqual([])
  expect(find({ behind: true, queueOn: false })[0]).toContain('[base] Pull request #7 is behind')
  expect(find({ behind: true, queueOn: null })[0]).toContain('[base] Pull request #7 is behind')
  expect(find({ behind: true })[0]).toContain('[base] Pull request #7 is behind')
})

test('a conflict is the [base] finding with the queue on; a queued pull request has none', () => {
  expect(find({ behind: true, conflicting: true, queueOn: true })[0]).toContain('has a merge conflict with')
  expect(find({ behind: true, conflicting: true, queued: true, queueOn: true })).toEqual([])
  expect(find({ behind: true, queued: true })).toEqual([])
})

test('the steward reads the queue setting: behind with it on makes the round clean, with it off it is blocking, unsaid it is blocking', async ($, on) => {
  const clean = await cleanRoundWith($, on, { behind: true }, true)
  expect(clean.submitted).toEqual([])
  expect(clean.toasts.some(t => t.includes('TCK-143 is Done'))).toBe(true)
})

test('behind with the queue off is blocking', async ($, on) => {
  const seen = await cleanRoundWith($, on, { behind: true }, false)
  expect(seen.submitted[0]).toContain('[base] Pull request #12 is behind')
})

test('where Tick-it does not say whether the queue is on, behind is blocking as before', async ($, on) => {
  const seen = await cleanRoundWith($, on, { behind: true })
  expect(seen.submitted[0]).toContain('[base] Pull request #12 is behind')
})

test('conflicting with the queue on is blocking', async ($, on) => {
  const seen = await cleanRoundWith($, on, { behind: true, mergeState: 'conflicting' }, true)
  expect(seen.submitted[0]).toContain('has a merge conflict with')
})

test('a queued pull request needs no queue reading and leaves a clean round', async ($, on) => {
  const seen = await cleanRoundWith($, on, { behind: true, mergeQueue: { base: 'main', place: 1, of: 1, state: 'waiting', pullRequest: 12 } })
  expect(seen.submitted).toEqual([])
})

// The round that settles on the pull request alone: the reviewer is clean, CI fails and the budget has no room; after the fix the pull request is only behind.
const served = { sizeBudgets: { XS: 11, S: 22, M: 33, L: 44 }, defaultReviewRounds: { XS: 2, S: 3, M: 5, L: 6 }, maxReviewRounds: 10, reviewRounds: 3, reviewBudget: 1, briefLines: { memories: 'm', memoryTools: 't', deferredTools: 'd', done: 'x', branch: 'b', addToTicket: ['a'] } }
const settle = async ($: Parameters<Parameters<typeof test>[1]>[0], on: Parameters<Parameters<typeof test>[1]>[1], mergeQueue: boolean | undefined) => {
  const pr = (extra: Record<string, unknown>) => [{ number: 12, state: 'open', draft: false, behind: false, ...extra }]
  const net: Net = { ...(mergeQueue === undefined ? {} : { mergeQueue }), modConfig: served, reviewSpend: { size: 'XS', runs: 1, costUsd: 0.97, unpriced: 0, lowerBound: false, budget: 1, remaining: 0.03, overBudget: false }, pullRequests: pr({ ci: 'failure' }) }
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL, net)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  net.pullRequests = pr({ ci: 'success', behind: true })
  await $.turn.complete(finishTurn(undefined, 'Fixed CI.'))
  return seen
}

test('with no budget for another reviewer round, a behind-only pull request settles clean with the queue on', async ($, on) => {
  const seen = await settle($, on, true)
  expect(seen.spawned).toHaveLength(1)
  expect(seen.server.find(t => t.key === 'TCK-143')?.status).toBe('Done')
})

test('with no budget for another reviewer round, a behind pull request does not settle clean with the queue off', async ($, on) => {
  const seen = await settle($, on, false)
  expect(seen.server.find(t => t.key === 'TCK-143')?.status).toBe('In review')
})

// The advice handed over with a refused done report.
const refused = async ($: Parameters<Parameters<typeof test>[1]>[0], on: Parameters<Parameters<typeof test>[1]>[1], refusal: string, mergeQueue?: boolean) => {
  const net: Net = { ...(mergeQueue === undefined ? {} : { mergeQueue }) }
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL, net)
  await start($)
  await $.prompt.submit(typed(STARTED.replace('TCK-151', 'TCK-143')))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  net.doneRefusal = refusal
  await $.turn.complete(finishTurn(undefined, 'Pushed.'))
  return seen.submitted.slice(1).join('\n')
}
const ONLY_BEHIND = 'Tick-it refused the done report: the open pull request is behind main. Nothing was written.'
const CONFLICT = 'Tick-it refused the done report: the open pull request conflicts with main. Nothing was written.'

test('a refused done report for a branch only behind: merge the base with the queue off or not said, not with it on', async ($, on) => {
  expect(await refused($, on, ONLY_BEHIND, true)).not.toContain('merge the base')
})
test('a refused done report for a branch only behind says to merge the base with the queue off', async ($, on) => {
  expect(await refused($, on, ONLY_BEHIND, false)).toContain('merge the base')
})
test('a refused done report for a branch only behind says to merge the base where the queue is not said', async ($, on) => {
  expect(await refused($, on, ONLY_BEHIND)).toContain('merge the base')
})
test('a refused done report that names a conflict says to merge the base even with the queue on', async ($, on) => {
  expect(await refused($, on, CONFLICT, true)).toContain('merge the base')
})
