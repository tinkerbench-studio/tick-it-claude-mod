import { expect, test } from 'claude-code/testing'

import { PRINCIPAL, RUN, SKILLS, engine, finishTurn, start, typed } from './helpers'
import type { Net } from './helpers'

// TCK-152: a round reads the pull request's head, or records no clean and no fixed verdict.
const HEAD = 'ab12'.repeat(10)
const OTHER = 'cd34'.repeat(10)
const pr = (headSha = HEAD): Net['pullRequests'] => [{ number: 12, state: 'open', draft: false, ci: 'success', headSha }]

type Diff = Parameters<typeof engine>[1]
type $ = Parameters<typeof start>[0]

/** Takes TCK-143 and sends it to review: round 1's reviewer is running unless the round was refused. */
const reviewing = async ($: $, on: Parameters<typeof engine>[0], diff: Diff = { lines: 10, changed: ['hooks/a.ts'] }, net: Net = { pullRequests: pr() }) => {
  const seen = engine(on, diff, true, PRINCIPAL, net)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  const out = (await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })) as { text?: string }
  return { seen, out }
}
const runs = (seen: ReturnType<typeof engine>) => seen.recorded.flatMap(r => r.args.runs)
const done = (seen: ReturnType<typeof engine>) => seen.ticketCalls.some(c => c.tool === 'update_ticket' && c.args.status === 'Done')

test('uncommitted changes to tracked files at the pull request head start no round and record nothing', async ($, on) => {
  const { seen, out } = await reviewing($, on, { lines: 10, changed: ['hooks/a.ts'], dirty: true })
  expect(out.text).toContain('uncommitted changes to tracked files')
  expect(seen.spawned).toEqual([])
  expect(runs(seen)).toEqual([])
  expect(seen.processes).toContain('git status --porcelain --untracked-files=no')
})

test('uncommitted changes start no round for a ticket with no pull request either', async ($, on) => {
  const { seen } = await reviewing($, on, { lines: 10, changed: ['hooks/a.ts'], dirty: true }, { pullRequests: [] })
  expect(seen.spawned).toEqual([])
})

test('untracked files alone do not stop a round', async ($, on) => {
  const { seen } = await reviewing($, on, { lines: 10, changed: ['hooks/a.ts'], untrackedOnly: true })
  expect(seen.spawned).toHaveLength(1)
})

test('a tree dirtied while the reviewer ran records no clean verdict, and the ticket stays In review', async ($, on) => {
  const diff: Diff = { lines: 10, changed: ['hooks/a.ts'] }
  const { seen } = await reviewing($, on, diff)
  diff.dirty = true
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(runs(seen).map(r => r.status)).toEqual(['failed'])
  expect(runs(seen)[0]).not.toHaveProperty('voided')
  expect(seen.spawned).toHaveLength(1)
  expect(done(seen)).toBe(false)
  expect(seen.submitted).toHaveLength(1)
  expect(seen.submitted[0]).toContain('uncommitted changes to tracked files')
})

test('HEAD moved while the reviewer ran records no clean verdict', async ($, on) => {
  const diff: Diff = { lines: 10, changed: ['hooks/a.ts'] }
  const { seen } = await reviewing($, on, diff, { pullRequests: [] })
  diff.headNow = OTHER
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(runs(seen).map(r => r.status)).toEqual(['failed'])
  expect(done(seen)).toBe(false)
})

/** Round 1 blocks, the fix turn ends clean and committed, and round 2's reviewer is running. */
const secondRound = async ($: $, on: Parameters<typeof engine>[0]) => {
  const diff: Diff = { lines: 10, changed: ['hooks/a.ts'] }
  const { seen } = await reviewing($, on, diff)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: hooks/a.ts:1 wrong'))
  await $.turn.complete(finishTurn(undefined, 'Fixed.'))
  expect(seen.spawned).toHaveLength(2)
  return { seen, diff }
}

test('a fixed verdict over uncommitted changes is recorded as open', async ($, on) => {
  const { seen, diff } = await secondRound($, on)
  diff.dirty = true
  await $.turn.complete(finishTurn('agent-2', 'FINDING: 1 fixed\nIt is.\nVERDICT: clean'))
  const second = runs(seen).filter(r => r.round === 2)
  expect((second[0]?.verdicts as { verdict: string }[]).map(v => v.verdict)).toEqual(['open'])
  expect(done(seen)).toBe(false)
})

test('a fix left uncommitted when the turn ends starts no round; it starts at the end of the turn that commits it', async ($, on) => {
  const diff: Diff = { lines: 10, changed: ['hooks/a.ts'] }
  const { seen } = await reviewing($, on, diff)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: hooks/a.ts:1 wrong'))
  diff.dirty = true
  await $.turn.complete(finishTurn(undefined, 'Fixed, not committed.'))
  await $.turn.complete(finishTurn(undefined, 'Still waiting.'))
  expect(seen.spawned).toHaveLength(1)
  expect(runs(seen).filter(r => r.round === 2)).toEqual([])
  // Asked once for the same reason, after the fix prompt.
  expect(seen.submitted).toHaveLength(2)
  expect(seen.submitted[1]).toContain('round 2 of TCK-143 does not start yet')
  diff.dirty = false
  await $.turn.complete(finishTurn(undefined, 'Committed and pushed.'))
  expect(seen.spawned).toHaveLength(2)
  expect(seen.spawned[1]?.description).toContain('round 2')
})

test('a fix not pushed when the turn ends waits for the pull request head the same way', async ($, on) => {
  const diff: Diff = { lines: 10, changed: ['hooks/a.ts'], unpushed: true }
  const net: Net = { pullRequests: pr() }
  const { seen } = await reviewing($, on, diff, net)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: hooks/a.ts:1 wrong'))
  diff.headNow = OTHER
  await $.turn.complete(finishTurn(undefined, 'Committed.'))
  expect(seen.spawned).toHaveLength(1)
  net.pullRequests = pr(OTHER)
  await $.turn.complete(finishTurn(undefined, 'Pushed.'))
  expect(seen.spawned).toHaveLength(2)
})

test('/tick-it steward during the fix turn starts no round; the turn\'s end does', async ($, on) => {
  const diff: Diff = { lines: 10, changed: ['hooks/a.ts'] }
  const { seen } = await reviewing($, on, diff)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: hooks/a.ts:1 wrong'))
  await $.prompt.submit(typed('carry on'))
  const out = (await $.command.run({ ...RUN, command: 'tick-it', args: 'steward TCK-143' })) as { text?: string }
  expect(out.text).toContain('the fix turn for round 1 of TCK-143 is still running')
  expect(seen.spawned).toHaveLength(1)
  await $.turn.complete(finishTurn(undefined, 'Fixed.'))
  expect(seen.spawned).toHaveLength(2)
})

test('a reviewer that ended over a dirty tree keeps the round from reading clean after the tree is clean again', async ($, on) => {
  const diff: Diff = { lines: 10, changed: ['hooks/a.ts'] }
  const seen = engine(on, diff, true, SKILLS, { pullRequests: pr() })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  diff.dirty = true
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  diff.dirty = false
  await $.turn.complete(finishTurn('agent-2', 'VERDICT: clean'))
  expect(done(seen)).toBe(false)
  expect(seen.submitted).toHaveLength(1)
})

test('a round Tick-it reads as clean is not settled clean over uncommitted changes', async ($, on) => {
  const diff: Diff = { lines: 10, changed: ['hooks/a.ts'] }
  const { seen } = await reviewing($, on, diff, { pullRequests: pr(), recordExtra: { roundVerdict: 'clean' } })
  diff.dirty = true
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: hooks/a.ts:1 wrong'))
  expect(done(seen)).toBe(false)
  expect(seen.submitted[0]).toContain('uncommitted changes to tracked files')
})
