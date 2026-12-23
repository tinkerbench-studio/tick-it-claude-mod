import { expect, test } from 'claude-code/testing'

import { LIMITS } from '../hooks/limits'
import { PANE, RUN, SKILLS, STARTED, engine, finishTurn, start, typed } from './helpers'
import type { Net, Seen } from './helpers'

// The chat's record of how a round ended (TCK-164): one notice the model never reads, for each way a round settles.

const PRINCIPAL = { '.tick-it/skills/principal/SKILL.md': SKILLS['.tick-it/skills/principal/SKILL.md'] ?? '' }
const served = (extra: Record<string, unknown>) => ({
  sizeBudgets: { XS: 11, S: 22, M: 33, L: 44 },
  defaultReviewRounds: { XS: 2, S: 3, M: 5, L: 6 },
  maxReviewRounds: 10,
  briefLines: { memories: 'm', memoryTools: 't', deferredTools: 'd', done: 'x', branch: 'b', addToTicket: ['a'] },
  ...extra,
})
const spend = (costUsd: number, budget = 3) => ({ size: 'XS', runs: 2, costUsd, unpriced: 0, lowerBound: false, budget, remaining: budget - costUsd, overBudget: costUsd > budget })
/** $1.20 of the $3 budget spent: room for another round. */
const COSTED: Net = { modConfig: served({ reviewBudget: 3 }), reviewSpend: spend(1.2) }
const SPEND = 'Review spend: $1.20 of $3.00.'

type Ctx = Parameters<Parameters<typeof test>[1]>[0]
type On = Parameters<Parameters<typeof test>[1]>[1]

/** Takes TCK-143 and moves it to review: round 1's one reviewer is then running. */
const reviewing = async ($: Ctx, on: On, net: Net = COSTED, diff: Parameters<typeof engine>[1] = { lines: 10 }) => {
  const seen = engine(on, diff, true, PRINCIPAL, net)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  return seen
}

const texts = (seen: Seen) => seen.notices.map(n => n.content.map(c => c.text).join(''))

test('a clean round adds one notice, of the type the model does not read, and starts no turn', async ($, on) => {
  const seen = await reviewing($, on)
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(texts(seen)).toEqual([`tick-it: TCK-143 review round 1: clean. Blocking findings: 0. ${SPEND} Clean after 1 round.`])
  // A `system` row with no role is in no request to the model, and nothing was submitted: no turn starts.
  expect(seen.notices[0]?.type).toBe('system')
  expect(seen.notices[0]?.role).toBe(undefined)
  expect(seen.submitted).toHaveLength(0)
})

test('the notice is a named row, drawn in full', async ($, on) => {
  const seen = await reviewing($, on)
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  // Unnamed, the terminal would show it in its verbose views only.
  expect((seen.notices[0] as { name?: string }).name).toBe('tick-it.round')
  const long = `${texts(seen)[0]} ${'What you need to do: a long line. '.repeat(10)}`
  const row = await $.ui.render({ plugin: 'tick-it', surface: 'terminal', component: 'round', requestId: 'row:1', props: { text: long } } as never)
  expect(JSON.stringify(row)).toContain(long)
})

test('a clean round waiting for its pull request says to review and merge it', async ($, on) => {
  const seen = await reviewing($, on, COSTED, { lines: 10, pr: 7 })
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(texts(seen)).toEqual([`tick-it: TCK-143 review round 1: clean. Blocking findings: 0. ${SPEND} Clean after 1 round; Done when its pull request merges. What you need to do: review and merge pull request #7.`])
})

test('where Tick-it merges the clean pull request itself, the notice asks nothing of anyone', async ($, on) => {
  const seen = await reviewing($, on, { ...COSTED, autoMerge: true }, { lines: 10, pr: 7 })
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(texts(seen)).toHaveLength(1)
  expect(texts(seen)[0]).not.toContain('What you need to do')
})

test('fixes asked for adds one notice with the blocking count; the one turn is the fix prompt', async ($, on) => {
  const seen = await reviewing($, on)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: api/a.ts:4 no test\nBLOCKING: api/b.ts:9 wrong\nVERDICT: changes'))
  expect(texts(seen)).toEqual([`tick-it: TCK-143 review round 1: fixes asked for. Blocking findings: 2. ${SPEND}`])
  expect(seen.submitted).toHaveLength(1)
})

test('a clean round with an unticked check says so when it asks for the tick, and again when it stops for a person', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL, COSTED)
  Object.assign(seen.server.find(t => t.key === 'TCK-143') ?? {}, { acceptanceItems: [{ id: 'c1', text: 'It saves', checked: false }] })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(texts(seen)).toEqual([`tick-it: TCK-143 review round 1: clean, but 1 acceptance check is not ticked; Claude is asked to tick them. Blocking findings: 0. ${SPEND}`])
  await $.turn.complete(finishTurn(undefined, 'It saves is not met.'))
  await $.turn.complete(finishTurn('agent-2', 'VERDICT: clean'))
  expect(texts(seen)).toHaveLength(2)
  expect(texts(seen)[1]).toContain('review round 2: clean, but not reviewed. Blocking findings: 0.')
  expect(texts(seen)[1]).toContain('What you need to do: tick the acceptance checks that are met, on the ticket page.')
})

test('a stop at the review budget names the blocking count, the spend and what to do', async ($, on) => {
  const seen = await reviewing($, on, { modConfig: served({ reviewBudget: 3 }), reviewSpend: spend(3.4) })
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: still wrong'))
  expect(texts(seen)).toHaveLength(1)
  expect(texts(seen)[0]).toContain('TCK-143 review round 1: stopped. Blocking findings: 1. Review spend: $3.40 of $3.00.')
  expect(texts(seen)[0]).toContain('What you need to do: fix or accept the open findings on the ticket page; to have one more round, run /tick-it steward TCK-143.')
  expect(seen.submitted).toHaveLength(0)
})

test('a stop past the round limit adds one notice for that round', async ($, on) => {
  const seen = await reviewing($, on, { modConfig: served({ reviewRounds: 1, reviewBudget: null }) })
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: still wrong'))
  await $.turn.complete(finishTurn(undefined, 'Tried again.'))
  await $.turn.complete(finishTurn('agent-2', 'BLOCKING: still wrong'))
  expect(texts(seen)).toHaveLength(2)
  expect(texts(seen)[0]).toContain('review round 1: fixes asked for.')
  expect(texts(seen)[1]).toContain('review round 2: stopped. Blocking findings: 1.')
  expect(texts(seen)[1]).toContain('to have one more round, run /tick-it steward TCK-143.')
})

test('a stop for a reviewer with no verdict says to see why it failed', async ($, on) => {
  const seen = await reviewing($, on)
  await $.turn.complete(finishTurn('agent-1', 'I looked.'))
  await $.turn.complete(finishTurn('agent-2', 'I looked again.'))
  expect(texts(seen)).toHaveLength(1)
  expect(texts(seen)[0]).toContain('review round 1: stopped. Blocking findings: 0.')
  expect(texts(seen)[0]).toContain('What you need to do: see why the reviewer failed, then run /tick-it steward TCK-143 to review again.')
})

/** A round whose reviewer is clean and whose CI fails, with no budget for another reviewer: Claude is asked for the fix, and the pull request settles the round. */
const failingPullRequest = async ($: Ctx, on: On) => {
  const pr = (ci: string) => [{ number: 12, state: 'open', draft: false, ci, behind: false }]
  const net: Net = { modConfig: served({ reviewRounds: 3, reviewBudget: 1 }), reviewSpend: spend(0.97, 1), pullRequests: pr('failure') }
  const seen = await reviewing($, on, net)
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  return { seen, net, pr }
}

test('a stop for CI still pending says to wait for it', async ($, on) => {
  const { seen, net, pr } = await failingPullRequest($, on)
  net.pullRequests = pr('pending')
  await $.turn.complete(finishTurn(undefined, 'Pushed the fix.'))
  expect(texts(seen)).toHaveLength(2)
  expect(texts(seen)[1]).toContain('review round 2: stopped.')
  expect(texts(seen)[1]).toContain('CI is still pending on pull request #12')
  expect(texts(seen)[1]).toContain('What you need to do: wait for CI on the pull request to finish, then run /tick-it steward TCK-143.')
})

test('a stop with the pull request closed asks for a pull request, not for CI', async ($, on) => {
  const { seen, net, pr } = await failingPullRequest($, on)
  net.pullRequests = pr('success').map(p => ({ ...p, state: 'closed' }))
  await $.turn.complete(finishTurn(undefined, 'Pushed the fix.'))
  expect(texts(seen)).toHaveLength(2)
  expect(texts(seen)[1]).toContain('What you need to do: open a pull request for this branch, or reopen it, then run /tick-it steward TCK-143.')
})

test('a stop with the branch not confirmed asks to check it, not to wait', async ($, on) => {
  const { seen, net, pr } = await failingPullRequest($, on)
  net.pullRequests = pr('success').map(p => ({ ...p, behind: null }))
  await $.turn.complete(finishTurn(undefined, 'Pushed the fix.'))
  expect(texts(seen)).toHaveLength(2)
  expect(texts(seen)[1]).toContain('What you need to do: check CI on pull request #12 and whether its branch is behind its base, then run /tick-it steward TCK-143.')
})

test('a stop with CI failing for no confirmed commit asks to check the head, not to wait', async ($, on) => {
  const { seen, net, pr } = await failingPullRequest($, on)
  net.pullRequests = pr('failure').map(p => ({ ...p, headSha: '' }))
  await $.turn.complete(finishTurn(undefined, 'Pushed the fix.'))
  expect(texts(seen)).toHaveLength(2)
  expect(texts(seen)[1]).toContain('What you need to do: check that the checked-out commit is the head of pull request #12 and that CI ran on it, then run /tick-it steward TCK-143.')
})

test('a stop for a pull request still blocking after the fix says to fix the pull request', async ($, on) => {
  const { seen } = await failingPullRequest($, on)
  await $.turn.complete(finishTurn(undefined, 'Tried.'))
  expect(texts(seen)).toHaveLength(2)
  expect(texts(seen)[0]).toContain('review round 1: fixes asked for. Blocking findings: 1.')
  expect(texts(seen)[1]).toContain('review round 2: stopped. Blocking findings: 1.')
  expect(texts(seen)[1]).toContain('What you need to do: fix the pull request (failing CI, a conflict or a branch behind its base), then run /tick-it steward TCK-143.')
})

test('a round whose change is left uncommitted says Claude is asked to commit it', async ($, on) => {
  const diff = { lines: 10, dirty: false }
  const seen = await reviewing($, on, COSTED, diff)
  diff.dirty = true
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(texts(seen)).toHaveLength(1)
  expect(texts(seen)[0]).toContain('review round 1: not clean: the working tree has uncommitted changes to tracked files; Claude is asked to commit and push. Blocking findings: 0.')
  // Still so after the ask: the mod stops, and that adds its own notice only.
  await $.turn.complete(finishTurn(undefined, 'Left it.'))
  expect(texts(seen)).toHaveLength(2)
  expect(texts(seen)[1]).toContain(': stopped.')
})

test('a round that cannot start adds a notice saying why', async ($, on) => {
  const seen = await reviewing($, on, COSTED, { lines: 10, dirty: true })
  expect(texts(seen)).toHaveLength(1)
  expect(texts(seen)[0]).toContain('TCK-143 review, before round 1: stopped. Blocking findings: 0.')
  expect(texts(seen)[0]).toContain('uncommitted changes')
  expect(texts(seen)[0]).toContain('What you need to do: put right what is said above, then run /tick-it steward TCK-143.')
  // Tried again with the tree still dirty, the same stop is written again: it was already told.
  await $.command.run({ ...RUN, command: 'tick-it', args: 'steward TCK-143' })
  expect(texts(seen)).toHaveLength(1)
})

test('a recommendation to accept a finding stops with the decision to make', async ($, on) => {
  const seen = await reviewing($, on)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: still wrong'))
  await $.tool.call({ tool: 'mcp__plugin_tick-it_tickit__set_needs_human', tool_use_id: 'tu-1', repository: 'acme/web-app', key: 'TCK-143', kind: 'decide-finding', note: 'Recommend accepted: it is wrong.' } as never)
  expect(texts(seen)).toHaveLength(2)
  expect(texts(seen)[1]).toContain('review round 1: stopped. Blocking findings: 1.')
  expect(texts(seen)[1]).toContain('What you need to do: decide the finding on the ticket page.')
})

test('a stop for a hold Tick-it names says so', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL, COSTED)
  Object.assign(seen.server.find(t => t.key === 'TCK-143') ?? {}, { reviewState: { heldBack: 'No review has been recorded' } })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(texts(seen)).toHaveLength(1)
  expect(texts(seen)[0]).toContain('review round 1: stopped. Blocking findings: 0.')
  expect(texts(seen)[0]).toContain('No review has been recorded')
  expect(texts(seen)[0]).toContain('What you need to do: put right what is said above, then run /tick-it steward TCK-143.')
})

test('the stop button adds one notice', async ($, on) => {
  const seen = await reviewing($, on)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: still wrong'))
  const ui = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  await ui.press({ key: 'stop-stewarding' })
  expect(texts(seen)).toHaveLength(2)
  expect(texts(seen)[1]).toContain('review round 1: stopped. Blocking findings: 1.')
  expect(texts(seen)[1]).toContain('What you need to do: nothing unless you want another round: then run /tick-it steward TCK-143.')
})

test('a fix a backstop holds back is told as a stop, with what ends it', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL, COSTED)
  await start($)
  await $.prompt.submit(typed(STARTED))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  seen.advance(LIMITS.buildMs + 60_000)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: wrong\nVERDICT: changes'))
  expect(seen.submitted.filter(t => t.includes('review of TCK-151'))).toHaveLength(0)
  expect(texts(seen)).toHaveLength(1)
  expect(texts(seen)[0]).toContain('TCK-151 review round 1: stopped before Claude was asked (fixes asked for). Blocking findings: 1.')
  expect(texts(seen)[0]).toContain('What you need to do: type a prompt: tick-it is stopped and sends nothing until you do.')
})

test('a session that refuses the row still settles the round', async ($, on) => {
  const seen = await reviewing($, on, { ...COSTED, refuseNotices: true })
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(seen.notices).toHaveLength(0)
  expect(seen.server.find(t => t.key === 'TCK-143')?.status).toBe('Done')
})

test('without costs or a readable budget the notice says the spend is unknown', async ($, on) => {
  const seen = await reviewing($, on, { reviewSpend: null })
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(texts(seen)).toEqual(['tick-it: TCK-143 review round 1: clean. Blocking findings: 0. Review spend: unknown. Clean after 1 round.'])
})

test('a stop for a suggested breakdown says to decide it', async ($, on) => {
  const net: Net = { ...COSTED }
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL, net)
  await start($)
  await $.prompt.submit(typed(STARTED.replace('TCK-151', 'TCK-143')))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  net.reportInstructions = ['Tick-it suggests breaking TCK-143 down: its last 3 review rounds in a row each ended with blocking findings. Do not start another fix round.']
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: still wrong'))
  await $.turn.complete(finishTurn(undefined, 'Tried to fix it.'))
  expect(texts(seen)).toHaveLength(2)
  expect(texts(seen)[1]).toContain('review round 1: stopped.')
  expect(texts(seen)[1]).toContain('What you need to do: accept or decline the suggested breakdown; if you decline it, press r to start round 2.')
})

test('a stop for a change left uncommitted with no round left asks for the commit, not for findings', async ($, on) => {
  const diff = { lines: 10, dirty: false }
  const seen = await reviewing($, on, { modConfig: served({ reviewBudget: 3 }), reviewSpend: spend(3.4) }, diff)
  diff.dirty = true
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(texts(seen)).toHaveLength(1)
  expect(texts(seen)[0]).toContain('review round 1: stopped. Blocking findings: 0.')
  expect(texts(seen)[0]).toContain("What you need to do: commit and push the change, with the checkout on the pull request's head, then run /tick-it steward TCK-143.")
})

/** A ticket no review skill applies to: the move to Done is Tick-it's to take or refuse. */
const unreviewed = async ($: Ctx, on: On, net: Net, diff: Parameters<typeof engine>[1]) => {
  const seen = engine(on, diff, true, {}, net)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-147' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  return seen
}

test('a ticket no review skill applies to says it is done without review', async ($, on) => {
  const seen = await unreviewed($, on, COSTED, { lines: 10 })
  expect(texts(seen)).toHaveLength(1)
  expect(texts(seen)[0]).toContain('TCK-147 review, before round 1: done without review. Blocking findings: 0.')
  expect(texts(seen)[0]).not.toContain('What you need to do')
})

test('where Tick-it refuses that move, the notice does not say done and asks for the pull request', async ($, on) => {
  const seen = await unreviewed($, on, COSTED, { lines: 10, pr: 7 })
  expect(texts(seen)).toHaveLength(1)
  expect(texts(seen)[0]).toContain('TCK-147 review, before round 1: not reviewed, and not Done.')
  expect(texts(seen)[0]).toContain('What you need to do: review and merge pull request #7.')
})

test('a clean round whose move to Done Tick-it refuses says why and what to do', async ($, on) => {
  const why = `TCK-143 has an unmet blocker. ${'It waits on other work. '.repeat(10)}`.trim()
  const seen = await reviewing($, on, { ...COSTED, doneMoveRefusal: why })
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(texts(seen)).toHaveLength(1)
  expect(texts(seen)[0]).toContain('review round 1: clean.')
  // However long the refusal, it is in the detail and the command to run is not cut off.
  expect(texts(seen)[0]).toContain(`Tick-it did not take TCK-143 to Done: ${why}`)
  expect(texts(seen)[0]).toContain('What you need to do: see why Tick-it did not take it to Done, then run /tick-it steward TCK-143.')
})

test('a stop with no checkout found says to check the repository out', async ($, on) => {
  const diff: { lines: number; origin?: string } = { lines: 10 }
  const seen = await reviewing($, on, COSTED, diff)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: still wrong'))
  // The shell has moved to another repository by the time the fix turn ends.
  diff.origin = 'https://github.com/acme/other'
  await $.turn.complete(finishTurn(undefined, 'Fixed it.'))
  expect(texts(seen)).toHaveLength(2)
  expect(texts(seen)[1]).toContain('review round 1: stopped.')
  expect(texts(seen)[1]).toContain('What you need to do: check out the ticket’s repository in this session; the review starts when a turn ends with it found.')
})
