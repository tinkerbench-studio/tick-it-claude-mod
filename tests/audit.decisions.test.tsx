import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { LIMITS } from '../hooks/limits'
import { PANE, PRINCIPAL_ONLY, RUN, SKILLS, STARTED, engine, finishTurn, start, typed } from './helpers'
import type { Net } from './helpers'

// TCK-111: the audit trail records the steward's changes, each backstop check and the guards' decisions.
type Seen = ReturnType<typeof engine>
type Entry = { seq: number; ticket?: string; event: string; cause?: number; why: Record<string, unknown> }

const home = (on: On) => on('env.get', (_$, e) => ({ value: e.name === 'HOME' ? '/home/me' : undefined }))
const entries = (seen: Seen, event: string): Entry[] => seen.audit.paths().flatMap(p => seen.audit.entries(p) as unknown as Entry[]).filter(e => e.event === event)
const all = (seen: Seen): Entry[] => seen.audit.paths().flatMap(p => seen.audit.entries(p) as unknown as Entry[])
const MIN = 60_000

// One row for each phase change hooks/reviews.ts makes, and the change it logs; the test drives the session there.
const CHANGES: [string, { from: string; to: string; fromRound: number; toRound: number }][] = [
  ['a round starts', { from: 'none', to: 'reviewing', fromRound: 0, toRound: 1 }],
  ['blocking findings send Claude to fix', { from: 'reviewing', to: 'fixing', fromRound: 1, toRound: 1 }],
  ['the fix is reviewed in the next round', { from: 'fixing', to: 'reviewing', fromRound: 1, toRound: 2 }],
  ['a clean round is done', { from: 'reviewing', to: 'done', fromRound: 1, toRound: 1 }],
  ['the rounds run out', { from: 'reviewing', to: 'stopped', fromRound: 3, toRound: 3 }],
]

for (const [name, change] of CHANGES) {
  test(`steward-changed: ${name}`, async ($, on) => {
    home(on)
    const seen = engine(on, { lines: 10 }, true, PRINCIPAL_ONLY)
    await start($)
    await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
    await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
    if (change.to === 'done') await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
    else if (change.to !== 'reviewing' || change.toRound === 2) {
      await $.turn.complete(finishTurn('agent-1', 'BLOCKING: wrong'))
      if (change.to === 'stopped') {
        await $.turn.complete(finishTurn(undefined, 'Fixed.'))
        await $.turn.complete(finishTurn('agent-2', 'BLOCKING: wrong'))
        await $.turn.complete(finishTurn(undefined, 'Fixed.'))
        await $.turn.complete(finishTurn('agent-3', 'BLOCKING: wrong'))
      } else if (change.toRound === 2) await $.turn.complete(finishTurn(undefined, 'Fixed.'))
    }
    const found = entries(seen, 'steward-changed').filter(e => e.why.from === change.from && e.why.to === change.to && e.why.fromRound === change.fromRound && e.why.toRound === change.toRound)
    expect(found.length).toBeGreaterThan(0)
    expect(found[0]?.ticket).toBe('TCK-143')
  })
}

// The changes the first table does not reach: a person's stop (no cause), and a clean round with a check unticked (asks Claude to tick it, then waits for a person).
test('steward-changed: a person stopping stewarding after a round started has no cause', async ($, on) => {
  home(on)
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL_ONLY)
  await start($)
  await $.prompt.submit(typed(STARTED.replace('TCK-151', 'TCK-143')))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: wrong'))
  await $.turn.complete(finishTurn(undefined, 'Fixed.'))
  const ui = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  await ui.press({ key: 'stop-stewarding' })
  await ui.unmount()
  const stop = entries(seen, 'steward-changed').find(e => e.why.to === 'stopped')
  expect(stop?.why).toMatchObject({ from: 'reviewing', to: 'stopped', stop: 'person-stopped' })
  expect(stop?.cause).toBeUndefined()
})

for (const [name, steps, change] of [
  ['a clean round with a check unticked asks Claude to tick it', 1, { from: 'reviewing', to: 'fixing' }],
  ['the ticking turn ends and the unticked check is left to a person', 2, { from: 'reviewing', to: 'done' }],
] as const) {
  test(`steward-changed: ${name}`, async ($, on) => {
    home(on)
    const seen = engine(on, { lines: 10 }, true, PRINCIPAL_ONLY)
    Object.assign(seen.server.find(t => t.key === 'TCK-143') ?? {}, { acceptanceItems: [{ id: 'c1', text: 'It saves', checked: false }] })
    await start($)
    await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
    await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
    await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
    if (steps === 2) {
      await $.turn.complete(finishTurn(undefined, 'It saves is not met.'))
      await $.turn.complete(finishTurn('agent-2', 'VERDICT: clean'))
    }
    const found = entries(seen, 'steward-changed').filter(e => e.why.from === change.from && e.why.to === change.to)
    expect(found.length).toBeGreaterThan(0)
    expect(all(seen).find(e => e.seq === found.at(-1)?.cause)?.event).toBe('round-settled')
  })
}

test('a steward change whose cause is a round decision names that entry', async ($, on) => {
  home(on)
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL_ONLY)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  const done = entries(seen, 'steward-changed').find(e => e.why.to === 'done')
  const cause = all(seen).find(e => e.seq === done?.cause)
  expect(cause).toMatchObject({ event: 'round-settled', why: { outcome: 'clean' } })
})

// One row for each backstop in hooks/backstops.ts: the check it logs with its measure and limit while it passes.
const BACKSTOPS: [string, number][] = [
  ['prompt-rate', LIMITS.promptsPerHour],
  ['spend-cap', LIMITS.spendCeilingUsd],
  ['time-limit', LIMITS.buildMs],
  ['remote-halt', 0],
]

test('every backstop check is logged as backstop-checked with its measure and limit, and none stops the session', async ($, on) => {
  home(on)
  const net: Net = {}
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL_ONLY, net)
  await start($)
  await $.prompt.submit(typed(STARTED.replace('TCK-151', 'TCK-143')))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  net.reportAnswers = [{ waitingOn: 'session', next: 'Do thing 1.' }]
  await $.tool.call({ tool: 'NotebookEdit', tool_use_id: 'w1', notebook_path: '/repo/a.ipynb' } as never)
  seen.advance(5 * MIN)
  await $.turn.complete(finishTurn(undefined, 'Turn 1.'))
  const checks = entries(seen, 'backstop-checked')
  for (const [check, limit] of BACKSTOPS) {
    const one = checks.find(e => e.why.check === check)
    expect(one, check).toBeDefined()
    expect(one?.why.limit).toBe(limit)
    expect(typeof one?.why.measure).toBe('number')
    expect(one?.why.passed).toBe(true)
  }
  expect(entries(seen, 'backstop-stop')).toEqual([])
})

test('a stop names the check that led to it as its cause', async ($, on) => {
  home(on)
  const net: Net = {}
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL_ONLY, net)
  await start($)
  await $.prompt.submit(typed(STARTED.replace('TCK-151', 'TCK-143')))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  seen.advance(LIMITS.buildMs + MIN)
  await $.turn.complete(finishTurn(undefined, 'Turn 1.'))
  const stop = entries(seen, 'backstop-stop')[0]
  const cause = all(seen).find(e => e.seq === stop?.cause)
  expect(cause).toMatchObject({ event: 'backstop-checked', why: { check: 'time-limit', passed: false, limit: LIMITS.buildMs } })
})

const REPORT = 'mcp__plugin_tick-it_tickit__report_session'

// One row for each decision hooks/session-hooks.ts makes on a call of the mod's own tools: what it logs, with its rule.
const GUARDS: [string, string, string, string][] = [
  ['denied', 'a report for another session', 'tool-denied', 'reports-are-the-mods'],
  ['allowed', "a merge-only session's own report", 'tool-allowed', 'reports-for-itself'],
  ['allowed-untaken', 'a call when no ticket could be taken', 'tool-allowed-untaken', 'take-failed-untaken'],
]

for (const [decision, name, event, rule] of GUARDS) {
  test(`a tool-call guard decision is logged with its rule: ${decision} (${name})`, async ($, on) => {
    home(on)
    on('tool.check', () => ({ decision: 'allow' as const }))
    const seen = engine(on, { lines: 0 }, true, SKILLS)
    const ticket = seen.server.find(t => t.key === 'TCK-151')
    if (ticket !== undefined) ticket.status = 'In review'
    if (decision === 'allowed-untaken') seen.server.length = 0
    await start($)
    await $.prompt.submit(typed(decision === 'denied' ? STARTED : 'Tick-it session s_abc12345: merge-only TCK-151 in acme/web-app.'))
    const session = decision === 'denied' ? 's_other1234' : 's_abc12345'
    await $.tool.check({ tool: REPORT, input: { session, status: 'done' } })
    const logged = entries(seen, event).at(-1)
    expect(logged?.why.tool).toBe(REPORT)
    expect(logged?.why.rule ?? logged?.why.why).toBe(rule)
  })
}

test('the size guard logs its decision with the lines added and the budget', async ($, on) => {
  home(on)
  const seen = engine(on, { lines: 90 })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.tool.call({ tool: 'Write', file_path: '/repo/api/b.ts', content: Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n') })
  const decision = entries(seen, 'size-guard')[0]
  expect(decision?.ticket).toBe('TCK-143')
  expect(decision?.why).toMatchObject({ rule: 'size-budget', decision: 'denied', linesAdded: 40, budget: 100, size: 'XS' })
})


// The changes that follow a decision the mod logged just before: each names it as its cause.
for (const [name, skills, change, event] of [
  ['a round starts', PRINCIPAL_ONLY, { from: 'none', to: 'reviewing' }, 'round-starting'],
  ['no reviewer applies, so the round settles done', {}, { from: 'none', to: 'done' }, 'round-not-started'],
] as const) {
  test(`steward-changed names its cause: ${name}`, async ($, on) => {
    home(on)
    const seen = engine(on, { lines: 10 }, true, skills)
    await start($)
    await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
    await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
    const found = entries(seen, 'steward-changed').find(e => e.why.from === change.from && e.why.to === change.to)
    expect(found).toBeDefined()
    expect(all(seen).find(e => e.seq === found?.cause)?.event).toBe(event)
  })
}

// The changes the tables above do not reach: a gate that stops the round before it starts (none to stopped), and a person's r on a stopped steward (stopped to fixing).
const OTHER = 'cd34'.repeat(10)

test('steward-changed: a checkout that is not the pull request head stops the round, naming round-not-started, and r then moves stopped to fixing', async ($, on) => {
  home(on)
  const seen = engine(on, { lines: 10, changed: ['hooks/a.ts'] }, true, PRINCIPAL_ONLY, { pullRequests: [{ number: 12, state: 'open', draft: false, ci: 'success', headSha: OTHER }] })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  const stop = entries(seen, 'steward-changed').find(e => e.why.from === 'none' && e.why.to === 'stopped')
  expect(stop).toBeDefined()
  expect(all(seen).find(e => e.seq === stop?.cause)).toMatchObject({ event: 'round-not-started', why: { why: 'head-differs' } })
  const ui = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  await ui.press({ key: 'review-again' })
  const again = entries(seen, 'steward-changed').find(e => e.why.from === 'stopped' && e.why.to === 'fixing')
  expect(again?.why).toMatchObject({ from: 'stopped', to: 'fixing' })
  await ui.unmount()
})

// The other stops around a round's start: each logs a change to stopped, naming the decision that stopped it (a refused spawn comes after the round started).
for (const [name, why, from, setup] of [
  ['another session is reviewing the ticket', 'other-session-reviewing', 'none', { net: { sessions: [{ id: 's_other12345678', status: 'reviewing', live: true }] } }],
  ['no reviewer could be started', 'spawn-refused', 'reviewing', { refuse: () => 'background tasks are off' }],
] as const) {
  test(`steward-changed: ${name} stops the round with round-not-started as its cause`, async ($, on) => {
    home(on)
    const seen = engine(on, { lines: 10, ...('refuse' in setup ? { refuse: setup.refuse } : {}) }, true, PRINCIPAL_ONLY, 'net' in setup ? setup.net : undefined)
    await start($)
    await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
    await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
    const stop = entries(seen, 'steward-changed').find(e => e.why.from === from && e.why.to === 'stopped')
    expect(stop).toBeDefined()
    expect(all(seen).find(e => e.seq === stop?.cause)).toMatchObject({ event: 'round-not-started', why: { why } })
  })
}
