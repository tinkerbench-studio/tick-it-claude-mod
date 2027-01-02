import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { PANE, PRINCIPAL, RUN, SKILLS, engine, finishTurn, start, typed } from './helpers'
import type { Net } from './helpers'

// TCM-241: a reviewer reports through the report_review tool, and one that does not is read from its answer.
type Ctx = Parameters<Parameters<typeof test>[1]>[0]

const TOOL = 'mcp__tick-it__report_review'
const TWO = { ...PRINCIPAL, '.tick-it/skills/security/SKILL.md': SKILLS['.tick-it/skills/security/SKILL.md'] ?? '' }

/** /tick-it done on TCK-143, round 1's reviewers running: agent-1 is principal, agent-2 security. */
const done = async ($: Ctx, on: On, skills: Record<string, string> = PRINCIPAL, net: Net = {}) => {
  on('env.get', (_$, e) => ({ value: e.name === 'HOME' ? '/home/me' : undefined }))
  const seen = engine(on, { lines: 10 }, true, skills, net)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  return seen
}
type Seen = ReturnType<typeof engine>
/** A refusal comes back as an error whose text is the reason. */
type Answer = { isError?: boolean; text?: string; result?: unknown }

const call = ($: Ctx, agentId: string | undefined, input: Record<string, unknown>) =>
  $.tool.call({ tool: TOOL, tool_use_id: 'tu-report', ...(agentId === undefined ? {} : { agentId }), ...input } as never) as Promise<Answer>
const runs = (seen: Seen) => seen.recorded.flatMap(r => r.args.runs) as Record<string, unknown>[]
const runOf = (seen: Seen, agentId: string) => runs(seen).find(r => r.agentId === agentId)
const status = (seen: Seen) => seen.server.find(t => t.key === 'TCK-143')?.status

const BUG = { severity: 'blocking', file: 'src/a.ts', line: 12, text: 'Off by one' }
const NIT = { severity: 'optional', file: 'src/b.ts', text: 'Rename it' }

test('report_review is registered, not deferred, takes findings, earlier verdicts, question and impact, and the review prompt names it', async ($, on) => {
  const seen = await done($, on)
  const tool = seen.tools.find(t => t.name === 'report_review')
  const schema = tool?.inputSchema as { required: string[]; properties: { findings: { items: { properties: Record<string, unknown> } }; earlier: unknown } }
  expect(tool?.isDeferred).toBe(false)
  expect(schema.required).toEqual(['findings', 'earlier'])
  expect(Object.keys(schema.properties.findings.items.properties)).toEqual(['severity', 'file', 'line', 'text', 'impact', 'question'])
  expect(seen.spawned[0]?.prompt).toContain(`You have the tool ${TOOL}`)
})

test('the review prompt does not name the tool when it could not be registered', async ($, on) => {
  const seen = await done($, on, PRINCIPAL, { refuseTool: 'report_review' })
  expect(seen.spawned[0]?.prompt).toContain('VERDICT: clean')
  expect(seen.spawned[0]?.prompt).not.toContain(TOOL)
})

test('a call with a blocking finding makes the round ask for a fix, with its question and impact', async ($, on) => {
  const seen = await done($, on)
  const question = { headline: 'Keep the limit?', reason: 'It is low', options: [{ label: 'Raise', effect: 'more room', action: 'fix' }, { label: 'Keep', effect: 'no change', action: 'accept' }], recommended: 'Raise' }
  expect((await call($, 'agent-1', { findings: [{ ...BUG, impact: 'low', question }, NIT], earlier: [] })).result).toContain('Kept')
  await $.turn.complete(finishTurn('agent-1', 'Checked the diff.'))
  expect(runOf(seen, 'agent-1')).toMatchObject({ status: 'done', blocking: 1, optional: 1, findings: [{ ...BUG, impact: 'low', question }, NIT] })
  expect(seen.submitted.join('\n')).toContain('[principal] BLOCKING: src/a.ts:12 Off by one')
  expect(seen.spawned).toHaveLength(1)
})

for (const [why, findings] of [
  ['no findings', []],
  ['optional findings only', [NIT]],
  ['a blocking finding that only says nothing is wrong', [{ severity: 'blocking', text: 'none' }]],
] as const) {
  test(`a call with ${why} derives a clean verdict, with no VERDICT line and no second reviewer`, async ($, on) => {
    const seen = await done($, on)
    await call($, 'agent-1', { findings, earlier: [] })
    await $.turn.complete(finishTurn('agent-1', ''))
    expect(runOf(seen, 'agent-1')).toMatchObject({ status: 'done', blocking: 0 })
    expect(seen.spawned).toHaveLength(1)
    expect(status(seen)).toBe('Done')
  })
}

for (const [verdict, blocks] of [['open', true], ['fixed', false], ['gone', false]] as const) {
  test(`a later round's call that marks the earlier finding ${verdict} derives ${blocks ? 'changes' : 'clean'}`, async ($, on) => {
    const seen = await done($, on)
    await call($, 'agent-1', { findings: [BUG], earlier: [] })
    await $.turn.complete(finishTurn('agent-1', 'Checked.'))
    await $.turn.complete(finishTurn(undefined, 'Fixed it.'))
    expect(seen.spawned[1]?.prompt).toContain('1. src/a.ts:12 Off by one')
    await call($, 'agent-2', { findings: [], earlier: [{ number: 1, verdict, reason: 'looked again', impact: 'impacting' }] })
    await $.turn.complete(finishTurn('agent-2', 'Checked.'))
    expect(runOf(seen, 'agent-2')).toMatchObject({ status: 'done', verdicts: [{ file: 'src/a.ts', text: 'Off by one', verdict, reason: 'looked again', impact: 'impacting' }] })
    expect(status(seen)).toBe(blocks ? 'In review' : 'Done')
    const file = seen.audit.paths().find(f => f.endsWith('TCK-143-r2-principal.md')) ?? ''
    expect(seen.audit.files.get(file)?.text).toContain(`VERDICT: ${blocks ? 'changes' : 'clean'}`)
  })
}

test('optional findings of a call are dropped from round 2', async ($, on) => {
  const seen = await done($, on)
  await call($, 'agent-1', { findings: [BUG], earlier: [] })
  await $.turn.complete(finishTurn('agent-1', 'Checked.'))
  await $.turn.complete(finishTurn(undefined, 'Fixed it.'))
  await call($, 'agent-2', { findings: [NIT], earlier: [{ number: 1, verdict: 'fixed' }] })
  await $.turn.complete(finishTurn('agent-2', 'Checked.'))
  expect(runOf(seen, 'agent-2')).toMatchObject({ optional: 0, findings: [] })
})

// Its answer holds no VERDICT or finding line, which alone would read as a turn that only waits.
test("a call counts when the reviewer's turn ends while its agent still waits on a background command", async ($, on) => {
  const seen = await done($, on)
  seen.waiting = ['agent-1']
  await call($, 'agent-1', { findings: [BUG], earlier: [] })
  await $.turn.complete(finishTurn('agent-1', 'Checked.'))
  expect(runOf(seen, 'agent-1')).toMatchObject({ status: 'done', blocking: 1, findings: [BUG] })
})

test('a second call of a run replaces the first', async ($, on) => {
  const seen = await done($, on)
  await call($, 'agent-1', { findings: [BUG], earlier: [] })
  await call($, 'agent-1', { findings: [NIT], earlier: [] })
  await $.turn.complete(finishTurn('agent-1', 'Checked.'))
  expect(runOf(seen, 'agent-1')).toMatchObject({ blocking: 0, findings: [NIT] })
})

test('a reviewer that does not call the tool is read by the text parser', async ($, on) => {
  const seen = await done($, on)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: src/a.ts:12 Off by one\nOPTIONAL: src/b.ts Rename it\nVERDICT: changes'))
  expect(runOf(seen, 'agent-1')).toMatchObject({ status: 'done', blocking: 1, optional: 1, findings: [BUG, NIT] })
  expect(status(seen)).toBe('In review')
})

test('a call that reads clean over a blocker written in the answer gives way to the text', async ($, on) => {
  const seen = await done($, on)
  await call($, 'agent-1', { findings: [], earlier: [] })
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: src/a.ts:12 Off by one\nVERDICT: changes'))
  expect(runOf(seen, 'agent-1')).toMatchObject({ blocking: 1, findings: [BUG] })
  expect(status(seen)).toBe('In review')
})

test("the saved report file holds the call's findings after the answer", async ($, on) => {
  const seen = await done($, on)
  await call($, 'agent-1', { findings: [BUG], earlier: [] })
  await $.turn.complete(finishTurn('agent-1', 'Checked the diff.'))
  const path = seen.audit.paths().find(p => p.endsWith('TCK-143-r1-principal.md')) ?? ''
  expect(seen.audit.files.get(path)?.text).toBe('Checked the diff.\n\nReported with report_review:\nBLOCKING: src/a.ts:12 Off by one\nVERDICT: changes')
})

// A refused call records nothing: nothing is sent, and the run is then read from its answer as if there had been no call.
const recordsNothing = async ($: Ctx, seen: Seen) => {
  expect(seen.recorded).toEqual([])
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(runOf(seen, 'agent-1')).toMatchObject({ status: 'done', blocking: 0, optional: 0, findings: [] })
}

test('a malformed call is refused with the reason and records nothing', async ($, on) => {
  const seen = await done($, on)
  const out = await call($, 'agent-1', { findings: 'not a list', earlier: [] })
  expect(out.text).toBe('tick-it recorded nothing: findings must be a list. Correct it and call report_review again.')
  await recordsNothing($, seen)
})

for (const [why, input, reason] of [
  ['a missing earlier list', { findings: [BUG] }, 'earlier must be a list'],
  ['a finding with another field', { findings: [{ ...BUG, note: 'x' }], earlier: [] }, 'findings[0] takes only'],
  ['a severity of another word', { findings: [{ ...BUG, severity: 'major' }], earlier: [] }, 'findings[0].severity must be one of blocking, optional'],
  ['an empty text', { findings: [{ ...BUG, text: ' ' }], earlier: [] }, 'findings[0].text is empty'],
  ['a text that is only an impact marker', { findings: [{ ...BUG, text: '[low impact]' }], earlier: [] }, 'findings[0].text is empty'],
  ['a text over the limit', { findings: [{ ...BUG, text: 'x'.repeat(2001) }], earlier: [] }, 'findings[0].text is over 2000 characters'],
  ['a line of 0', { findings: [{ ...BUG, line: 0 }], earlier: [] }, 'findings[0].line must be a whole number from 1'],
  ['a line with no file', { findings: [{ severity: 'blocking', line: 3, text: 'x' }], earlier: [] }, 'findings[0].line needs findings[0].file'],
  ['a verdict on a finding not given', { findings: [], earlier: [{ number: 1, verdict: 'fixed' }] }, 'earlier[0].number is no earlier finding the prompt gave (it gave 0)'],
  ['a question with one option', { findings: [{ ...BUG, question: { headline: 'h', reason: 'r', options: [{ label: 'a', effect: 'e', action: 'fix' }] } }], earlier: [] }, 'findings[0].question.options must be 2 or 3 options'],
  ['a recommendation that is no option', { findings: [{ ...BUG, question: { headline: 'h', reason: 'r', options: [{ label: 'a', effect: 'e', action: 'fix' }, { label: 'b', effect: 'e', action: 'accept' }], recommended: 'c' } }], earlier: [] }, 'findings[0].question.recommended must be one option’s label'],
] as const) {
  test(`a call with ${why} is refused`, async ($, on) => {
    await done($, on)
    expect((await call($, 'agent-1', input)).text).toContain(reason)
  })
}

/** Round 1's finding raised and fixed: agent-2 is the round 2 reviewer, given it as an earlier finding. */
const secondRound = async ($: Ctx, seen: Seen) => {
  await call($, 'agent-1', { findings: [BUG], earlier: [] })
  await $.turn.complete(finishTurn('agent-1', 'Checked.'))
  await $.turn.complete(finishTurn(undefined, 'Fixed it.'))
  expect(seen.spawned).toHaveLength(2)
}

test('a call that gives a verdict on the same earlier finding twice is refused and records nothing', async ($, on) => {
  const seen = await done($, on)
  await secondRound($, seen)
  const sent = seen.recorded.length
  const out = await call($, 'agent-2', { findings: [], earlier: [{ number: 1, verdict: 'fixed' }, { number: 1, verdict: 'open' }] })
  expect(out.text).toContain('earlier[1].number is given twice')
  expect(seen.recorded).toHaveLength(sent)
  await $.turn.complete(finishTurn('agent-2', 'FINDING: 1 fixed\nVERDICT: clean'))
  expect(runOf(seen, 'agent-2')).toMatchObject({ blocking: 0, verdicts: [{ verdict: 'fixed' }] })
})

test('the prompt asks a call for blocking findings only from round 2', async ($, on) => {
  const seen = await done($, on)
  await secondRound($, seen)
  expect(seen.spawned[0]?.prompt).toContain('with "findings" (each blocking or optional)')
  expect(seen.spawned[1]?.prompt).toContain('with "findings" (blocking ones only)')
})

test("an optional finding's impact and question are not kept", async ($, on) => {
  const seen = await done($, on)
  await call($, 'agent-1', { findings: [{ ...NIT, text: 'Rename it [low impact]', impact: 'impacting', question: QUESTION }], earlier: [] })
  await $.turn.complete(finishTurn('agent-1', 'Checked.'))
  expect(runOf(seen, 'agent-1')?.findings).toEqual([NIT])
})

test("a call is taken once: a second answer of the same run is read from its text alone", async ($, on) => {
  const seen = await done($, on)
  await call($, 'agent-1', { findings: [BUG], earlier: [] })
  await $.turn.complete(finishTurn('agent-1', 'Checked.'))
  await $.turn.complete(finishTurn('agent-1', 'Nothing more.'))
  const path = seen.audit.paths().find(p => p.endsWith('TCK-143-r1-principal-2.md')) ?? ''
  expect(seen.audit.files.get(path)?.text).toBe('Nothing more.')
})

test("a call of a time-boxed run that is no longer recorded is saved to its report file, and Claude is told", async ($, on) => {
  const waits: (() => void)[] = []
  on('clock.every', () => new Promise<{ value: undefined }>(resolve => void waits.push(() => resolve({ value: undefined }))) as never)
  on('env.get', (_$, e) => ({ value: e.name === 'HOME' ? '/home/me' : undefined }))
  const diff = { lines: 10, dirty: false }
  const seen = engine(on, diff, true, PRINCIPAL)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await call($, 'agent-1', { findings: [BUG], earlier: [] })
  seen.advance(11 * 60_000)
  for (const one of waits.splice(0)) one()
  await new Promise(resolve => setTimeout(resolve, 30))
  // Uncommitted changes: the late report is no longer taken.
  diff.dirty = true
  await $.turn.complete(finishTurn('agent-1', 'Checked.'))
  await $.prompt.submit(typed('carry on'))
  expect(seen.contexts.join('\n')).toContain('had already ended')
  const path = seen.audit.paths().find(p => p.endsWith('TCK-143-r1-principal.md')) ?? ''
  expect(seen.audit.files.get(path)?.text).toBe('Checked.\n\nReported with report_review:\nBLOCKING: src/a.ts:12 Off by one\nVERDICT: changes')
})

test('a call from a run that has ended is refused with the reason and records nothing', async ($, on) => {
  const seen = await done($, on, TWO)
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  const sent = seen.recorded.length
  const out = await call($, 'agent-1', { findings: [BUG], earlier: [] })
  expect(out.text).toContain('its run has ended')
  expect(out.text).toContain('"VERDICT:" lines')
  expect(seen.recorded).toHaveLength(sent)
  await $.turn.complete(finishTurn('agent-2', 'VERDICT: clean'))
  expect(runs(seen).every(r => r.blocking === 0)).toBe(true)
  expect(status(seen)).toBe('Done')
})

test('a call from the main session is refused with the reason and records nothing', async ($, on) => {
  const seen = await done($, on)
  const out = await call($, undefined, { findings: [BUG], earlier: [] })
  expect(out.text).toContain('tick-it recorded nothing: report_review is for its review agents, not the main session.')
  await recordsNothing($, seen)
})

const check = ($: Ctx, agentId: string | undefined) => $.tool.check({ tool: TOOL, input: { findings: [], earlier: [] }, ...(agentId === undefined ? {} : { agentId }) } as never)

test("a running reviewer's call is allowed without asking, and the main session's and another agent's are denied", async ($, on) => {
  on('tool.check', () => ({ decision: 'ask' as const }))
  await done($, on)
  expect((await check($, 'agent-1')).decision).toBe('allow')
  expect(await check($, undefined)).toMatchObject({ decision: 'deny', reason: expect.stringContaining('not the main session') })
  expect(await check($, 'someone-else')).toMatchObject({ decision: 'deny', reason: expect.stringContaining('not one') })
})

test('a deny from elsewhere is not overridden', async ($, on) => {
  on('tool.check', () => ({ decision: 'deny' as const, reason: 'managed rule' }))
  await done($, on)
  expect(await check($, 'agent-1')).toMatchObject({ decision: 'deny', reason: 'managed rule' })
})

// The same findings, written as lines and passed to the tool, are the same run to record_runs: principal (agent-1) answers, security (agent-2) calls.
const QUESTION = { headline: 'Keep it?', reason: 'Both work', options: [{ label: 'Keep', effect: 'as now', action: 'accept' }, { label: 'Change', effect: 'one more pass', action: 'fix' }], recommended: 'Change' }
const QUESTION_LINES = 'Headline: Keep it?\nReason: Both work\nOption (accept): Keep — as now\nOption (fix): Change — one more pass\nRecommended: Change'

for (const [name, lines, findings] of [
  ['no finding', 'VERDICT: clean', []],
  ['a file and line', 'BLOCKING: src/a.ts:12 Off by one\nVERDICT: changes', [BUG]],
  ['a file with no line, and text with no file', 'BLOCKING: src/a.ts Off by one\nBLOCKING: The build fails\nVERDICT: changes', [{ severity: 'blocking', file: 'src/a.ts', text: 'Off by one' }, { severity: 'blocking', text: 'The build fails' }]],
  ['optional findings', 'OPTIONAL: src/b.ts Rename it\nVERDICT: clean', [NIT]],
  ['an impact on a blocking finding', 'BLOCKING: src/a.ts:12 Off by one [low impact]\nVERDICT: changes', [{ ...BUG, impact: 'low' }]],
  ['an impact marker in the text of a finding', 'BLOCKING: src/a.ts:12 Off by one [low impact]\nVERDICT: changes', [{ ...BUG, text: 'Off by one [low impact]' }]],
  ['a question', `BLOCKING: src/a.ts:12 Off by one\n${QUESTION_LINES}\nVERDICT: changes`, [{ ...BUG, question: QUESTION }]],
] as const) {
  test(`record_runs gets the same from a text report and a call: ${name}`, async ($, on) => {
    const seen = await done($, on, TWO)
    await call($, 'agent-2', { findings, earlier: [] })
    await $.turn.complete(finishTurn('agent-1', lines))
    await $.turn.complete(finishTurn('agent-2', 'Checked.'))
    const said = (id: string) => {
      const { status: state, blocking, optional, findings: sent, verdicts } = runOf(seen, id) ?? {}
      return { state, blocking, optional, sent, verdicts }
    }
    expect(said('agent-2')).toEqual(said('agent-1'))
    expect(said('agent-1').sent).toHaveLength(findings.length)
  })
}

for (const [name, line, said] of [
  ['an impact field', 'FINDING: 1 open still off [low impact]', { number: 1, verdict: 'open', reason: 'still off', impact: 'low' }],
  ['an impact marker in the reason', 'FINDING: 1 open still off [low impact]', { number: 1, verdict: 'open', reason: 'still off [low impact]' }],
  ['a reason that is only the marker', 'FINDING: 1 open [impacting]', { number: 1, verdict: 'open', reason: '[impacting]' }],
  ['no reason', 'FINDING: 1 open', { number: 1, verdict: 'open' }],
] as const) {
test(`record_runs gets the same verdicts on earlier findings from a text report and a call: ${name}`, async ($, on) => {
  const seen = await done($, on, TWO)
  await call($, 'agent-1', { findings: [BUG], earlier: [] })
  await call($, 'agent-2', { findings: [BUG], earlier: [] })
  await $.turn.complete(finishTurn('agent-1', 'Checked.'))
  await $.turn.complete(finishTurn('agent-2', 'Checked.'))
  await $.turn.complete(finishTurn(undefined, 'Tried.'))
  await call($, 'agent-4', { findings: [], earlier: [said] })
  await $.turn.complete(finishTurn('agent-3', line + '\nVERDICT: changes'))
  await $.turn.complete(finishTurn('agent-4', 'Checked.'))
  expect(runOf(seen, 'agent-4')?.verdicts).toEqual(runOf(seen, 'agent-3')?.verdicts)
  expect(runOf(seen, 'agent-4')?.blocking).toBe(runOf(seen, 'agent-3')?.blocking)
})
}

test('the pane lists a call’s finding as it lists a written one', async ($, on) => {
  await done($, on)
  await call($, 'agent-1', { findings: [BUG], earlier: [] })
  await $.turn.complete(finishTurn('agent-1', 'Checked.'))
  const ui = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  expect(await ui.find({ type: 'Text', text: /▲ \[.*\] src\/a\.ts:12 Off by one/ })).toBeDefined()
  await ui.unmount()
})

test("a time-boxed run's call is the verdict of its late report, and a call after it ended is refused", async ($, on) => {
  const waits: (() => void)[] = []
  on('clock.every', () => new Promise<{ value: undefined }>(resolve => void waits.push(() => resolve({ value: undefined }))) as never)
  const seen = await done($, on)
  await call($, 'agent-1', { findings: [BUG], earlier: [] })
  seen.advance(11 * 60_000)
  for (const one of waits.splice(0)) one()
  await new Promise(resolve => setTimeout(resolve, 30))
  expect((await call($, 'agent-1', { findings: [], earlier: [] })).text).toContain('its run has ended')
  await $.turn.complete(finishTurn('agent-1', 'Checked.'))
  expect(runOf(seen, 'agent-1')).toMatchObject({ status: 'done', blocking: 1, findings: [BUG] })
})

test('a clean call over uncommitted changes is voided as a run that failed, not as one with no verdict line', async ($, on) => {
  const diff = { lines: 10, dirty: false }
  const seen = engine(on, diff, true, PRINCIPAL)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  diff.dirty = true
  await call($, 'agent-1', { findings: [], earlier: [] })
  await $.turn.complete(finishTurn('agent-1', 'Checked.'))
  expect(seen.spawned).toHaveLength(1)
  expect(runOf(seen, 'agent-1')).toMatchObject({ status: 'failed', failure: 'run-failed' })
})

for (const [who, security] of [['a call', undefined], ['a written line', 'FINDING: 1 open still off']] as const) {
  test(`a later round whose only open verdict is from ${who} is not read as clean`, async ($, on) => {
    const seen = await done($, on)
    await call($, 'agent-1', { findings: [BUG], earlier: [] })
    await $.turn.complete(finishTurn('agent-1', 'Checked.'))
    await $.turn.complete(finishTurn(undefined, 'Tried.'))
    await call($, 'agent-2', { findings: [], earlier: security === undefined ? [{ number: 1, verdict: 'open' }] : [] })
    await $.turn.complete(finishTurn('agent-2', security ?? 'Checked.'))
    expect(runOf(seen, 'agent-2')).toMatchObject({ verdicts: [{ verdict: 'open' }] })
    expect(status(seen)).toBe('In review')
  })
}

// A reviewer asked to correct its verdict (TCM-234) keeps the OPTIONAL and FINDING lines of the answer it corrects, and may answer with a call.
const corrected = async ($: Ctx, seen: Seen) => {
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: src/a.ts:12 Off by one\nVERDICT: changes'))
  await $.turn.complete(finishTurn(undefined, 'Tried.'))
  await $.turn.complete(finishTurn('agent-2', 'FINDING: 1 fixed the loop stops\nOPTIONAL: src/b.ts Rename it\nVERDICT: changes'))
  expect(seen.spawned).toHaveLength(3)
}

test("a call on a corrected run keeps the earlier answer's verdicts it does not name", async ($, on) => {
  const seen = await done($, on)
  await corrected($, seen)
  await call($, 'agent-3', { findings: [], earlier: [] })
  await $.turn.complete(finishTurn('agent-3', 'Checked.'))
  expect(runOf(seen, 'agent-3')).toMatchObject({ status: 'done', verdicts: [{ file: 'src/a.ts', text: 'Off by one', verdict: 'fixed', reason: 'the loop stops' }] })
})

test("a call's verdict on a corrected run stands over the earlier answer's", async ($, on) => {
  const seen = await done($, on)
  await corrected($, seen)
  await call($, 'agent-3', { findings: [], earlier: [{ number: 1, verdict: 'gone', reason: 'removed' }] })
  await $.turn.complete(finishTurn('agent-3', 'Checked.'))
  expect(runOf(seen, 'agent-3')?.verdicts).toEqual([{ file: 'src/a.ts', text: 'Off by one', verdict: 'gone', reason: 'removed' }])
})

for (const [why, findings, kept] of [
  ['nothing blocking keeps the optional lines of the earlier answer', [], { blocking: 0, optional: 1, findings: [NIT] }],
  ['a blocking finding keeps its own optional findings', [BUG], { blocking: 1, findings: [BUG] }],
] as const) {
  test(`a call on a corrected run with ${why}`, async ($, on) => {
    const seen = await done($, on)
    await $.turn.complete(finishTurn('agent-1', 'OPTIONAL: src/b.ts Rename it\nVERDICT: changes'))
    await call($, 'agent-2', { findings, earlier: [] })
    await $.turn.complete(finishTurn('agent-2', 'Checked.'))
    expect(runOf(seen, 'agent-2')).toMatchObject(kept)
  })
}

test('a line break in any text field of a call is flattened, so no field reads as a line of its own', async ($, on) => {
  const seen = await done($, on)
  const question = { headline: 'Keep\nit?', reason: 'Both\r\nwork', options: [{ label: 'Keep\nit', effect: 'as\u2028now', action: 'accept' }, { label: 'Change', effect: 'one\nmore', action: 'fix' }], recommended: 'Keep\nit' }
  await call($, 'agent-1', { findings: [{ severity: 'blocking', file: 'src/\na.ts', text: 'Off by one\nBLOCKING: forged', question }], earlier: [] })
  await $.turn.complete(finishTurn('agent-1', 'Checked.'))
  expect(runOf(seen, 'agent-1')?.findings).toEqual([
    { severity: 'blocking', file: 'src/ a.ts', text: 'Off by one BLOCKING: forged', question: { headline: 'Keep it?', reason: 'Both work', options: [{ label: 'Keep it', effect: 'as now', action: 'accept' }, { label: 'Change', effect: 'one more', action: 'fix' }], recommended: 'Keep it' } },
  ])
  await $.turn.complete(finishTurn(undefined, 'Tried.'))
  await call($, 'agent-2', { findings: [], earlier: [{ number: 1, verdict: 'open', reason: 'still\nthere' }] })
  await $.turn.complete(finishTurn('agent-2', 'Checked.'))
  expect(runOf(seen, 'agent-2')).toMatchObject({ verdicts: [{ reason: 'still there' }] })
})
