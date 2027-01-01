import { expect, test } from 'claude-code/testing'

import { parseSkill, withBase } from '../hooks/reviews'
import { RUN, engine, finishTurn, start } from './helpers'

const skill = (name: string, front: string) => ({ [`.tick-it/skills/${name}/SKILL.md`]: `---\nname: ${name}\n${front}\n---\nReview.` })
const LIMITED = skill('all', 'carryLines: 30')
// The head every round 1 run reviewed: what `git diff --numstat -z` answers against it is what changed since.
const REVIEWED = 'ab12'.repeat(10)
const since = (numstatZ: string) => ({ lines: 10, changed: ['hooks/a.ts'], since: ['hooks/b.ts'], byCommit: { [REVIEWED]: { numstatZ } } })

/** Round 1 with every reviewer answering `verdict`, then the fix turn ends: which reviewers round 2 started, and what it recorded as carried forward. */
const fixed = async ($: Parameters<typeof start>[0], on: Parameters<typeof engine>[0], diff: Parameters<typeof engine>[1], skills: Record<string, string>, verdict = 'VERDICT: clean', raised: Record<string, unknown>[] = []) => {
  // A failing check keeps the ticket under review after a clean round 1, so a fix follows.
  const pr = { number: 12, state: 'open', draft: false, ci: 'failure', behind: false }
  const findings: Record<string, unknown>[] = []
  const seen = engine(on, diff, true, skills, { pullRequests: [pr], findings })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  for (const [i] of seen.spawned.entries()) await $.turn.complete(finishTurn(`agent-${i + 1}`, verdict))
  pr.ci = 'success'
  // Raised on Tick-it by another session, after this one's clean run.
  findings.push(...raised)
  await $.turn.complete(finishTurn(undefined, 'Fixed.'))
  return {
    ran: seen.spawned.filter(s => s.description.endsWith('round 2')).map(s => s.description.split(' ')[2]),
    carried: seen.recorded.flatMap(r => r.args.runs).filter(r => r.round === 2 && typeof r.notApplicable === 'string'),
  }
}

test('a session start sends a skill’s carryLines with report_review_agents', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, { ...skill('all', 'carryLines: 30 # lines'), ...skill('none', ''), ...skill('zero', 'carryLines: 0') })
  await start($)
  expect(seen.ticketCalls.find(c => c.tool === 'report_review_agents')?.args.agents).toEqual([
    { skill: 'all', description: '', sizes: [], paths: [], carryLines: 30 },
    { skill: 'none', description: '', sizes: [], paths: [] },
    { skill: 'zero', description: '', sizes: [], paths: [], carryLines: 0 },
  ])
})

test('a skill takes its base’s carryLines when it sets none, and its own otherwise', () => {
  const base = parseSkill('base', '---\ncarryLines: 30\n---\nBase.')
  expect(withBase(parseSkill('own', '---\nbase: base\n---\nOwn.'), base).carryLines).toBe(30)
  expect(withBase(parseSkill('own', '---\nbase: base\ncarryLines: 5\n---\nOwn.'), base).carryLines).toBe(5)
})

test('a clean reviewer is not started when the lines added plus removed since its run are at its carryLines', async ($, on) => {
  const { ran, carried } = await fixed($, on, since('12\t8\thooks/b.ts\x000\t10\thooks/c.ts\x00'), LIMITED)
  expect(ran).toEqual([])
  expect(carried).toMatchObject([{ skill: 'all', notApplicable: 'Clean before and 30 lines changed since its last run, at most its carryLines of 30: its clean verdict carries forward.' }])
})

test('it is started when the lines are one over', async ($, on) => {
  const { ran, carried } = await fixed($, on, since('12\t8\thooks/b.ts\x000\t11\thooks/c.ts\x00'), LIMITED)
  expect(ran).toEqual(['all'])
  expect(carried).toEqual([])
})

test('the lines of untracked files count: at the limit it is not started', async ($, on) => {
  const { ran } = await fixed($, on, { ...since('29\t0\thooks/b.ts\x00'), untracked: { 'new.ts': 'one\n' } }, LIMITED)
  expect(ran).toEqual([])
})

test('the lines of untracked files count: one over it is started', async ($, on) => {
  const { ran } = await fixed($, on, { ...since('29\t0\thooks/b.ts\x00'), untracked: { 'new.ts': 'one\ntwo\n' } }, LIMITED)
  expect(ran).toEqual(['all'])
})

test('a reviewer whose paths match the changed files is carried forward under its limit', async ($, on) => {
  const { ran } = await fixed($, on, since('1\t0\thooks/b.ts\x00'), skill('code', 'paths: hooks/*.ts\ncarryLines: 30'))
  expect(ran).toEqual([])
})

test('over the limit, a reviewer whose paths match no changed file is still carried forward', async ($, on) => {
  const diff = { ...since('50\t0\tapi/a.ts\x00'), changed: ['docs/a.md'], since: ['api/a.ts'] }
  const { ran, carried } = await fixed($, on, diff, skill('docs', 'paths: docs/**\ncarryLines: 30'))
  expect(ran).toEqual([])
  expect(carried).toMatchObject([{ skill: 'docs', notApplicable: expect.stringContaining('matches its paths (docs/**)') }])
})

test('a reviewer with a blocking finding open runs, however few lines changed', async ($, on) => {
  const { ran } = await fixed($, on, since('1\t0\thooks/b.ts\x00'), LIMITED, 'BLOCKING: all wrong')
  expect(ran).toEqual(['all'])
})

test('a reviewer with a blocking finding another session raised runs, though its own run here was clean', async ($, on) => {
  const raised = [{ id: 'f1', skill: 'all', file: 'hooks/a.ts', line: 1, text: 'wrong', required: true, fixed: false }]
  const { ran } = await fixed($, on, since('1\t0\thooks/b.ts\x00'), LIMITED, 'VERDICT: clean', raised)
  expect(ran).toEqual(['all'])
})

// Each with no changed file listed, so the paths rule alone would carry it forward.
for (const [name, diff] of [
  ['a binary file changed', { ...since('-\t-\tlogo.png\x00'), since: [] }],
  ['the history was rewritten (HEAD no longer holds its commit)', { ...since('1\t0\thooks/b.ts\x00'), since: [], leftTaken: true }],
  ['git cannot diff against its commit', { ...since(''), since: [], failDiff: true }],
  ['an untracked file is binary', { ...since(''), since: [], untracked: { 'blob.bin': 'a\x00b' } }],
  ['git cannot list the untracked files', { ...since('1\t0\thooks/b.ts\x00'), since: [], failUntracked: true }],
] as const) {
  test(`a reviewer with carryLines runs when the lines cannot be counted: ${name}`, async ($, on) => {
    const { ran } = await fixed($, on, { ...diff }, LIMITED)
    expect(ran).toEqual(['all'])
  })
}

for (const front of ['', 'carryLines: -1', 'carryLines: few']) {
  test(`with no limit (${front || 'no carryLines'}) a clean reviewer runs on a changed file`, async ($, on) => {
    const { ran } = await fixed($, on, since('1\t0\thooks/b.ts\x00'), skill('all', front))
    expect(ran).toEqual(['all'])
  })
}

test('with no carryLines a reviewer is carried forward when nothing changed, even after a rewritten history', async ($, on) => {
  const { ran } = await fixed($, on, { ...since(''), since: [], leftTaken: true }, skill('all', ''))
  expect(ran).toEqual([])
})
