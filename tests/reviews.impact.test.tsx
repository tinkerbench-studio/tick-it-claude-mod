import { expect, test } from 'claude-code/testing'

import { earlierBlockers, openRounds, openVerdictLines, parseFinding, readImpact, readVerdicts, withTickit } from '../hooks/reviews'
import { RUN, SKILLS, engine, finishTurn, start } from './helpers'

const review = async ($: Parameters<typeof start>[0], on: Parameters<typeof engine>[0], first: string) => {
  const seen = engine(on, { lines: 10 }, true, SKILLS)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', first))
  await $.turn.complete(finishTurn('agent-2', 'VERDICT: clean', 'claude-sonnet-5-5'))
  return seen
}
const sentRun = (seen: Awaited<ReturnType<typeof review>>, agentId: string) => seen.recorded.flatMap(c => c.args.runs).find(r => r.agentId === agentId) as { findings?: Record<string, unknown>[]; verdicts?: Record<string, unknown>[] }

test('a BLOCKING line ending [low impact] is sent to record_runs with impact low and the marker left out', async ($, on) => {
  const seen = await review($, on, 'BLOCKING: api/a.ts:4 the name misleads [low impact]\nVERDICT: changes')
  expect(sentRun(seen, 'agent-1').findings).toEqual([{ severity: 'blocking', file: 'api/a.ts', line: 4, text: 'the name misleads', impact: 'low' }])
  // Nor does the fix round's line carry it.
  expect(seen.submitted.at(-1)).toContain('[principal] BLOCKING: api/a.ts:4 the name misleads')
  expect(seen.submitted.at(-1)).not.toContain('[low impact]')
})

test('a BLOCKING line with no marker is sent to record_runs with no impact', async ($, on) => {
  const seen = await review($, on, 'BLOCKING: api/a.ts:4 the name misleads\nVERDICT: changes')
  expect(sentRun(seen, 'agent-1').findings).toEqual([{ severity: 'blocking', file: 'api/a.ts', line: 4, text: 'the name misleads' }])
  expect(sentRun(seen, 'agent-1').findings?.[0]).not.toHaveProperty('impact')
})

for (const [name, tail, impact] of [
  ['ending [low impact]', ' [low impact]', 'low'],
  ['ending [impacting]', ' [impacting]', 'impacting'],
  ['with no marker', '', undefined],
] as const) {
  test(`a FINDING line ${name} sends ${impact ?? 'no'} impact on its verdict in record_runs, and the marker is left out`, async ($, on) => {
    const seen = await review($, on, 'BLOCKING: api/a.ts:4 no test for expiry\nVERDICT: changes')
    await $.turn.complete(finishTurn(undefined, 'Tried a fix.'))
    seen.submitted.length = 0
    await $.turn.complete(finishTurn('agent-3', `FINDING: 1 open still missing${tail}\nVERDICT: changes`))
    await $.turn.complete(finishTurn('agent-4', 'VERDICT: clean', 'claude-sonnet-5-5'))
    const verdict = sentRun(seen, 'agent-3').verdicts?.[0]
    expect(verdict).toMatchObject({ verdict: 'open', reason: 'still missing' })
    expect(verdict?.impact).toBe(impact)
    if (impact === undefined) expect(verdict).not.toHaveProperty('impact')
    // The still-open line carried into the next fix round.
    expect(seen.submitted[0]).toContain('[principal] BLOCKING: api/a.ts no test for expiry (still open: still missing)')
    expect(seen.submitted[0]).not.toMatch(/\[(low impact|impacting)\]/)
  })
}

test('the marker is read through bold, code and a full stop, is kept off an OPTIONAL finding, and leaves a bare verdict its word as reason', () => {
  expect(parseFinding('BLOCKING: the name misleads **[Low impact]**.')).toEqual({ severity: 'blocking', text: 'the name misleads', impact: 'low' })
  expect(parseFinding('BLOCKING: a.ts:1 see `x` `[low impact]`')).toEqual({ severity: 'blocking', file: 'a.ts', line: 1, text: 'see `x`', impact: 'low' })
  expect(parseFinding('BLOCKING: the name misleads [low impact].**')).toEqual({ severity: 'blocking', text: 'the name misleads', impact: 'low' })
  expect(readVerdicts('FINDING: 1 open still [impacting].**', [{ text: 'Bug' }])).toEqual([{ text: 'Bug', verdict: 'open', reason: 'still', impact: 'impacting' }])
  expect(parseFinding('OPTIONAL: rename it [low impact]')).toEqual({ severity: 'optional', text: 'rename it' })
  expect(parseFinding('BLOCKING: the [low impact] marker is not read')).toEqual({ severity: 'blocking', text: 'the [low impact] marker is not read' })
  const verdicts = readVerdicts('FINDING: 1 open [impacting]', [{ text: 'Bug' }])
  expect(verdicts).toEqual([{ text: 'Bug', verdict: 'open', reason: 'open', impact: 'impacting' }])
  expect(openVerdictLines(verdicts)).toEqual(['BLOCKING: Bug (still open: open)'])
})

test('a long run of spaces in a line does not stall the reading of its marker', () => {
  // A bracket at each end: the one pattern this replaced took seconds on it, past the test's time limit.
  const long = `[impacting]${' '.repeat(200_000)}]`
  expect(readImpact(long)).toEqual({ text: long })
  expect(readImpact(`${long} [low impact]`)).toEqual({ text: long, impact: 'low' })
})

const run = (round: number, extra: Record<string, unknown>) => ({ agentId: `a${round}`, ticket: 'TCK-1', epic: 'E', round, skill: 'principal', model: 'm', startedAt: round, status: 'done', ...extra }) as never

test('a finding marked in one round and unmarked in another counts as one for fix rounds', () => {
  for (const texts of [['Bug [low impact]', 'Bug', 'Bug [impacting]'], ['Bug', 'Bug [low impact]', 'Bug']]) {
    const counted = openRounds(
      texts.map((text, i) => run(i + 1, { items: [{ severity: 'blocking', file: 'a.ts', text, ...(i === 0 ? {} : { open: true }) }] })),
      'TCK-1',
      3,
    )
    expect([...counted.values()]).toEqual([{ skill: 'principal', file: 'a.ts', text: 'Bug', rounds: 3 }])
  }
})

test('a blocker held with a marker by an older run is carried without it, and is one with its unmarked form', () => {
  const runs = [run(1, { items: [{ severity: 'blocking', text: 'Bug [low impact]' }] }), run(2, { items: [], verdicts: [{ text: 'Bug', verdict: 'open', reason: 'still' }] })]
  expect(earlierBlockers(runs, 'TCK-1', 'principal', 3)).toEqual([{ text: 'Bug' }])
  expect(withTickit(earlierBlockers(runs, 'TCK-1', 'principal', 3), [{ id: 'f1', text: 'Bug' }])).toEqual([{ id: 'f1', text: 'Bug' }])
})

test('a blocker Tick-it holds with a marker is given to the reviewer, recorded and carried into the fix round without it', async ($, on) => {
  const held = { id: 'f1', skill: 'principal', file: 'api/a.ts', line: 4, text: 'no test for expiry [low impact]', required: true, fixed: false }
  const seen = engine(on, { lines: 10 }, true, SKILLS, { timeline: [], findings: [held] })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  expect(seen.spawned[0]?.prompt).toContain('1. api/a.ts:4 no test for expiry')
  expect(seen.spawned[0]?.prompt).not.toContain('[low impact]')
  await $.turn.complete(finishTurn('agent-1', 'FINDING: 1 open still missing\nVERDICT: changes'))
  await $.turn.complete(finishTurn('agent-2', 'VERDICT: clean', 'claude-sonnet-5-5'))
  expect(sentRun(seen, 'agent-1').verdicts).toMatchObject([{ finding: 'f1', text: 'no test for expiry' }])
  expect(seen.submitted.at(-1)).toContain('[principal] BLOCKING: api/a.ts no test for expiry (still open: still missing)')
  expect(seen.submitted.at(-1)).not.toContain('[low impact]')
})
