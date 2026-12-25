import { expect, test } from 'claude-code/testing'

import { PRINCIPAL, RUN, SKILLS, engine, finishTurn, start } from './helpers'
import type { Net } from './helpers'

// TCM-202: Tick-it's pull request head can lag a push, so the remote branch says whether the commit is pushed.
const HEAD = 'ab12'.repeat(10)
const OLD = 'cd34'.repeat(10)
const BRANCH = 'tck-143-picker'
const pr = (extra: Record<string, unknown> = {}): Net['pullRequests'] => [{ number: 12, state: 'open', draft: false, ci: 'success', headSha: HEAD, branch: BRANCH, ...extra }]
const pushed = { [BRANCH]: HEAD }
// The reviewer that reads CI (TCK-157).
const TESTS = { '.tick-it/skills/tests/SKILL.md': '---\nname: tests\ndescription: Runs the checks\nmodel: claude-sonnet-5-5\n---\nRead the CI result.' }

type Diff = Parameters<typeof engine>[1]
type $ = Parameters<typeof start>[0]

/** Round 1 blocks on a head Tick-it agrees with; the fix is then committed, and Tick-it still names the head from before it. */
const fixed = async ($: $, on: Parameters<typeof engine>[0], remote: Diff['remoteBranches']) => {
  const diff: Diff = { lines: 10, changed: ['hooks/a.ts'], remoteBranches: remote }
  const net: Net = { pullRequests: pr() }
  const seen = engine(on, diff, true, PRINCIPAL, net)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: hooks/a.ts:1 wrong'))
  net.pullRequests = pr({ headSha: OLD })
  await $.turn.complete(finishTurn(undefined, 'Fixed.'))
  return { seen, diff, net }
}
const needs = (seen: ReturnType<typeof engine>) => seen.ticketCalls.filter(c => c.tool === 'set_needs_human')
const done = (seen: ReturnType<typeof engine>) => seen.ticketCalls.some(c => c.tool === 'update_ticket' && c.args.status === 'Done')

test('a fix the remote branch holds starts the next round though Tick-it names an older head, and raises no need', async ($, on) => {
  const { seen } = await fixed($, on, pushed)
  expect(seen.processes).toContain(`git ls-remote --heads origin refs/heads/${BRANCH}`)
  expect(seen.spawned).toHaveLength(2)
  // The only prompt is the fix of round 1: nothing asks for a push.
  expect(seen.submitted).toHaveLength(1)
  await $.turn.complete(finishTurn(undefined, 'Waiting.'))
  expect(needs(seen)).toEqual([])
})

test('a clean verdict stands on a pushed head Tick-it has not caught up with', async ($, on) => {
  const { seen } = await fixed($, on, pushed)
  await $.turn.complete(finishTurn('agent-2', 'FINDING: 1 fixed\nIt is.\nVERDICT: clean'))
  expect(seen.recorded.flatMap(r => r.args.runs).filter(r => r.agentId.startsWith('agent-')).map(r => [r.agentId, r.status])).toEqual([['agent-1', 'done'], ['agent-2', 'done']])
  expect(seen.submitted).toHaveLength(1)
  expect(needs(seen)).toEqual([])
})

for (const [what, remote] of [['an unpushed commit', { [BRANCH]: OLD }], ['a branch origin does not list', {}]] as const) {
  test(`with ${what} the round still waits and Claude is asked to push`, async ($, on) => {
    const { seen } = await fixed($, on, remote)
    expect(seen.spawned).toHaveLength(1)
    expect(seen.submitted.at(-1)).toContain('round 2 of TCK-143 does not start yet')
    expect(seen.submitted.at(-1)).toContain(`pull request #12 is at ${OLD}`)
    expect(seen.submitted.at(-1)).toContain('commit it and push')
  })
}

for (const [what, remote] of [['git ls-remote fails', undefined], ['git ls-remote does not run', 'throws']] as const) {
  test(`when ${what} the round waits as before, and stops for a person if still so`, async ($, on) => {
    const { seen } = await fixed($, on, remote)
    expect(seen.spawned).toHaveLength(1)
    expect(seen.submitted.at(-1)).toContain(`pull request #12 is at ${OLD}`)
    await $.turn.complete(finishTurn(undefined, 'Pushed already.'))
    expect(seen.spawned).toHaveLength(1)
    expect(needs(seen)).toHaveLength(1)
  })
}

test('a branch name git would read as an option is not asked for', async ($, on) => {
  const seen = engine(on, { lines: 10, changed: ['hooks/a.ts'], remoteBranches: { '-x': HEAD } }, true, SKILLS, { pullRequests: pr({ headSha: OLD, branch: '-x' }) })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  expect(seen.processes.some(p => p.startsWith('git ls-remote'))).toBe(false)
  expect(seen.spawned).toEqual([])
})

test('a dirty tree still stops the round though the remote branch is at HEAD', async ($, on) => {
  const seen = engine(on, { lines: 10, changed: ['hooks/a.ts'], remoteBranches: pushed, dirty: true }, true, SKILLS, { pullRequests: pr({ headSha: OLD }) })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  const out = (await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })) as { text?: string }
  expect(out.text).toContain('uncommitted changes to tracked files')
  expect(seen.spawned).toEqual([])
  expect(seen.recorded).toEqual([])
})

// What Tick-it says of the old commit says nothing of the pushed one.
for (const [what, old] of [['CI failing', { ci: 'failure' }], ['a conflict and a branch behind', { behind: true, conflicting: true, mergeState: 'conflicting' }]] as const) {
  test(`${what} on the old head asks for no second fix`, async ($, on) => {
    const { seen, net } = await fixed($, on, pushed)
    net.pullRequests = pr({ headSha: OLD, ...old })
    await $.turn.complete(finishTurn('agent-2', 'FINDING: 1 fixed\nIt is.\nVERDICT: clean'))
    expect(seen.submitted).toHaveLength(1)
  })
}

test('CI of the old head does not start the tests reviewer: it waits until Tick-it has CI for the pushed head', async ($, on) => {
  const waits: (() => void)[] = []
  on('clock.every', () => new Promise<{ value: undefined }>(resolve => void waits.push(() => resolve({ value: undefined }))) as never)
  const minute = async () => {
    for (const pass of waits.splice(0)) pass()
    await new Promise(resolve => setTimeout(resolve, 30))
  }
  const net: Net = { pullRequests: pr({ headSha: OLD }) }
  const seen = engine(on, { lines: 10, changed: ['hooks/a.ts'], remoteBranches: pushed }, true, { ...PRINCIPAL, ...TESTS }, net)
  const tests = () => seen.spawned.filter(one => one.description.includes('review: tests')).length
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  const out = (await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })) as { text?: string }
  expect(out.text).toContain(`tests waits for CI on head ${HEAD.slice(0, 12)}`)
  await minute()
  expect(tests()).toBe(0)
  net.pullRequests = pr()
  await minute()
  expect(tests()).toBe(1)
})

test('a pull request with no CI at its old head has none to wait for', async ($, on) => {
  const seen = engine(on, { lines: 10, changed: ['hooks/a.ts'], remoteBranches: pushed }, true, TESTS, { pullRequests: pr({ headSha: OLD, ci: null }) })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  const out = (await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })) as { text?: string }
  expect(out.text).not.toContain('waits for CI')
  expect(seen.spawned.length).toBeGreaterThan(0)
  expect(done(seen)).toBe(false)
})
