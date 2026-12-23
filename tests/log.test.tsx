import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { DEFAULT_LEVEL, LEVELS, cleanField, levelOf, lineOf } from '../hooks/log'
import { PANE, RUN, SKILLS, engine, finishTurn, start, STARTED, typed } from './helpers'
import type { Net, Seen } from './helpers'

/** The mod's text log as the engine was asked to write it: the environment it reads and each line it writes, with the file named (TICK_IT_LOG_FILE, here /tmp/tick-it-mod.log unless a test sets one). The audit files go to `audit`, not into `wrote`. */
const logging = (on: On, env: Record<string, string>, seen: Seen) => {
  const wrote = seen.written
  const asked: string[] = []
  on('env.get', (_$, e) => (asked.push(e.name), { value: { TICK_IT_LOG_FILE: '/tmp/tick-it-mod.log', ...env }[e.name] }))
  return { wrote, asked, lines: () => wrote.map(w => w.text.trim()), levels: () => wrote.map(w => w.text.split(' ')[1]) }
}

test('a value is a level or the default, and the default logs only errors and warnings', () => {
  for (const l of LEVELS) expect(levelOf(l)).toBe(l)
  expect(levelOf('DEBUG')).toBe('debug')
  for (const odd of ['verbose', '', undefined, 3, 'debug,info']) expect(levelOf(odd)).toBe(DEFAULT_LEVEL)
  expect(LEVELS.slice(0, LEVELS.indexOf(DEFAULT_LEVEL) + 1)).toEqual(['error', 'warn'])
})

// A run that decides at debug (start line, ticket taken) and info (report sent).
for (const [value, levels] of [
  ['debug', ['debug', 'debug', 'info', 'debug', 'debug']],
  ['info', ['info']],
  ['warn', []],
  ['error', []],
  [undefined, []],
  ['loud', []],
] as const) {
  test(`TICK_IT_LOG=${String(value)} logs ${levels.length === 0 ? 'nothing' : levels.join(', ')} of a taken ticket`, async ($, on) => {
    const seen = engine(on, { lines: 0 })
    const log = logging(on, value === undefined ? {} : { TICK_IT_LOG: value }, seen)
    await start($)
    await $.prompt.submit(typed(STARTED))
    expect(log.levels()).toEqual(levels)
    expect(log.asked).toContain('TICK_IT_LOG')
  })
}

for (const [value, shown] of [[undefined, true], ['warn', true], ['error', false]] as const) {
  test(`a ticket that cannot be taken logs a warning: TICK_IT_LOG=${String(value)} ${shown ? 'shows' : 'hides'} it`, async ($, on) => {
    const seen = engine(on, { lines: 0 })
    const log = logging(on, value === undefined ? {} : { TICK_IT_LOG: value }, seen)
    seen.server.length = 0
    await start($)
    await $.prompt.submit(typed(STARTED))
    expect(log.levels().includes('warn')).toBe(shown)
    if (shown) expect(log.lines().find(l => l.includes(' warn '))).toContain('start-not-taken ticket=TCK-151 session=s_abc12345 why=take-refused')
  })
}

test('an error shows at the quietest level: runs Tick-it rejects', async ($, on) => {
  const net: Net = { answer: args => ({ rejected: args.runs.map(r => ({ agentId: String(r.agentId), reason: 'model: not a model' })) }) }
  const seen = engine(on, { lines: 10 }, true, SKILLS, net)
  const log = logging(on, { TICK_IT_LOG: 'error' }, seen)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(log.levels()).toEqual(['error'])
  expect(log.lines()[0]).toContain('runs-dropped dropped=1')
})

test('at debug: the round-started line lists a reviewer that could not be started', async ($, on) => {
  const seen = engine(on, { lines: 10, refuse: (_model, description) => (description.includes(' security ') ? 'background tasks are off' : undefined) }, true, SKILLS)
  const log = logging(on, { TICK_IT_LOG: 'debug' }, seen)
  await start($)
  await $.prompt.submit(typed(STARTED))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  expect(log.lines().join('\n')).toMatch(/round-started ticket=TCK-151 round=1 why=done-command skills=principal refused=security\b/)
})

test('at debug: a start line matched or not, which ticket it took, why a round started or not, why a call was denied', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, SKILLS)
  const log = logging(on, { TICK_IT_LOG: 'debug' }, seen)
  on('tool.check', () => ({ decision: 'allow' as const }))
  await start($)
  await $.prompt.submit(typed('hello, just a question'))
  expect(log.lines().at(-1)).toContain('debug start-line matched=false command=false')
  await $.prompt.submit(typed(STARTED))
  expect(log.lines().join('\n')).toContain('start-line matched=true')
  expect(log.lines().join('\n')).toContain('ticket-taken ticket=TCK-151 session=s_abc12345')
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  expect(log.lines().join('\n')).toMatch(/round-started ticket=TCK-151 round=1 why=done-command skills=principal,security/)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: a.ts:1 wrong\nVERDICT: changes'))
  await $.turn.complete(finishTurn('agent-2', 'VERDICT: clean'))
  expect(log.lines().join('\n')).toContain('round-settled ticket=TCK-151 round=1 outcome=fix blocking=1')
  await $.turn.complete(finishTurn(undefined, 'Fixed.'))
  expect(log.lines().join('\n')).toMatch(/round-started ticket=TCK-151 round=2 why=after-fix/)
  for (const [tool, why] of [['record_runs', 'runs-are-the-mods'], ['report_review_agents', 'agents-are-the-mods'], ['report_session', 'reports-are-the-mods']] as const) {
    await $.tool.check({ tool: `mcp__plugin_tick-it_tickit__${tool}`, input: { runs: [] } })
    expect(log.lines().at(-1)).toContain(`tool-denied tool=mcp__plugin_tick-it_tickit__${tool} why=${why}`)
  }
})

test('at debug: a start line ignored names the ticket and why, and a resend of the started line says nothing', async ($, on) => {
  const seen = engine(on, { lines: 10 })
  const log = logging(on, { TICK_IT_LOG: 'debug' }, seen)
  await start($)
  await $.prompt.submit(typed(STARTED))
  await $.prompt.submit(typed(STARTED))
  expect(log.lines().join('\n')).not.toContain('start-line-ignored')
  await $.prompt.submit(typed('log:\nTick-it session s_other999: work on TCK-147 in acme/web-app.'))
  expect(log.lines().join('\n')).toContain('start-line-ignored ticket=TCK-147 why=session-started')
})

test('at debug: a round that did not start says why', async ($, on) => {
  const seen = engine(on, { lines: 10 })
  const log = logging(on, { TICK_IT_LOG: 'debug' }, seen)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-147' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  expect(log.lines().join('\n')).toContain('round-not-started ticket=TCK-147 round=1 why=no-skills')
})

test('a log line carries no token, ticket text, comment, file content or environment value, whatever the fields hold', async ($, on) => {
  const secret = 'ghp_SECRET token with spaces'
  expect(cleanField(secret)).toBe('<omitted>')
  expect(cleanField('Saved card picker in checkout')).toBe('<omitted>')
  expect(cleanField('line one\nline two')).toBe('<omitted>')
  expect(cleanField('x'.repeat(101))).toBe('<omitted>')
  expect(cleanField('TCK-151')).toBe('TCK-151')
  expect(cleanField(2)).toBe(2)
  expect(lineOf(0, 'info', 'x', { ticket: 'TCK-1', title: 'Saved card picker', token: 'a b' })).toBe('1970-01-01T00:00:00.000Z info x ticket=TCK-1 title=<omitted> token=<omitted>')

  // The whole of a stewarded ticket at debug, with a secret in the environment, the ticket's text and a reviewer's finding.
  const net: Net = { instructions: 'Never print SECRET-INSTRUCTION' }
  const seen = engine(on, { lines: 10 }, true, { '.tick-it/skills/principal/SKILL.md': `---\nname: principal\n---\nBODY-OF-SKILL ${secret}` }, net)
  const log = logging(on, { TICK_IT_LOG: 'debug', API_TOKEN: secret, TICK_IT_LOG_FILE: '/var/log/tick-it.log' }, seen)
  await start($)
  await $.prompt.submit(typed(STARTED))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', `BLOCKING: secrets.ts:3 ${secret} FILE-CONTENT\nVERDICT: changes`))
  const text = log.lines().join('\n')
  expect(log.lines().length).toBeGreaterThan(5)
  expect(log.wrote.every(w => w.path === '/var/log/tick-it.log')).toBe(true)
  const ticket = seen.server.find(t => t.key === 'TCK-151')
  for (const forbidden of [secret, 'ghp_', 'SECRET', 'FILE-CONTENT', 'BODY-OF-SKILL', 'Saved card', ticket?.title ?? 'x', ...(ticket?.acceptance ?? []), '/var/log']) expect(text).not.toContain(forbidden)
  for (const line of log.lines()) expect(line).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z (error|warn|info|debug) [a-z-]+( [A-Za-z]+=[A-Za-z0-9_.:#/,<>-]+)*$/)
})

const principal = { '.tick-it/skills/principal/SKILL.md': SKILLS['.tick-it/skills/principal/SKILL.md'] ?? '' }

test('at debug: ticket-taken and report carry the Claude Code session id beside the Tick-it one', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, SKILLS)
  const log = logging(on, { TICK_IT_LOG: 'debug' }, seen)
  await start($)
  await $.prompt.submit(typed(STARTED))
  const text = log.lines().join('\n')
  expect(text).toContain('ticket-taken ticket=TCK-151 session=s_abc12345 claudeSession=session-1')
  expect(text).toContain('report ticket=TCK-151 session=s_abc12345 claudeSessionId=session-1 status=working sent=true')
  // A later report logs both ids too.
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  expect(log.lines().filter(l => l.includes(' report ticket=TCK-151 session=s_abc12345 claudeSession=session-1 status=')).length).toBeGreaterThan(0)
})

for (const reject of [false, true]) {
  test(`at debug: outbox-send logs the session sent and each run with its agentId, skill, round, headSha and whether Tick-it took it (${reject ? 'rejected' : 'accepted'}), and no token`, async ($, on) => {
    const net: Net = reject ? { answer: args => ({ rejected: args.runs.map(r => ({ agentId: String(r.agentId), reason: 'model: not a model' })) }) } : {}
    const seen = engine(on, { lines: 10 }, true, principal, net)
    const log = logging(on, { TICK_IT_LOG: 'debug', TICK_IT_TOKEN: 'ghp_SECRET', Authorization: 'Bearer ghp_SECRET' }, seen)
    await start($)
    await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
    await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
    await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
    const lines = log.lines().filter(l => l.includes(' debug outbox-send '))
    expect(lines.length).toBeGreaterThan(0)
    const review = lines.find(l => l.includes('skill=principal')) ?? ''
    expect(review).toMatch(/outbox-send claudeSession=session-1 tickitSession=(?!none)\S+ agentId=\S+ skill=principal round=1 headSha=(ab12){10} result=/)
    expect(review).toContain(reject ? 'result=rejected' : 'result=accepted')
    for (const l of lines) expect(l).not.toMatch(/authorization|token|bearer|ghp_/i)
  })
}

test('after a clean round the mod reads the ticket once and warns held-back-after-clean with Tick-it\'s reason when it is still held back', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, principal)
  Object.assign(seen.server.find(t => t.key === 'TCK-143') ?? {}, { reviewState: { heldBack: 'No review has been recorded' } })
  const log = logging(on, { TICK_IT_LOG: 'warn' }, seen)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  const reads = () => seen.ticketCalls.filter(c => c.tool === 'get_ticket' && c.args.key === 'TCK-143').length
  const before = reads()
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  const warns = log.lines().filter(l => l.includes('held-back-after-clean'))
  expect(warns).toHaveLength(1)
  expect(warns[0]).toContain(' warn held-back-after-clean ticket=TCK-143 round=1 reason=No-review-has-been-recorded')
  // The acceptance read, the one hold read and the notice's read of the spend (TCK-164): the hold is read once.
  expect(reads() - before).toBe(3)
})

test('heldBack and queueHold as Tick-it sends them, plain strings, are the reason', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, principal)
  Object.assign(seen.server.find(t => t.key === 'TCK-143') ?? {}, { reviewState: { heldBack: 'No review has been recorded' } })
  const log = logging(on, { TICK_IT_LOG: 'warn' }, seen)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(log.lines().join('\n')).toContain('held-back-after-clean ticket=TCK-143 round=1 reason=No-review-has-been-recorded')
})

test('a queue hold is its reason too', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, principal)
  Object.assign(seen.server.find(t => t.key === 'TCK-143') ?? {}, { queueHold: 'Waiting on TCK-9' })
  const log = logging(on, { TICK_IT_LOG: 'warn' }, seen)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(log.lines().join('\n')).toContain('held-back-after-clean ticket=TCK-143 round=1 reason=Waiting-on-TCK-9')
})

test('a ticket that is not held back logs nothing extra after a clean round', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, principal)
  Object.assign(seen.server.find(t => t.key === 'TCK-143') ?? {}, { reviewState: { heldBack: false }, queueHold: null })
  const quiet = logging(on, { TICK_IT_LOG: 'debug' }, seen)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(quiet.lines().join('\n')).toContain('round-settled ticket=TCK-143 round=1 outcome=clean')
  expect(quiet.lines().join('\n')).not.toContain('held-back-after-clean')
})

test('at debug: a build turn has no commit of its own, so its outbox-send line says headSha=none', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, principal)
  const log = logging(on, { TICK_IT_LOG: 'debug' }, seen)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.turn.complete(finishTurn(undefined, 'Built it.'))
  const build = log.lines().find(l => l.includes(' debug outbox-send ') && l.includes('skill=build')) ?? ''
  expect(build).toMatch(/outbox-send claudeSession=session-1 tickitSession=\S+ agentId=\S+ skill=build round=none headSha=none result=accepted/)
})

const ONLY_PRINCIPAL = { '.tick-it/skills/principal/SKILL.md': SKILLS['.tick-it/skills/principal/SKILL.md'] ?? '' }
const noVerdict = (agentId: string) => finishTurn(agentId, 'Every criterion is met.')

test('at debug: a run with no VERDICT that cannot be run again logs why, with the spawn error text', async ($, on) => {
  let refuse: string | undefined
  const seen = engine(on, { lines: 10, refuse: () => refuse }, true, ONLY_PRINCIPAL)
  const log = logging(on, { TICK_IT_LOG: 'debug' }, seen)
  await start($)
  await $.prompt.submit(typed(STARTED))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  refuse = 'background tasks are off'
  await $.turn.complete(noVerdict('agent-1'))
  expect(log.lines().join('\n')).toMatch(/run-not-run-again ticket=TCK-151 round=1 skill=principal why=spawn-refused error=background_tasks_are_off/)
})

test('at debug: a second run with no VERDICT logs that it was already run again', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, ONLY_PRINCIPAL)
  const log = logging(on, { TICK_IT_LOG: 'debug' }, seen)
  await start($)
  await $.prompt.submit(typed(STARTED))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(noVerdict('agent-1'))
  expect(log.lines().join('\n')).not.toContain('run-not-run-again')
  await $.turn.complete(noVerdict('agent-2'))
  expect(log.lines().join('\n')).toMatch(/run-not-run-again ticket=TCK-151 round=1 skill=principal why=already-run-again/)
})

test('at debug: a run with no VERDICT whose steward is no longer reviewing logs the steward phase', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, ONLY_PRINCIPAL)
  const log = logging(on, { TICK_IT_LOG: 'debug' }, seen)
  await start($)
  await $.prompt.submit(typed(STARTED))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  const ui = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  await ui.press({ key: 'stop-stewarding' })
  await $.turn.complete(noVerdict('agent-1'))
  expect(log.lines().join('\n')).toMatch(/run-not-run-again ticket=TCK-151 round=1 skill=principal why=steward-not-reviewing steward=TCK-151:round-1:stopped/)
  await ui.unmount()
})

test('at debug: a run with no VERDICT and no saved prompt logs no-saved-prompt', async ($, on) => {
  // A run restored from older state, saved before prompts were kept.
  const run = { agentId: 'agent-1', ticket: 'TCK-143', epic: 'One-page checkout', round: 1, skill: 'principal', model: 'm', startedAt: 1, status: 'running', claudeSession: 'session-1' }
  const seen = engine(on, { lines: 10, stored: { reviews: [run] } }, true, ONLY_PRINCIPAL)
  const log = logging(on, { TICK_IT_LOG: 'debug' }, seen)
  await start($)
  await $.turn.complete(noVerdict('agent-1'))
  expect(log.lines().join('\n')).toMatch(/run-not-run-again ticket=TCK-143 round=1 skill=principal why=no-saved-prompt/)
})
