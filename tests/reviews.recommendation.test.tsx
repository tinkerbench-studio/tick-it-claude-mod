import { expect, test } from 'claude-code/testing'

import { PANE, RUN, SKILLS, engine, finishTurn, start } from './helpers'
import type { Net, Seen } from './helpers'

// A stop at the review budget or the round ceiling shows what Tick-it recommends (TCK-186), in the chat's notice and the stewarding pane.

const PRINCIPAL = { '.tick-it/skills/principal/SKILL.md': SKILLS['.tick-it/skills/principal/SKILL.md'] ?? '' }
const served = (extra: Record<string, unknown>) => ({ sizeBudgets: { XS: 11, S: 22, M: 33, L: 44 }, defaultReviewRounds: { XS: 2, S: 3, M: 5, L: 6 }, maxReviewRounds: 10, briefLines: { memories: 'm', memoryTools: 't', deferredTools: 'd', done: 'x', branch: 'b', addToTicket: ['a'] }, ...extra })
const spend = (costUsd: number) => ({ size: 'XS', runs: 2, costUsd, unpriced: 0, lowerBound: false, budget: 3, remaining: 3 - costUsd, overBudget: costUsd > 3 })
const recommend = (action: string, extra: Record<string, unknown> = {}) => ({ action, reason: 'The open blockers are falling', finishUsd: 2, splitUsd: 5, raiseToUsd: 6, ...extra })
const LINE = (action: string) => `Tick-it recommends ${action}: The open blockers are falling. Estimates: finish $2.00, split $5.00, raise to $6.00.`

type Ctx = Parameters<Parameters<typeof test>[1]>[0]
type On = Parameters<Parameters<typeof test>[1]>[1]

/** One way the mod stops at a ceiling: each is one of the stopByMod calls with the budget or rounds-exhausted code. */
type Stop = { name: string; code: string; net: () => Net; dirty?: boolean; run: ($: Ctx, diff: { dirty?: boolean }) => Promise<void> }

const BUDGET: Stop = {
  name: 'the review budget with findings open',
  code: 'budget',
  net: () => ({ modConfig: served({ reviewRounds: 3, reviewBudget: 3 }), reviewSpend: spend(3) }),
  run: async $ => void (await $.turn.complete(finishTurn('agent-1', 'BLOCKING: still wrong'))),
}
const ROUNDS: Stop = {
  name: 'the round ceiling with findings open',
  code: 'rounds-exhausted',
  net: () => ({ modConfig: served({ reviewRounds: 1, reviewBudget: null }) }),
  run: async $ => {
    await $.turn.complete(finishTurn('agent-1', 'BLOCKING: still wrong'))
    await $.turn.complete(finishTurn(undefined, 'Tried again.'))
    await $.turn.complete(finishTurn('agent-2', 'BLOCKING: still wrong'))
  },
}
/** A clean answer over uncommitted changes, with no budget for the round the commit would need. */
const CHECKOUT: Stop = {
  name: 'the review budget with the checkout not the pull request’s head',
  code: 'budget',
  net: () => ({ modConfig: served({ reviewRounds: 3, reviewBudget: 3 }), reviewSpend: spend(3) }),
  run: async ($, diff) => {
    diff.dirty = true
    await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  },
}

const stopped = async ($: Ctx, on: On, stop: Stop, recommendation?: Net['reviewRecommendation']) => {
  const diff: { lines: number; dirty?: boolean } = { lines: 10 }
  const net: Net = { ...stop.net(), ...(recommendation === undefined ? {} : { reviewRecommendation: recommendation }) }
  const seen = engine(on, diff, true, PRINCIPAL, net)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await stop.run($, diff)
  return seen
}

const notice = (seen: Seen) => seen.notices.at(-1)?.content.map(c => c.text).join('') ?? ''

const section = async ($: Ctx) => {
  const pane = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  const text = (await pane.find({ key: 'steward' }))?.text ?? ''
  await pane.unmount()
  return text
}

const reportedCode = (seen: Seen) => seen.ticketCalls.filter(c => c.tool === 'report_session' && c.args.status === 'stopped').map(c => (c.args.stop as { code: string }).code)

for (const stop of [BUDGET, ROUNDS, CHECKOUT]) {
  test(`a stop at ${stop.name} shows the recommendation in the notice and the pane`, async ($, on) => {
    const seen = await stopped($, on, stop, recommend('raise'))
    expect(reportedCode(seen)).toEqual([stop.code])
    expect(notice(seen)).toContain('stopped.')
    expect(notice(seen)).toContain(` ${LINE('raise')} What you need to do:`)
    expect(await section($)).toContain(LINE('raise'))
  })
}

test('a null estimate is left out, not shown as zero or null', async ($, on) => {
  const seen = await stopped($, on, BUDGET, recommend('split', { finishUsd: null, raiseToUsd: null }))
  expect(notice(seen)).toContain('Tick-it recommends split: The open blockers are falling. Estimates: split $5.00. What you need to do:')
  const pane = await section($)
  expect(pane).toContain('Estimates: split $5.00.')
  for (const text of [notice(seen), pane]) {
    expect(text).not.toContain('finish $')
    expect(text).not.toContain('raise to')
    expect(text).not.toContain('null')
  }
})

test('with every estimate null, only the action and reason are shown', async ($, on) => {
  const seen = await stopped($, on, BUDGET, recommend('raise', { finishUsd: null, splitUsd: null, raiseToUsd: null }))
  expect(notice(seen)).toContain('Tick-it recommends raise: The open blockers are falling. What you need to do:')
  expect(await section($)).not.toContain('Estimates')
})

// What the notice and the pane read with no recommendation at all, which each of the three below must match exactly.
for (const [name, given] of [
  ['get_ticket carries no reviewRecommendation', undefined],
  ['reviewRecommendation is null', null],
  ['the read of it fails', 'unreadable'],
] as const) {
  test(`when ${name}, the notice and the pane read as without one`, async ($, on) => {
    const seen = await stopped($, on, BUDGET, given)
    expect(notice(seen)).toBe(
      'tick-it: TCK-143 review round 1: stopped. Blocking findings: 1. Review spend: $3.00 of $3.00. Review budget $3 reached ($3.00 spent over 1 round), 1 blocking finding still open, no clean round. What you need to do: fix or accept the open findings on the ticket page; to have one more round, run /tick-it steward TCK-143.',
    )
    expect(await section($)).not.toContain('recommends')
  })
}

for (const action of ['raise', 'follow-up']) {
  for (const stop of [BUDGET, ROUNDS]) {
    test(`with ${action} recommended, a stop at ${stop.name} submits no prompt that asks Claude to raise a budget or defer findings`, async ($, on) => {
      const seen = await stopped($, on, stop, recommend(action))
      expect(notice(seen)).toContain(LINE(action))
      // The stop itself adds no prompt: the round ceiling's one is the fix asked for after round 1, and the budget stop has none.
      expect(seen.submitted).toHaveLength(stop === ROUNDS ? 1 : 0)
      for (const prompt of [...seen.submitted, ...seen.contexts.map(String)]) expect(prompt).not.toMatch(/raise|defer|recommends/i)
      // Nothing is raised or deferred by the mod itself either.
      expect(seen.ticketCalls.filter(c => ['raise_review_budget', 'defer_findings', 'continue_reviews'].includes(c.tool))).toEqual([])
    })
  }
}

test('reviewing again after the stop drops the recommendation from the pane', async ($, on) => {
  await stopped($, on, BUDGET, recommend('raise'))
  const pane = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  expect((await pane.find({ key: 'steward' }))?.text).toContain(LINE('raise'))
  await pane.press({ key: 'review-again' })
  await pane.unmount()
  const after = await section($)
  expect(after).toContain('fixing')
  expect(after).not.toContain('recommends')
})
