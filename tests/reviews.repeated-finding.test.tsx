import { expect, test } from 'claude-code/testing'

import { RECHECK_LINES, brief } from '../hooks/board'
import { openRounds, repeatedLines } from '../hooks/reviews'
import { RUN, SKILLS, engine, finishTurn, start } from './helpers'
import type { Net } from './helpers'

const GAP = { id: 'f-7', skill: 'principal', file: 'api/a.ts', text: 'no test for expiry', required: true, fixed: false, decision: null }
const run = (round: number, items: Record<string, unknown>[], extra: Record<string, unknown> = {}) => ({ agentId: `a${round}`, ticket: 'TCK-1', epic: 'E', round, skill: 'principal', model: 'm', startedAt: round, status: 'done', items, ...extra }) as never
const gap = { severity: 'blocking', file: 'api/a.ts', text: 'no test for expiry' }
const still = { ...gap, open: true }

// Rounds 1 and 2 leave the finding open and the session fixes it each time; round 3 finds it open again.
const rounds = async ($: Parameters<typeof start>[0], on: Parameters<typeof engine>[0], net: Net) => {
  const seen = engine(on, { lines: 10 }, true, SKILLS, net)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: api/a.ts:4 no test for expiry\nVERDICT: changes'))
  await $.turn.complete(finishTurn('agent-2', 'VERDICT: clean', 'claude-sonnet-5-5'))
  await $.turn.complete(finishTurn(undefined, 'Tried a fix.'))
  await $.turn.complete(finishTurn('agent-3', 'FINDING: 1 open still missing\nVERDICT: changes'))
  await $.turn.complete(finishTurn('agent-4', 'VERDICT: clean', 'claude-sonnet-5-5'))
  await $.turn.complete(finishTurn(undefined, 'Tried a second fix.'))
  seen.submitted.length = 0
  await $.turn.complete(finishTurn('agent-5', 'FINDING: 1 open still missing\nVERDICT: changes'))
  await $.turn.complete(finishTurn('agent-6', 'VERDICT: clean', 'claude-sonnet-5-5'))
  return seen
}

type Entry = { seq: number; event: string; why: Record<string, unknown> }
const home = (on: Parameters<typeof engine>[0]) => on('env.get', (_$, e) => ({ value: e.name === 'HOME' ? '/home/me' : undefined }))
const entries = (seen: ReturnType<typeof engine>, event: string): Entry[] => seen.audit.paths().flatMap(p => seen.audit.entries(p) as unknown as Entry[]).filter(e => e.event === event)
const REASON = 'still missing'

test('a finding still open after two fix rounds is fixed again by default: no stop, no need, a fix round naming it with its reason and the two courses', async ($, on) => {
  const seen = await rounds($, on, { findings: [GAP], reviewRounds: { XS: 4, S: 4, M: 4, L: 4 } })
  expect(seen.ticketCalls.filter(c => c.tool === 'set_needs_human')).toEqual([])
  expect(seen.ticketCalls.filter(c => c.tool === 'report_session' && c.args.status === 'stopped')).toEqual([])
  expect(seen.submitted).toHaveLength(1)
  const prompt = seen.submitted[0] ?? ''
  expect(prompt).toContain('This finding is still open after 2 fix rounds:')
  expect(prompt).toContain(`- f-7 [principal] api/a.ts no test for expiry (the reviewer's last reason: ${REASON})`)
  expect(prompt).toContain('fix it again')
  expect(prompt).toContain('set_needs_human with kind decide-finding and a note beginning "Recommend accepted:"')
  // The session goes on to the fix round and then to round 4.
  await $.turn.complete(finishTurn(undefined, 'Fixed a third time.'))
  expect(seen.spawned).toHaveLength(8)
})

test('the audit log records the round as fix-by-default with the finding count', async ($, on) => {
  home(on)
  const seen = await rounds($, on, { findings: [GAP], reviewRounds: { XS: 4, S: 4, M: 4, L: 4 } })
  const settled = entries(seen, 'round-settled')
  expect(settled.filter(e => e.why.round === 3)).toMatchObject([{ why: { outcome: 'fix-by-default', findings: 1 } }])
  expect(settled.some(e => e.why.outcome === 'stopped-finding-repeated')).toBe(false)
})

test('the fix prompt names each of two findings', () => {
  const lines = repeatedLines([
    { id: 'f-7', skill: 'principal', file: 'api/a.ts', text: 'no test for expiry', reason: REASON },
    { skill: 'tests', text: 'no refusal test' },
  ])
  const text = lines.join('\n')
  expect(text).toContain('These 2 findings are still open after 2 fix rounds:')
  expect(text).toContain(`- f-7 [principal] api/a.ts no test for expiry (the reviewer's last reason: ${REASON})`)
  expect(text).toContain('- [tests] no refusal test')
  expect(text).toContain('fix each again')
  expect(text).toContain('"Recommend accepted:"')
  expect(repeatedLines([])).toEqual([])
})

test('Claude calling set_needs_human decide-finding in that fix round stops the steward and no review round starts', async ($, on) => {
  home(on)
  const seen = await rounds($, on, { findings: [GAP], reviewRounds: { XS: 4, S: 4, M: 4, L: 4 } })
  await $.tool.call({ tool: 'mcp__Tick-It__set_needs_human', tool_use_id: 'tu-n', repository: 'acme/web-app', key: 'TCK-143', kind: 'decide-finding', note: 'Recommend accepted: the expiry is covered elsewhere.' } as never)
  await $.turn.complete(finishTurn(undefined, 'Asked for a decision.'))
  expect(entries(seen, 'steward-changed').at(-1)).toMatchObject({ why: { from: 'fixing', to: 'stopped', fromRound: 3, toRound: 3 } })
  expect(seen.spawned).toHaveLength(6)
  // One typed stop carries Claude's own note as the need, so Tick-it's decide-finding need is kept as asked.
  const stops = seen.ticketCalls.filter(c => c.tool === 'report_session' && c.args.status === 'stopped' && c.args.stop !== undefined)
  expect(stops).toHaveLength(1)
  expect(stops[0]?.args).toMatchObject({ stop: { code: 'decide-finding', round: 3, head: 'ab12'.repeat(10) }, needsHuman: { kind: 'decide-finding', note: 'Recommend accepted: the expiry is covered elsewhere.' } })
})

test('a finding a person decided is counted again from the next round: no stop at the third appearance', async ($, on) => {
  const seen = await rounds($, on, { findings: [{ ...GAP, decision: 'fix' }], reviewRounds: { XS: 4, S: 4, M: 4, L: 4 } })
  expect(seen.ticketCalls.filter(c => c.tool === 'set_needs_human')).toEqual([])
  // The fix is asked for and round 4 goes on.
  expect(seen.submitted).toHaveLength(1)
  await $.turn.complete(finishTurn(undefined, 'Fixed after the decision.'))
  expect(seen.spawned).toHaveLength(8)
})

test('openRounds counts the rounds a finding stayed blocking, and starts again after a fixed round or a decision', () => {
  const three = [run(1, [gap]), run(2, [still]), run(3, [still])]
  expect([...openRounds(three, 'TCK-1', 3).values()].map(v => v.rounds)).toEqual([3])
  expect([...openRounds(three, 'TCK-1', 2).values()].map(v => v.rounds)).toEqual([2])
  // A round of the skill that lists no such finding starts the count again.
  expect([...openRounds([...three.slice(0, 2), run(3, []), run(4, [still])], 'TCK-1', 4).values()].map(v => v.rounds)).toEqual([1])
  // A decision first seen in round 3 counts only the rounds after round 2.
  expect([...openRounds([...three, run(4, [still])], 'TCK-1', 4, { 'principal\0api/a.ts\0no test for expiry': 2 }).values()].map(v => v.rounds)).toEqual([2])
  // Another ticket's or another skill's rounds are not this one's.
  expect(openRounds(three, 'TCK-2', 3).size).toBe(0)
})

test('the brief tells the session to re-check each fix, and the merged base', () => {
  const text = brief({ id: 'TCK-1', title: 'T', epic: 'E', size: 'S', acceptance: [] } as never)
  for (const line of RECHECK_LINES) expect(text).toContain(line)
  expect(RECHECK_LINES[0]).toContain("confirm against the finding's text and the current diff that it is fixed")
  expect(RECHECK_LINES[1]).toContain('merge the base branch')
})
