import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { AUDIT_DIR } from '../hooks/log'
import { PANE, PRINCIPAL_ONLY, RUN, engine, finishTurn, start } from './helpers'

// A reviewer may hand its report back with a SubagentHandback call, and may end turns before that to wait for a background command (TCK-191).
type Ctx = Parameters<Parameters<typeof test>[1]>[0]

const REPORT = `/home/me/${AUDIT_DIR}/acme__web-app/session-1/TCK-143-r1-principal.md`
const BLOCKED = 'Checked the diff.\n\nBLOCKING: a.ts:1 wrong\nOPTIONAL: b.ts:2 rename\nVERDICT: changes'
const CLEAN = 'Checked.\nVERDICT: clean'

/** TCK-143 moved to In review: agent-1, the one reviewer of round 1, is running. */
const done = async ($: Ctx, on: On, skills: Record<string, string> = PRINCIPAL_ONLY) => {
  on('env.get', (_$, e) => ({ value: e.name === 'HOME' ? '/home/me' : undefined }))
  const seen = engine(on, { lines: 10 }, true, skills)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  return seen
}
type Seen = ReturnType<typeof engine>

const handBack = ($: Ctx, message: string, agentId = 'agent-1') => $.tool.call({ tool: 'SubagentHandback', message, agentId, tool_use_id: `toolu-${agentId}` } as never)
const ends = ($: Ctx, answer: string, agentId = 'agent-1') => $.turn.complete(finishTurn(agentId, answer))
const sent = (seen: Seen) => seen.recorded.flatMap(r => r.args.runs).filter(r => r.kind === undefined || r.kind === 'review')
const status = (seen: Seen) => seen.server.find(t => t.key === 'TCK-143')?.status

test('a handed-back report with an empty final answer is recorded done with its verdict and findings', async ($, on) => {
  const seen = await done($, on)
  await handBack($, 'Checked.\nOPTIONAL: b.ts:2 rename\nVERDICT: clean')
  await ends($, '')
  expect(sent(seen)).toMatchObject([{ agentId: 'agent-1', status: 'done', blocking: 0, optional: 1, findings: [{ severity: 'optional', file: 'b.ts', line: 2, text: 'rename' }] }])
  expect(seen.spawned).toHaveLength(1)
  expect(status(seen)).toBe('Done')
})

test('a handed-back BLOCKING line is recorded as a blocking finding and goes to the fix', async ($, on) => {
  const seen = await done($, on)
  await handBack($, BLOCKED)
  await ends($, '')
  expect(sent(seen)).toMatchObject([{ status: 'done', blocking: 1, findings: [{ severity: 'blocking', file: 'a.ts', line: 1, text: 'wrong' }, { severity: 'optional' }] }])
  expect(seen.submitted.join('\n')).toContain('a.ts:1 wrong')
  expect(status(seen)).toBe('In review')
})

test('a handed-back report with no VERDICT line and no findings is not a clean review', async ($, on) => {
  const seen = await done($, on)
  await handBack($, 'I looked at it.')
  await ends($, '')
  expect(sent(seen)).toMatchObject([{ agentId: 'agent-1', status: 'failed' }])
  // It was read, and judged no review.
  expect(seen.audit.files.get(REPORT)?.text).toBe('I looked at it.')
  // Run again, as any answer with no verdict is.
  expect(seen.spawned).toHaveLength(2)
  expect(status(seen)).toBe('In review')
})

test('a report given as the final answer is recorded as before, whatever was handed back', async ($, on) => {
  const seen = await done($, on)
  await handBack($, BLOCKED)
  await ends($, CLEAN)
  expect(sent(seen)).toMatchObject([{ agentId: 'agent-1', status: 'done', blocking: 0, optional: 0 }])
  expect(seen.audit.files.get(REPORT)?.text).toBe(CLEAN)
})

test('the whole handed-back report is saved in the run’s report file', async ($, on) => {
  const seen = await done($, on)
  await handBack($, BLOCKED)
  await ends($, '')
  expect(seen.audit.files.get(REPORT)?.text).toBe(BLOCKED)
})

test('a handed-back report is read once: the agent’s next empty turn does not see it', async ($, on) => {
  const seen = await done($, on)
  await handBack($, BLOCKED)
  await ends($, '')
  await ends($, '')
  expect(seen.audit.paths().filter(p => p.endsWith('.md'))).toEqual([REPORT])
})

for (const [label, answer] of [
  ['with no text', ''],
  ['saying it waits', 'The tests run in the background; I report when they finish.'],
] as const) {
  test(`a turn ${label} while the reviewer is still working is not its report, which the later turn brings`, async ($, on) => {
    const seen = await done($, on)
    seen.waiting = ['agent-1']
    await ends($, answer)
    expect(sent(seen)).toEqual([])
    expect(seen.spawned).toHaveLength(1)
    seen.waiting = []
    await handBack($, BLOCKED)
    await ends($, BLOCKED)
    // The run holds the time and tokens of both its turns.
    expect(sent(seen)).toMatchObject([{ agentId: 'agent-1', status: 'done', blocking: 1, durationMs: 190_000, usage: { input: 40_000, output: 8_000, cacheRead: 200_000, cacheWrite: 20_000 } }])
    expect(seen.spawned).toHaveLength(1)
  })
}

for (const [label, answer, blocking] of [
  ['a VERDICT line', CLEAN, 0],
  ['findings and no VERDICT line', 'BLOCKING: a.ts:1 wrong', 1],
] as const) {
  test(`an answer with ${label} is the report even while the agent is still working`, async ($, on) => {
    const seen = await done($, on)
    seen.waiting = ['agent-1']
    await ends($, answer)
    expect(sent(seen)).toMatchObject([{ agentId: 'agent-1', status: 'done', blocking }])
  })
}

test('a waiting reviewer is not failed as lost', async ($, on) => {
  const seen = await done($, on)
  seen.waiting = ['agent-1']
  await ends($, '')
  const ui = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  await ui.press({ key: 'review-again' })
  expect(seen.toasts.at(-1)).toContain('still being reviewed')
  await ui.unmount()
  await handBack($, CLEAN)
  seen.waiting = []
  await ends($, '')
  expect(sent(seen)).toMatchObject([{ agentId: 'agent-1', status: 'done' }])
})

// As a session with steward.quiet runs it: the mod takes the report, so nothing is delivered and the turn’s answer is empty.
test('a handed-back report that steward.quiet consumed is still recorded from the call', async ($, on) => {
  on('agent.report', (_$, e) => ({ text: e.text, review: 'cleared' as const }))
  on('clock.after', () => ({ value: undefined }))
  const seen = await done($, on, { ...PRINCIPAL_ONLY, '.tick-it/config.json': '{ "steward": { "quiet": true } }' })
  await handBack($, BLOCKED)
  const report = await $.agent.report({ agentId: 'agent-1', subagentType: 'general-purpose', provider: { kind: 'engine' }, status: 'completed', text: BLOCKED } as never)
  expect(report.consumed).toBeDefined()
  await ends($, '')
  expect(sent(seen)).toMatchObject([{ agentId: 'agent-1', status: 'done', blocking: 1 }])
})

test('a handback that was refused is not read as the report', async ($, on) => {
  on('tool.call', { tool: 'SubagentHandback' }, () => ({ deny: 'refused' }))
  const seen = await done($, on)
  await handBack($, CLEAN).catch(() => undefined)
  await ends($, '')
  expect(sent(seen)).toMatchObject([{ agentId: 'agent-1', status: 'failed' }])
  expect(status(seen)).toBe('In review')
})
