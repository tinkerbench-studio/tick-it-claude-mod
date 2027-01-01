import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { FIX_HELPER } from '../hooks/reviews'
import { ONE_PUSH } from '../hooks/register'
import { PANE, PRINCIPAL_ONLY, RUN, STARTED, engine, finishReview, finishTurn, start, typed } from './helpers'

// TCM-229: with steward.fixHelper, the fix of an M or L change is asked of one helper, whose usage is recorded as the fix's.
type Ctx = Parameters<Parameters<typeof test>[1]>[0]

const ON = '{ "steward": { "fixHelper": true } }'
const skills = (config?: string) => ({ ...PRINCIPAL_ONLY, ...(config === undefined ? {} : { '.tick-it/config.json': config }) })
/** Changed lines of each size. */
const LINES = { XS: 10, S: 200, M: 500, L: 1000 }

/** TCK-143 taken and done with `lines` changed lines, and its first review round blocking. */
const blocked = async ($: Ctx, on: On, lines: number, config?: string, started = false) => {
  const seen = engine(on, { lines }, true, skills(config))
  await start($)
  // A session Tick-it started, whose pane says the unattended spend.
  if (started) await $.prompt.submit(typed(STARTED.replace('TCK-151', 'TCK-143')))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: hooks/a.ts:1 wrong'))
  return seen
}
type Seen = ReturnType<typeof engine>
const fixRuns = (seen: Seen) => seen.recorded.flatMap(c => c.args.runs).filter(r => r.kind === 'fix')
const helper = ($: Ctx, description: string = 'Fix the round') => $.agent.spawn({ prompt: 'Fix them.', description, subagentType: 'general-purpose' })

for (const size of ['M', 'L'] as const)
  test(`with steward.fixHelper, the fix prompt of an ${size} change asks for one helper, and still for one push`, async ($, on) => {
    const seen = await blocked($, on, LINES[size], ON)
    expect(seen.submitted).toHaveLength(1)
    expect(seen.submitted[0]?.endsWith(`\n${FIX_HELPER}`)).toBe(true)
    // The commits and the push the prompt asks for are the helper's to make.
    expect(seen.submitted[0]).toContain(ONE_PUSH)
    for (const ask of ['start one general-purpose subagent', 'run_in_background false', 'commit, push', 'record on the ticket', 'check with git that the fixes are committed and pushed']) expect(FIX_HELPER).toContain(ask)
  })

for (const [name, size, config] of [
  ['an XS change', 'XS', ON],
  ['an S change', 'S', ON],
  ['a repository with no config file', 'M', undefined],
  ['a config without the setting', 'M', '{ "steward": { "quiet": true } }'],
  ['the setting off', 'M', '{ "steward": { "fixHelper": false } }'],
  ['a value that is not true', 'M', '{ "steward": { "fixHelper": "yes" } }'],
] as const)
  test(`${name} gets the fix prompt as before`, async ($, on) => {
    const seen = await blocked($, on, LINES[size], config)
    expect(seen.submitted).toHaveLength(1)
    expect(seen.submitted[0]).not.toContain('helper')
    // Line for line what it was before the setting: the ask and the finding.
    expect(seen.submitted[0]?.split('\n')).toEqual([
      `Round 1 review of TCK-143 found 1 blocking finding. Fix each one within the ticket, then stop. tick-it reviews again when you finish. ${ONE_PUSH}`,
      '- [principal] BLOCKING: hooks/a.ts:1 wrong',
    ])
    // Nor is a subagent of that fix held in the foreground or recorded as its cost.
    const { agentId } = (await helper($)) as { agentId: string }
    expect(seen.background[agentId]).not.toBe(false)
    await $.turn.complete(finishTurn(agentId, 'Done.'))
    expect(fixRuns(seen)).toEqual([])
  })

test('the helper runs in the foreground, its turn is recorded as the round’s fix and counted as unattended spend, and the next round follows', async ($, on) => {
  const seen = await blocked($, on, LINES.M, ON, true)
  const { agentId } = (await helper($)) as { agentId: string }
  expect(seen.background[agentId]).toBe(false)
  await $.turn.complete(finishTurn(agentId, 'Fixed, committed and pushed.'))
  expect(fixRuns(seen)).toEqual([expect.objectContaining({ agentId: expect.stringContaining(`turn-${agentId}-`), ticket: 'TCK-143', kind: 'fix', round: 1, status: 'done', model: 'claude-opus-5-5', usage: { input: 20_000, output: 4_000, cacheRead: 100_000, cacheWrite: 10_000 }, costUsd: 0.23 })])
  const pane = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  let text = ''
  for (let tries = 0; tries < 40 && !text.includes('unattended spend'); tries++) {
    text = (await pane.find({ key: 'steward' }))?.text ?? ''
    if (!text.includes('unattended spend')) await new Promise(resolve => setTimeout(resolve, 25))
  }
  // The reviewer's $0.23 and the helper's.
  expect(text).toContain('$0.46')
  // The session's own turn ends the fix: the next round reviews it, and records its verdict.
  const before = seen.spawned.length
  await $.turn.complete(finishTurn(undefined, 'The helper fixed it.'))
  expect(seen.spawned).toHaveLength(before + 1)
  await $.turn.complete(finishTurn(seen.spawned.at(-1)!.agentId, 'VERDICT: clean'))
  expect(seen.recorded.flatMap(c => c.args.runs).filter(r => r.kind === undefined).map(r => r.round)).toEqual([1, 2])
})

test('an agent the helper starts is recorded with the fix too, and its background is its own', async ($, on) => {
  const seen = await blocked($, on, LINES.M, ON)
  const first = (await helper($)) as { agentId: string }
  const nested = (await $.agent.spawn({ prompt: 'Look.', description: 'Search', subagentType: 'general-purpose', parentAgentId: first.agentId })) as { agentId: string }
  expect(seen.background[nested.agentId]).not.toBe(false)
  await $.turn.complete(finishTurn(nested.agentId, 'Found.'))
  expect(fixRuns(seen).map(r => r.round)).toEqual([1])
})

test('a helper’s report that reads like a review is its fix, not an unrecorded review', async ($, on) => {
  const seen = await blocked($, on, LINES.M, ON)
  const { agentId } = (await helper($)) as { agentId: string }
  await $.turn.complete(finishTurn(agentId, 'VERDICT: clean'))
  expect(fixRuns(seen)).toHaveLength(1)
  expect(seen.toasts.join('\n')).not.toContain('did not start')
})

test('the helper’s set_needs_human decide-finding stops the steward, as the session’s own does', async ($, on) => {
  const seen = await blocked($, on, LINES.M, ON)
  const { agentId } = (await helper($)) as { agentId: string }
  await $.tool.call({ tool: 'mcp__Tick-It__set_needs_human', tool_use_id: 'tu-n', agentId, repository: 'acme/web-app', key: 'TCK-143', kind: 'decide-finding', note: 'Recommend accepted: covered elsewhere.' } as never)
  const spawned = seen.spawned.length
  await $.turn.complete(finishTurn(undefined, 'The helper recommends accepting it.'))
  expect(seen.spawned).toHaveLength(spawned)
})

for (const [name, size, config, asks] of [
  ['an M change with the setting are asked of a helper', 'M', ON, true],
  ['an S change get the prompt without one', 'S', ON, false],
  ['a repository without the setting get the prompt without one', 'M', undefined, false],
] as const)
  test(`findings a stop left unsent, of ${name}, when r sends them`, async ($, on) => {
    const waits: (() => void)[] = []
    on('clock.every', () => new Promise<{ value: undefined }>(resolve => void waits.push(() => resolve({ value: undefined }))) as never)
    const both = { ...skills(config), '.tick-it/skills/tests/SKILL.md': '---\nname: tests\nmodel: claude-sonnet-5-5\n---\nRead the CI result.' }
    const seen = engine(on, { lines: LINES[size] }, true, both, { pullRequests: [{ number: 12, state: 'open', draft: false, ci: 'pending', behind: false, headSha: 'ab12'.repeat(10) }] })
    await start($)
    await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
    await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
    await $.turn.complete(finishTurn('agent-1', 'BLOCKING: hooks/a.ts:1 wrong'))
    seen.advance(60 * 60_000)
    for (const pass of waits.splice(0)) pass()
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(seen.submitted).toEqual([])
    const pane = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
    await pane.press({ key: 'review-again' })
    expect(seen.submitted).toHaveLength(1)
    expect(seen.submitted[0]).toContain('hooks/a.ts:1 wrong')
    expect(seen.submitted[0]?.endsWith(`\n${FIX_HELPER}`)).toBe(asks)
    expect(seen.submitted[0]?.includes('helper')).toBe(asks)
    const { agentId } = (await helper($)) as { agentId: string }
    expect(seen.background[agentId] === false).toBe(asks)
  })

for (const [name, presses] of [
  ['r', ['review-again']],
  ['s and then r', ['stop-stewarding', 'review-again']],
] as const)
  test(`${name} while a helper’s fix is under way keeps its subagent the helper`, async ($, on) => {
    const seen = await blocked($, on, LINES.M, ON)
    const pane = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
    for (const key of presses) await pane.press({ key })
    // Nothing new is asked: the running turn still holds the prompt that asked for the helper.
    expect(seen.submitted).toHaveLength(1)
    const { agentId } = (await helper($)) as { agentId: string }
    expect(seen.background[agentId]).toBe(false)
    await $.turn.complete(finishTurn(agentId, 'Done.'))
    expect(fixRuns(seen)).toHaveLength(1)
  })

test('a helper’s fix that is not pushed gets the push prompt, which asks for no helper, and the round starts once it is pushed', async ($, on) => {
  const head = 'ab12'.repeat(10)
  const old = 'cd34'.repeat(10)
  const branch = 'tck-143-picker'
  const pr = (headSha: string) => [{ number: 12, state: 'open', draft: false, ci: 'success', headSha, branch }]
  const diff: { lines: number; changed: string[]; remoteBranches: Record<string, string> } = { lines: LINES.M, changed: ['hooks/a.ts'], remoteBranches: { [branch]: old } }
  const net = { pullRequests: pr(head) }
  const seen = engine(on, diff, true, skills(ON), net)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: hooks/a.ts:1 wrong'))
  net.pullRequests = pr(old)
  expect(await recordedAsFix($, seen)).toBe(1)
  await $.turn.complete(finishTurn(undefined, 'Fixed, not pushed.'))
  expect(seen.submitted).toHaveLength(2)
  expect(seen.submitted[1]).toContain('does not start yet')
  expect(seen.submitted[1]).toContain('commit it and push')
  expect(seen.submitted[1]).not.toContain('helper')
  expect(await recordedAsFix($, seen)).toBe(0)
  const before = seen.spawned.length
  diff.remoteBranches = { [branch]: head }
  await $.turn.complete(finishTurn(undefined, 'Pushed.'))
  expect(seen.spawned).toHaveLength(before + 1)
  expect(seen.spawned.at(-1)?.description).toBe('tick-it review: principal on TCK-143, round 2')
})

/** Spawns a subagent and ends its turn: how many fix runs that added. */
const recordedAsFix = async ($: Ctx, seen: Seen, description?: string) => {
  const before = fixRuns(seen).filter(r => String(r.agentId).startsWith('turn-agent-')).length
  const { agentId } = (await helper($, description)) as { agentId: string }
  await $.turn.complete(finishTurn(agentId, 'Done.'))
  return fixRuns(seen).filter(r => String(r.agentId).startsWith('turn-agent-')).length - before
}

test('one of the mod’s own reviewers started during a fix is not a helper', async ($, on) => {
  const seen = await blocked($, on, LINES.M, ON)
  expect(await recordedAsFix($, seen, 'tick-it review: principal on TCK-143, round 1')).toBe(0)
})

test('a subagent of the turn that ticks the acceptance checks after a helper’s fix is not recorded as a fix', async ($, on) => {
  const seen = engine(on, { lines: LINES.M }, true, skills(ON), { acceptanceItems: true })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: wrong'))
  await $.turn.complete(finishTurn(undefined, 'Fixed.'))
  await $.turn.complete(finishTurn(seen.spawned.at(-1)!.agentId, 'VERDICT: clean'))
  expect(seen.submitted.at(-1)).toContain('not ticked')
  expect(seen.submitted.at(-1)).not.toContain('helper')
  expect(await recordedAsFix($, seen)).toBe(0)
})

test('a subagent of the turn asked to commit after a helper’s fix is not recorded as a fix', async ($, on) => {
  const diff: { lines: number; dirty?: boolean } = { lines: LINES.M }
  const seen = engine(on, diff, true, skills(ON))
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: wrong'))
  diff.dirty = true
  await $.turn.complete(finishTurn(undefined, 'Fixed, not committed.'))
  expect(seen.submitted.at(-1)?.toLowerCase()).toContain('commit')
  expect(seen.submitted).toHaveLength(2)
  expect(await recordedAsFix($, seen)).toBe(0)
})

test('a fix prompt held for an open question asks for the helper once it is sent, and no subagent counts before', async ($, on) => {
  const seen = engine(on, { lines: LINES.M }, true, skills(ON))
  await start($)
  await $.prompt.submit(typed(STARTED))
  await finishReview($)
  await $.turn.complete(finishTurn(undefined, 'Built it.'))
  await $.prompt.submit(typed('Anything to decide?'))
  await $.tool.call({ tool: 'mcp__plugin_tick-it_tickit__ask_question', tool_use_id: 'tu-q', repository: 'acme/web-app', key: 'TCK-151', session: 's_abc12345', text: 'Which store?', choices: ['D1', 'KV'] } as never)
  await $.turn.complete(finishTurn(undefined, 'Which way should this go?'))
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: wrong\nVERDICT: changes'))
  expect(seen.submitted.filter(p => p.includes(FIX_HELPER))).toEqual([])
  expect(await recordedAsFix($, seen)).toBe(0)
  const pane = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  await pane.press({ key: 'review-again' })
  expect(seen.submitted.filter(p => p.includes(FIX_HELPER))).toHaveLength(1)
  expect(await recordedAsFix($, seen)).toBe(1)
})

test('after the person stops stewarding, a subagent is no longer taken for a fix helper', async ($, on) => {
  const seen = await blocked($, on, LINES.M, ON)
  const pane = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  await pane.press({ key: 'stop-stewarding' })
  expect(await recordedAsFix($, seen)).toBe(0)
})
