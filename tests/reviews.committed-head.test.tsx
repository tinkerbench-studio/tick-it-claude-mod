import { expect, test } from 'claude-code/testing'

import { LIMITS } from '../hooks/limits'
import { PRINCIPAL, RUN, SKILLS, STARTED, engine, finishTurn, start, typed } from './helpers'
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
const needs = (seen: ReturnType<typeof engine>) => seen.ticketCalls.filter(c => c.tool === 'set_needs_human')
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

for (const [what, answer] of [['a clean verdict', 'FINDING: 1 fixed\nIt is.\nVERDICT: clean'], ['a changes verdict with no blocking line', 'FINDING: 1 fixed\nIt is.\nVERDICT: changes'], ['no verdict line', 'FINDING: 1 gone\nRemoved.']] as const) {
  test(`a fixed or gone verdict over uncommitted changes with ${what} records none, and asks for the commit instead of a fix`, async ($, on) => {
    const { seen, diff } = await secondRound($, on)
    diff.dirty = true
    await $.turn.complete(finishTurn('agent-2', answer))
    const second = runs(seen).filter(r => r.round === 2)
    expect(second.map(r => r.status)).toEqual(['failed'])
    expect(second[0]?.verdicts ?? []).toEqual([])
    expect(seen.spawned).toHaveLength(2)
    expect(seen.submitted).toHaveLength(2)
    expect(seen.submitted[1]).toContain('does not start yet')
    expect(done(seen)).toBe(false)
  })
}

test('with a blocking finding of its own, a fixed verdict over uncommitted changes is recorded as open', async ($, on) => {
  const { seen, diff } = await secondRound($, on)
  diff.dirty = true
  await $.turn.complete(finishTurn('agent-2', 'FINDING: 1 fixed\nIt is.\nBLOCKING: hooks/a.ts:2 also wrong\nVERDICT: changes'))
  const second = runs(seen).filter(r => r.round === 2)
  expect((second[0]?.verdicts as { verdict: string }[]).map(v => v.verdict)).toEqual(['open'])
})

test('a run that ended over a dirty tree is not run again when Tick-it calls the round incomplete', async ($, on) => {
  const diff: Diff = { lines: 10, changed: ['hooks/a.ts'] }
  const { seen } = await reviewing($, on, diff, { pullRequests: pr(), recordExtra: { roundVerdict: 'incomplete' } })
  diff.dirty = true
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(seen.spawned).toHaveLength(1)
  expect(seen.submitted).toHaveLength(1)
})

test('the same reason still standing after the ask stops the steward with a need for a person', async ($, on) => {
  const diff: Diff = { lines: 10, changed: ['hooks/a.ts'] }
  const { seen } = await reviewing($, on, diff)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: hooks/a.ts:1 wrong'))
  diff.dirty = true
  await $.turn.complete(finishTurn(undefined, 'Fixed, not committed.'))
  expect(needs(seen)).toEqual([])
  await $.turn.complete(finishTurn(undefined, 'Cannot commit it.'))
  expect(seen.spawned).toHaveLength(1)
  expect(seen.submitted).toHaveLength(2)
  expect(needs(seen)).toHaveLength(1)
  expect(String(needs(seen)[0]?.args.note)).toContain('uncommitted changes to tracked files')
})

test('a pull request that cannot be read is not compared with the head it last gave', async ($, on) => {
  const diff: Diff = { lines: 10, changed: ['hooks/a.ts'] }
  const net: Net = { pullRequests: pr() }
  const { seen } = await reviewing($, on, diff, net)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: hooks/a.ts:1 wrong'))
  net.pullRequests = 'unreachable'
  diff.headNow = OTHER
  await $.turn.complete(finishTurn(undefined, 'Fixed and pushed.'))
  await $.turn.complete(finishTurn('agent-2', 'FINDING: 1 fixed\nIt is.\nVERDICT: clean'))
  expect(runs(seen).filter(r => r.round === 2).map(r => r.status)).toEqual(['done'])
})

test('a fix left uncommitted when the turn ends starts no round; it starts at the end of the turn that commits it', async ($, on) => {
  const diff: Diff = { lines: 10, changed: ['hooks/a.ts'] }
  const { seen } = await reviewing($, on, diff)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: hooks/a.ts:1 wrong'))
  diff.dirty = true
  await $.turn.complete(finishTurn(undefined, 'Fixed, not committed.'))
  expect(seen.spawned).toHaveLength(1)
  expect(runs(seen).filter(r => r.round === 2)).toEqual([])
  // Asked after the fix prompt.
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

const stops = (seen: ReturnType<typeof engine>) => seen.ticketCalls.filter(c => c.tool === 'report_session' && c.args.status === 'stopped').map(c => c.args.stop)

/** The fix turn of round 1 ends with the round still held, is asked to finish, and ends the same way: the mod stops. */
const heldTwice = async ($: $, on: Parameters<typeof engine>[0], held: Partial<NonNullable<Diff>>) => {
  const diff: Diff = { lines: 10, changed: ['hooks/a.ts'] }
  const { seen } = await reviewing($, on, diff)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: hooks/a.ts:1 wrong'))
  Object.assign(diff, held)
  await $.turn.complete(finishTurn(undefined, 'Fixed.'))
  await queuedTurn($, seen.submitted.at(-1) ?? '', 'Nothing more to do.')
  return seen
}

test('a round still held because the pull request head differs stops with head-differs and the checked-out commit', async ($, on) => {
  const seen = await heldTwice($, on, { headNow: OTHER, unpushed: true })
  expect(stops(seen)).toMatchObject([{ code: 'head-differs', round: 1, head: OTHER }])
})

test('a round still held over a dirty tree stops with other', async ($, on) => {
  const seen = await heldTwice($, on, { dirty: true })
  expect(stops(seen)).toMatchObject([{ code: 'other', round: 1, head: HEAD }])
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

/** A turn of the person's is running while the reviewer answers, so the steward's prompt is queued behind it. */
const behindATypedTurn = async ($: $, on: Parameters<typeof engine>[0], answer: string, dirty = false) => {
  const diff: Diff = { lines: 10, changed: ['hooks/a.ts'] }
  const { seen } = await reviewing($, on, diff)
  await $.prompt.submit(typed('something else'))
  await $.turn.start({ text: 'something else', turnId: 'typed' })
  diff.dirty = dirty
  await $.turn.complete(finishTurn('agent-1', answer))
  await $.turn.complete({ ...finishTurn(undefined, 'Did the other thing.'), turnId: 'typed' })
  return { seen, diff }
}
/** The queued prompt's own turn. */
const queuedTurn = async ($: $, text: string, answer: string, turnId = 'queued') => {
  await $.turn.start({ text, turnId })
  await $.turn.complete({ ...finishTurn(undefined, answer), turnId })
}

test('the turn running when the fix prompt is sent starts no round when it ends; the fix turn does', async ($, on) => {
  const { seen } = await behindATypedTurn($, on, 'BLOCKING: hooks/a.ts:1 wrong')
  expect(seen.spawned).toHaveLength(1)
  // Another queued turn that runs before the fix prompt's is waited out too.
  await queuedTurn($, 'and another', 'Done that.', 'second')
  expect(seen.spawned).toHaveLength(1)
  await $.turn.start({ text: seen.submitted.find(p => p.startsWith('Round 1 review')) ?? '', turnId: 'fix' })
  const out = (await $.command.run({ ...RUN, command: 'tick-it', args: 'steward TCK-143' })) as { text?: string }
  expect(out.text).toContain('the fix turn for round 1 of TCK-143 is still running')
  await $.turn.complete({ ...finishTurn(undefined, 'Fixed.'), turnId: 'fix' })
  expect(seen.spawned).toHaveLength(2)
})

test('an ask made while another turn runs is not counted as ignored when that turn ends', async ($, on) => {
  const { seen, diff } = await behindATypedTurn($, on, 'VERDICT: clean', true)
  expect(needs(seen)).toEqual([])
  expect(seen.submitted.filter(p => p.includes('does not start yet'))).toHaveLength(1)
  diff.dirty = false
  await queuedTurn($, seen.submitted.find(p => p.includes('does not start yet')) ?? '', 'Committed and pushed.')
  expect(seen.spawned).toHaveLength(2)
})

/** A reviewer answers clean over a dirty tree, then the commit is made and the turn ends. */
const voidedRound = async ($: $, diff: Diff, round: number) => {
  diff.dirty = true
  await $.turn.complete(finishTurn(`agent-${round}`, 'VERDICT: clean'))
  diff.dirty = false
  await $.turn.complete(finishTurn(undefined, 'Committed and pushed.'))
}

test('voided rounds stop at the further round past the limit, with a need for a person', async ($, on) => {
  const diff: Diff = { lines: 10, changed: ['hooks/a.ts'] }
  const { seen } = await reviewing($, on, diff, { pullRequests: pr(), reviewRounds: { XS: 2, S: 2, M: 2, L: 2 } })
  for (const round of [1, 2]) await voidedRound($, diff, round)
  expect(seen.spawned).toHaveLength(3)
  expect(needs(seen)).toEqual([])
  await voidedRound($, diff, 3)
  expect(seen.spawned).toHaveLength(3)
  expect(seen.submitted).toHaveLength(2)
  expect(needs(seen)).toHaveLength(1)
  expect(String(needs(seen)[0]?.args.note)).toContain('no reviewer round is left after round 3')
  expect(done(seen)).toBe(false)
})

test('a voided round with no room in the review budget stops instead of waiting for another one', async ($, on) => {
  const diff: Diff = { lines: 10, changed: ['hooks/a.ts'] }
  const modConfig = { sizeBudgets: { XS: 11, S: 22, M: 33, L: 44 }, defaultReviewRounds: { XS: 2, S: 3, M: 5, L: 6 }, maxReviewRounds: 10, briefLines: { memories: 'm', memoryTools: 't', deferredTools: 'd', done: 'x', branch: 'b', addToTicket: ['a'] }, reviewBudget: 3 }
  const { seen } = await reviewing($, on, diff, { pullRequests: pr(), modConfig, reviewSpend: { costUsd: 3, budget: 3, remaining: 0 } })
  await voidedRound($, diff, 1)
  expect(seen.spawned).toHaveLength(1)
  expect(seen.submitted).toEqual([])
  expect(needs(seen)).toHaveLength(1)
  expect(String(needs(seen)[0]?.args.note)).toContain('review budget is reached')
  expect(done(seen)).toBe(false)
})

test('a turn queued ahead of the fix prompt, sent while none was running, starts no round when it ends', async ($, on) => {
  const { seen } = await reviewing($, on)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: hooks/a.ts:1 wrong'))
  await queuedTurn($, 'something typed before', 'Done that.', 'ahead')
  expect(seen.spawned).toHaveLength(1)
  await queuedTurn($, seen.submitted[0] ?? '', 'Fixed.', 'fix')
  expect(seen.spawned).toHaveLength(2)
})

test('a fix prompt the backstops hold is waited for by nothing: a later turn end still starts the round', async ($, on) => {
  const seen = engine(on, { lines: 10, changed: ['hooks/a.ts'] }, true, PRINCIPAL, { pullRequests: pr() })
  await start($)
  await $.prompt.submit(typed(STARTED.replace('TCK-151', 'TCK-143')))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  seen.advance(LIMITS.buildMs + 60_000)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: hooks/a.ts:1 wrong'))
  expect(seen.submitted.filter(p => p.startsWith('Round 1 review'))).toEqual([])
  await $.prompt.submit(typed('Fix it, then stop.'))
  await queuedTurn($, 'Fix it, then stop.', 'Fixed.', 'person')
  expect(seen.spawned).toHaveLength(2)
})
