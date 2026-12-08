import { expect, test } from 'claude-code/testing'

import { findingLine, findingRows, parseFinding, readFindings, readVerdicts, roundFindings, count } from '../hooks/register'
import { readVerdict } from '../hooks/reviews'
import { PANE, RUN, engine, finishTurn, start, PRINCIPAL, STARTED, typed } from './helpers'

test('parseFinding takes a file and line from a finding when it starts with one', () => {
  expect(parseFinding('BLOCKING: src/a.ts:12 Off by one')).toEqual({ severity: 'blocking', file: 'src/a.ts', line: 12, text: 'Off by one' })
  expect(parseFinding('BLOCKING: Node.js crashes on start')).toEqual({ severity: 'blocking', text: 'Node.js crashes on start' })
  expect(parseFinding('BLOCKING: `api/a.ts` - no test')).toEqual({ severity: 'blocking', file: 'api/a.ts', text: 'no test' })
  expect(parseFinding('BLOCKING: a.ts:12-30 loop')).toEqual({ severity: 'blocking', file: 'a.ts', line: 12, text: 'loop' })
  expect(parseFinding(`BLOCKING: ${'x'.repeat(3000)}`).text).toHaveLength(2000)
  expect(parseFinding('OPTIONAL: Rename x to count')).toEqual({ severity: 'optional', text: 'Rename x to count' })
})

test('roundFindings lists one round by severity with file and line, and matches the run counts', () => {
  const run = (round: number, skill: string, items: { severity: 'blocking' | 'optional'; file?: string; line?: number; text: string }[]) => ({ agentId: `${skill}-${round}`, ticket: 'TCK-1', epic: 'E', round, skill, model: 'm', startedAt: 0, status: 'done', blocking: items.filter(i => i.severity === 'blocking').length, optional: items.filter(i => i.severity === 'optional').length, items }) as const
  const runs = [
    run(1, 'tests', [{ severity: 'blocking', file: 'a.ts', line: 1, text: 'old' }]),
    run(2, 'tests', [
      { severity: 'blocking', file: 'src/a.ts', line: 12, text: 'Off by one' },
      { severity: 'optional', text: 'Rename it' },
    ]),
    run(2, 'security', [{ severity: 'blocking', text: 'No check' }]),
  ]
  const blocking = roundFindings([...runs], 2, 'blocking')
  expect(blocking).toEqual([
    { skill: 'tests', text: 'src/a.ts:12 Off by one' },
    { skill: 'security', text: 'No check' },
  ])
  expect(blocking.length).toBe(runs.filter(r => r.round === 2).reduce((n, r) => n + r.blocking, 0))
  expect(roundFindings([...runs], 2, 'optional')).toEqual([{ skill: 'tests', text: 'Rename it' }])
  expect(findingLine({ file: 'a.ts', text: 'x' })).toBe('a.ts x')
})

test('findingRows hides optional findings until shown and says how many are not listed', () => {
  const run = (round: number, over: object) => ({ agentId: `a-${round}`, ticket: 'TCK-1', epic: 'E', round, skill: 'tests', model: 'm', startedAt: 0, status: 'done', ...over }) as never
  // Counts as record_runs carries them: 3 blocking and 2 optional, but only 2 and 1 of them are listed (as when a line has no text or the cap is reached).
  const runs = [
    run(2, {
      blocking: 3,
      optional: 2,
      items: [
        { severity: 'blocking', file: 'a.ts', line: 4, text: 'Bug' },
        { severity: 'blocking', text: 'Other' },
        { severity: 'optional', text: 'Nit' },
      ],
    }),
  ]
  expect(findingRows(runs, 2, false).map(r => r.text)).toEqual(['▲ [tests] a.ts:4 Bug', '▲ [tests] Other', '  1 blocking not listed'])
  expect(findingRows(runs, 2, true).map(r => r.text)).toEqual(['▲ [tests] a.ts:4 Bug', '▲ [tests] Other', '  1 blocking not listed', '· [tests] Nit', '  1 optional not listed'])
  // A run kept from before items were stored lists its BLOCKING lines, with the prefix removed.
  expect(findingRows([run(1, { blocking: 1, optional: 0, findings: ['BLOCKING: b.ts:2 Old'] })], 1, false).map(r => r.text)).toEqual(['▲ [tests] b.ts:2 Old'])
  expect(findingRows(runs, 3, true)).toEqual([])
})

test("the stewarding pane lists the round's blocking findings by file and line, and optional ones only after o", async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL)
  await start($)
  await $.prompt.submit(typed(STARTED.replace('TCK-151', 'TCK-143')))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: src/a.ts:3 Off by one\nOPTIONAL: Rename it'))

  const calls = seen.ticketCalls.length
  const recorded = seen.recorded.length
  const ui = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  expect(await ui.find({ type: 'Text', text: /▲ \[.*\] src\/a\.ts:3 Off by one/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Rename it/ })).toBeUndefined()
  expect((await ui.find({ key: 'optional-findings' }))?.text).toContain('show optional (1)')
  await ui.press({ key: 'optional-findings' })
  expect(await ui.find({ type: 'Text', text: /Rename it/ })).toBeDefined()
  expect((await ui.find({ key: 'optional-findings' }))?.text).toContain('hide optional (1)')
  // The pane only reads what the session holds: opening it and pressing o call nothing in Tick-it.
  expect(seen.ticketCalls).toHaveLength(calls)
  expect(seen.recorded).toHaveLength(recorded)
  // The button's count is the one record_runs carried for the round's run.
  expect(seen.recorded.flatMap(r => r.args.runs).find(r => r.agentId === 'agent-1')).toMatchObject({ blocking: 1, optional: 1 })
  await ui.unmount()
})

test('readFindings reads a BLOCKING or OPTIONAL line in each markdown shape a model uses', () => {
  const shapes: Record<string, string> = {
    'bold word and colon': '**BLOCKING:** src/a.ts:3 x',
    'bold word, colon outside': '**BLOCKING**: src/a.ts:3 x',
    'numbered with a dot': '1. BLOCKING: src/a.ts:3 x',
    'numbered with a bracket': '1) BLOCKING: src/a.ts:3 x',
    heading: '### BLOCKING: src/a.ts:3 x',
    'block quote': '> BLOCKING: src/a.ts:3 x',
    'plus bullet': '+ BLOCKING: src/a.ts:3 x',
    'code marks': '`BLOCKING:` src/a.ts:3 x',
    'italic marks': '_BLOCKING:_ src/a.ts:3 x',
  }
  for (const [name, line] of Object.entries(shapes)) {
    expect(readFindings(line).blocking.length, `blocking: ${name}`).toBe(1)
    expect(readFindings(line.replace('BLOCKING', 'OPTIONAL')).optional.length, `optional: ${name}`).toBe(1)
  }
})

test('parseFinding still gives the file and line of a finding whose marker was bold', () => {
  const [line] = readFindings('**BLOCKING:** src/a.ts:3 what is wrong').blocking
  expect(parseFinding(line!)).toEqual({ severity: 'blocking', file: 'src/a.ts', line: 3, text: 'what is wrong' })
})

test('a line that mentions BLOCKING: after other words is not a finding', () => {
  expect(readFindings('nothing BLOCKING: all good\n- see **BLOCKING:** above')).toEqual({ blocking: [], optional: [] })
})

test('readVerdicts reads FINDING lines in bold or as a numbered list item', () => {
  const earlier = [{ text: 'a' }, { text: 'b' }, { text: 'c' }]
  const got = readVerdicts('**FINDING:** 1 fixed done\n2. FINDING: 2 open still\n**FINDING: 3 gone** moved', earlier)
  expect(got.map(v => v.verdict)).toEqual(['fixed', 'open', 'gone'])
})

test('readVerdict reads the VERDICT line in the same markdown shapes as the BLOCKING lines', () => {
  for (const line of ['VERDICT: clean', '**VERDICT: clean**', '**VERDICT:** clean', '## VERDICT: clean', '1. VERDICT: clean', '> VERDICT: clean', '`VERDICT: clean`', '- VERDICT: clean']) expect(readVerdict(`Looks fine.\n${line}`)).toBe('clean')
  expect(readVerdict('## VERDICT: changes')).toBe('changes')
  expect(readVerdict('I could not read the diff.')).toBeUndefined()
})

test('a BLOCKING or OPTIONAL line that only says nothing is wrong is no finding', () => {
  for (const body of ['none.', '**None**', 'N/A', 'Nothing', 'no issues.', 'No blocking findings', '_Not applicable_']) {
    const found = readFindings(`BLOCKING: ${body}\nOPTIONAL: ${body}\n- **BLOCKING:** ${body}`)
    expect(found, body).toEqual({ blocking: [], optional: [] })
  }
  expect(readFindings('BLOCKING: none of the tests cover the refusal path or its reason').blocking).toEqual(['BLOCKING: none of the tests cover the refusal path or its reason'])
  expect(readFindings('BLOCKING: none.\nBLOCKING: src/a.ts:3 bug\nOPTIONAL: none').blocking).toEqual(['BLOCKING: src/a.ts:3 bug'])
})

const NOTHING = [
  'BLOCKING: none', 'BLOCKING: None.', 'BLOCKING: **N/A**', 'BLOCKING: none found.', 'BLOCKING: none new.',
  'BLOCKING: none from acceptance', 'BLOCKING: none from the UX review.', '- BLOCKING: Nothing blocking.', 'BLOCKING: No issues found.',
]
const REAL = [
  'BLOCKING: None of the refusal tests assert the reason (tests/x.test.ts:12)',
  'BLOCKING: None of the refusal tests assert the reason the refusal gives',
  'BLOCKING: No test covers hooks/reviews.ts:186',
]

test('a BLOCKING line that only says nothing was found is no finding, and a real finding that starts with a nil word is kept', () => {
  for (const line of NOTHING) expect(readFindings(line).blocking, line).toEqual([])
  for (const line of REAL) expect(readFindings(line).blocking, line).toHaveLength(1)
})
