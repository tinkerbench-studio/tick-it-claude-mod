import { expect, test } from 'claude-code/testing'

import { pictureLines } from '../hooks/review-pictures'
import type { ReviewRun } from '../types'
import { RUN, engine, finishTurn, start } from './helpers'

const SKILL = { '.tick-it/skills/ux-evidence/SKILL.md': '---\nname: ux-evidence\n---\nLook at the pictures.' }
const shot = (name: string, hash?: string) => ({ key: `r/TCK-143/${name}`, name, ...(hash === undefined ? {} : { hash }) })
type Listing = NonNullable<Parameters<typeof engine>[1]['pictures']>
const BEFORE = [shot('kept.png', 'aaa'), shot('edited.png', 'bbb')]
const AFTER = [shot('kept.png', 'aaa'), shot('edited.png', 'ccc'), shot('added.png', 'ddd')]

/** Round 1 lists `first` and answers blocking; the fix turn ends, and round 2 lists `second`. Answers both prompts. */
const twoRounds = async ($: Parameters<typeof start>[0], on: Parameters<typeof engine>[0], first: Listing, second: Listing, skills = SKILL) => {
  const diff: Parameters<typeof engine>[1] = { lines: 10, pictures: first }
  const seen = engine(on, diff, true, skills)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  diff.pictures = second
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: the label is wrong\nVERDICT: changes'))
  await $.turn.complete(finishTurn(undefined, 'Fixed.'))
  expect(seen.spawned.map(s => s.description.endsWith('round 2'))).toEqual([false, true])
  return { seen, one: seen.spawned[0]?.prompt ?? '', two: seen.spawned[1]?.prompt ?? '' }
}

test('round 2 names the screenshots added or changed since the completed round, and asks to open only those', async ($, on) => {
  const { seen, one, two } = await twoRounds($, on, BEFORE, AFTER)
  expect(one).not.toContain('Screenshots since')
  expect(two).toContain('Screenshots since your last completed review (round 1)')
  expect(two).toContain('Added or changed: "edited.png", "added.png". Open only these.')
  expect(two).toContain('Unchanged (the same content as then, which does not mean they are still right): "kept.png".')
  // The hashes stay in the session.
  expect(seen.recorded.flatMap(r => r.args.runs).filter(r => 'pictures' in r)).toEqual([])
})

test('round 2 still asks to check every required picture and to raise a changed story or page whose picture did not change', async ($, on) => {
  const { two } = await twoRounds($, on, BEFORE, BEFORE)
  expect(two).toContain('Added or changed: none. Open no screenshot.')
  expect(two).toContain('Still check that every required picture is uploaded, and raise a changed story or page whose picture did not change')
})

for (const [why, first, second] of [
  ['a picture now has no hash', BEFORE, [shot('kept.png', 'aaa'), shot('edited.png')]],
  ['the earlier round had no hash', [shot('kept.png')], AFTER],
  ['the listing fails now', BEFORE, 'unreachable'],
  ['the listing threw now', BEFORE, 'throws'],
  ['the answer has no list', BEFORE, 'odd'],
  ['the listing failed in the earlier round', 'unreachable', AFTER],
] as const) {
  test(`the prompt is as before when ${why}`, async ($, on) => {
    const { two } = await twoRounds($, on, first as Listing, second as Listing)
    expect(two).toContain('Look at the pictures.')
    expect(two).not.toContain('Screenshots since')
    expect(two).not.toContain('Open only these')
  })
}

test('a reviewer that is not ux-evidence is told nothing of the pictures, and they are not listed for it', async ($, on) => {
  const { seen, two } = await twoRounds($, on, BEFORE, AFTER, { '.tick-it/skills/principal/SKILL.md': '---\nname: principal\n---\nReview.' })
  expect(two).not.toContain('Screenshots since')
  expect(seen.ticketCalls.filter(c => c.tool === 'list_screenshots')).toEqual([])
})

const run = (round: number, status: ReviewRun['status'], pictures?: Record<string, string>, more: Partial<ReviewRun> = {}): ReviewRun => ({ agentId: `a${round}`, ticket: 'TCK-1', epic: '', round, skill: 'ux-evidence', model: 'm', startedAt: round, status, ...(pictures === undefined ? {} : { pictures }), ...more })
const lines = (runs: ReviewRun[], round = 4) => pictureLines(runs, 'TCK-1', 'ux-evidence', round, { 'a.png': '2' }).join('\n')

test('the pictures are compared with the newest completed run: not a failed, carried-forward, later or other ticket’s one', async () => {
  expect(lines([])).toBe('')
  expect(lines([run(1, 'failed', { 'a.png': '1' }), run(2, 'running', { 'a.png': '1' })])).toBe('')
  expect(lines([run(1, 'done', { 'a.png': '1' }, { ticket: 'TCK-2' }), run(2, 'done', { 'a.png': '1' }, { skill: 'principal' })])).toBe('')
  const told = lines([run(1, 'done', { 'a.png': '2' }), run(2, 'failed', { 'a.png': '9' }), run(3, 'done', undefined, { notApplicable: 'carried' }), run(4, 'done', { 'a.png': '9' })])
  expect(told).toContain('(round 1)')
  expect(told).toContain('Added or changed: none.')
  // The newest completed run has no hashes: an older one's are not used in its place.
  expect(lines([run(1, 'done', { 'a.png': '1' }), run(2, 'done')])).toBe('')
})
