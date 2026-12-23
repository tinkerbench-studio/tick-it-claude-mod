import { expect, test } from 'claude-code/testing'

import { RUN, SKILLS, engine, finishTurn, start } from './helpers'
import type { Net, Workspace } from './helpers'

// A session resumed mid-round starts only the reviewers with no recorded verdict on the head (TCK-180).
type Ctx = Parameters<Parameters<typeof test>[1]>[0]
type On = Parameters<Parameters<typeof test>[1]>[1]

const BOTH = {
  '.tick-it/skills/principal/SKILL.md': SKILLS['.tick-it/skills/principal/SKILL.md'] ?? '',
  '.tick-it/skills/tests/SKILL.md': '---\nname: tests\ndescription: Runs the checks\nmodel: claude-sonnet-5-5\n---\nRead the CI result.',
}
const HEAD = 'ab12'.repeat(10)
const OLD = 'ef56'.repeat(10)
const BASE = 'cd12'.repeat(10)
const ticket = { id: 'TCK-143', title: 'Persist checkout step in session', epic: 'One-page checkout', epicId: 'e-checkout', size: 'S', status: 'In review', acceptance: ['Step stored'] }
const started = { id: 's_abc12345', repository: 'acme/web-app', ticket: 'TCK-143', status: 'reviewing', reportedAt: 0, claudeSession: 'session-1' }

const run = (skill: string, over: Record<string, unknown> = {}) => ({ agentId: `old-${skill}`, ticket: 'TCK-143', epic: ticket.epic, round: 1, skill, model: 'claude-opus-5-5', startedAt: 0, status: 'done', durationMs: 5, claudeSession: 'session-1', headSha: HEAD, repository: 'acme/web-app', blocking: 0, ...over })
const listed = (skill: string, over: Record<string, unknown> = {}) => ({ skill, blocking: 0, headSha: HEAD, ...over })
const timeline = (...agents: Record<string, unknown>[]) => [{ type: 'review', round: 1, agents }]
const BLOCKER = { blocking: 1, findings: ['BLOCKING: api/a.ts:3 the step is lost'], items: [{ severity: 'blocking', file: 'api/a.ts', line: 3, text: 'the step is lost' }] }

type Given = { runs?: Record<string, unknown>[]; net?: Net; steward?: Record<string, unknown>; ci?: string; outbox?: Record<string, unknown>[]; diff?: Record<string, unknown> }

/** A session resumed while round 1 was reviewing: the store as the old process left it, pull request #12 at the checked-out commit. */
const resume = async ($: Ctx, on: On, given: Given = {}) => {
  const waits: (() => void)[] = []
  on('clock.every', () => new Promise<{ value: undefined }>(resolve => void waits.push(() => resolve({ value: undefined }))) as never)
  const minute = async () => {
    for (const pass of waits.splice(0)) pass()
    await new Promise(resolve => setTimeout(resolve, 30))
  }
  const pr = { number: 12, state: 'open', draft: false, ci: given.ci ?? 'success', behind: false, headSha: HEAD }
  const net: Net = { pullRequests: [pr], timeline: timeline(listed('principal')), ...given.net }
  const map = new Map<string, unknown>()
  const steward = { ticket: 'TCK-143', round: 1, phase: 'reviewing', maxRounds: 3, ...given.steward }
  const stored = { tickets: [ticket], 'started-session': started, 'resume-state': { claudeSession: 'session-1', repository: 'acme/web-app', current: null, baseCommit: BASE, steward, reviewNext: null }, reviews: given.runs ?? [run('principal')], ...(given.outbox === undefined ? {} : { outbox: given.outbox }) }
  const seen = engine(on, { lines: 10, stored, kept: map, ...given.diff }, true, BOTH, net)
  seen.server.find(t => t.key === 'TCK-143')!.status = 'In review'
  await start($)
  return { seen, pr, minute, map }
}

type Seen = ReturnType<typeof engine>
const skills = (seen: Seen) => seen.spawned.map(s => s.description.replace('tick-it review: ', '').replace(' on TCK-143', ''))
const carryOn = ($: Ctx) => $.turn.complete(finishTurn(undefined, 'Carried on.'))
const answer = ($: Ctx, agent: number, text = 'VERDICT: clean') => $.turn.complete(finishTurn(`agent-${agent}`, text))
const status = (seen: Seen) => seen.server.find(t => t.key === 'TCK-143')?.status
const fixPrompts = (seen: Seen) => seen.submitted.filter(p => p.includes('the step is lost'))
const recordedRuns = (seen: Seen) => seen.recorded.flatMap(r => r.args.runs) as { skill?: string; notApplicable?: string }[]

test('resumed while waiting for CI, the recorded reviewer is not started again and the held one starts once CI has finished', async ($, on) => {
  const ciWait = { head: HEAD, pullRequest: 12, since: 0, held: [] }
  const { seen, pr, minute } = await resume($, on, { steward: { ciWait }, ci: 'pending' })
  await carryOn($)
  expect(skills(seen)).toEqual([])
  expect(status(seen)).toBe('In review')
  pr.ci = 'success'
  await minute()
  expect(skills(seen)).toEqual(['tests, round 1'])
  await answer($, 1)
  expect(status(seen)).toBe('Done')
})

test('a reviewer still running when the session ended is started again, and the one with a verdict is not', async ($, on) => {
  const { seen, map } = await resume($, on, { runs: [run('principal'), run('tests', { status: 'running', blocking: undefined })] })
  await carryOn($)
  expect(skills(seen)).toEqual(['tests, round 1'])
  expect((map.get('reviews') as { agentId: string; status: string }[]).find(r => r.agentId === 'old-tests')?.status).toBe('failed')
  await answer($, 1)
  expect(status(seen)).toBe('Done')
})

test('a verdict still waiting in the outbox is recorded: its reviewer is not started again', async ($, on) => {
  const { seen } = await resume($, on, { net: { timeline: [], answer: () => 'unreachable' }, outbox: [run('principal')] })
  await carryOn($)
  expect(skills(seen)).toEqual(['tests, round 1'])
})

// A head that moved since the recorded runs takes the next round number (TCK-183).
for (const [name, given, round = 1] of [
  ['the head moved since the verdict, which Tick-it lists with no head', { runs: [run('principal', { headSha: OLD })], net: { timeline: timeline(listed('principal', { headSha: undefined })) } }, 2],
  ['Tick-it cannot list the recorded runs', { net: { timeline: 'unreachable' } }],
  ['Tick-it lists no run of the skill for the round', { net: { timeline: [] } }],
  ['Tick-it lists the run as failed', { net: { timeline: timeline(listed('principal', { failed: true })) } }],
  ['Tick-it lists the verdict on another head', { net: { timeline: timeline(listed('principal', { headSha: OLD })) } }, 2],
  ['the run was voided by a checkout that moved', { runs: [run('principal', { voided: 'HEAD moved' })] }],
] as const) {
  test(`${name}: the whole round starts`, async ($, on) => {
    const { seen } = await resume($, on, given as Given)
    await carryOn($)
    expect(skills(seen)).toEqual([`principal, round ${round}`, `tests, round ${round}`])
  })
}

test('an earlier blocking finding is sent to be fixed with the round the new verdict completes', async ($, on) => {
  const { seen } = await resume($, on, { runs: [run('principal', BLOCKER)], net: { timeline: timeline(listed('principal', { blocking: 1 })) } })
  await carryOn($)
  expect(skills(seen)).toEqual(['tests, round 1'])
  expect(fixPrompts(seen)).toEqual([])
  await answer($, 1)
  expect(fixPrompts(seen)).toHaveLength(1)
  expect(status(seen)).toBe('In review')
})

test('with every verdict in, no reviewer starts and the round settles on them', async ($, on) => {
  const { seen } = await resume($, on, { runs: [run('principal', BLOCKER), run('tests')], net: { timeline: timeline(listed('principal', { blocking: 1 }), listed('tests')) } })
  await carryOn($)
  expect(skills(seen)).toEqual([])
  expect(fixPrompts(seen)).toHaveLength(1)
})

test('with every verdict clean and the ticking turn due, the round settles as round 1, not one back', async ($, on) => {
  const { seen, map } = await resume($, on, { steward: { ticking: true }, runs: [run('principal'), run('tests')], net: { timeline: timeline(listed('principal'), listed('tests')) } })
  await carryOn($)
  expect(skills(seen)).toEqual([])
  expect((map.get('resume-state') as { steward: { round: number } }).steward.round).toBe(1)
})

test('a reviewer kept in a later round is not recorded again as carried forward', async ($, on) => {
  const earlier = run('principal', { agentId: 'round-1' })
  const kept = run('principal', { agentId: 'round-2', round: 2 })
  const { seen } = await resume($, on, { steward: { round: 2 }, runs: [earlier, kept], diff: { since: [] }, net: { timeline: [...timeline(listed('principal')), { type: 'review', round: 2, agents: [listed('principal')] }] } })
  await carryOn($)
  expect(skills(seen)).toEqual(['tests, round 2'])
  expect(recordedRuns(seen).filter(r => r.skill === 'principal' && r.notApplicable !== undefined)).toEqual([])
})

test('a kept verdict with a refused reviewer still settles the round, which asks for the fix', async ($, on) => {
  const { seen } = await resume($, on, { runs: [run('principal', BLOCKER)], net: { timeline: timeline(listed('principal', { blocking: 1 })) }, diff: { refuse: () => 'no room' } })
  await carryOn($)
  expect(skills(seen)).toEqual([])
  expect(fixPrompts(seen)).toHaveLength(1)
  expect(fixPrompts(seen)[0]).toContain('reviewer could not be started')
})

test('a refusal from before the resume says nothing once the reviewer starts', async ($, on) => {
  const { seen } = await resume($, on, { runs: [run('principal'), run('tests', { status: 'failed', reason: 'no room', blocking: undefined })] })
  await carryOn($)
  await answer($, 1)
  expect(status(seen)).toBe('Done')
})

test('a resumed round 1 that reviews after a stop keeps its number and leaves out the recorded reviewer', async ($, on) => {
  const { seen } = await resume($, on, { steward: { afterStop: true } })
  await carryOn($)
  expect(skills(seen)).toEqual(['tests, round 1'])
})

test('a command that starts stewarding over a resumed round 2 takes the next round, not round 1', async ($, on) => {
  const rounds = [...timeline(listed('principal')), { type: 'review', round: 2, agents: [listed('principal')] }]
  const { seen } = await resume($, on, { steward: { round: 2 }, runs: [run('principal', { agentId: 'round-2', round: 2 })], net: { timeline: rounds } })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'steward TCK-143' })
  expect(skills(seen)).toEqual(['principal, round 3', 'tests, round 3'])
})

test('a resumed round that waited for the checkout still leaves out the recorded reviewer', async ($, on) => {
  const shell: Workspace = { cwd: '/work/web', root: '/work', checkouts: { '/work/web': { origin: 'https://github.com/acme/web-app', head: HEAD, changed: ['app/cards.ts'], skills: BOTH } } }
  const { seen } = await resume($, on, { diff: { workspace: shell } })
  shell.cwd = '/tmp/elsewhere'
  await carryOn($)
  expect(skills(seen)).toEqual([])
  shell.cwd = '/work/web'
  await carryOn($)
  expect(skills(seen)).toEqual(['tests, round 1'])
})

test('the resumed mark does not outlast the round it starts', async ($, on) => {
  const { seen, map } = await resume($, on)
  await carryOn($)
  expect((map.get('resume-state') as { steward: { resumed?: boolean } }).steward.resumed).toBeUndefined()
  expect(skills(seen)).toEqual(['tests, round 1'])
})

test('a run voided before the resume does not keep the resumed round from settling clean', async ($, on) => {
  const { seen } = await resume($, on, { runs: [run('principal', { status: 'failed', voided: 'HEAD moved', blocking: undefined })] })
  await carryOn($)
  await answer($, 1)
  await answer($, 2)
  expect(status(seen)).toBe('Done')
})

test('a command that finds every verdict in submits no prompt itself: the round settles just after it', async ($, on) => {
  const { seen, minute } = await resume($, on, { runs: [run('principal', BLOCKER), run('tests')], net: { timeline: timeline(listed('principal', { blocking: 1 }), listed('tests')) } })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'steward TCK-143' })
  expect(skills(seen)).toEqual([])
  expect(fixPrompts(seen)).toEqual([])
  await minute()
  expect(fixPrompts(seen)).toHaveLength(1)
})
