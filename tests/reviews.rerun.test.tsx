import { expect, test } from 'claude-code/testing'

import { PANE, RUN, SKILLS, engine, finishTurn, reports, start } from './helpers'
import type { Net, Seen } from './helpers'

const HEAD = 'ab12'.repeat(10)
const OTHER_HEAD = 'cd34'.repeat(10)
const ROUNDS = { XS: 6, S: 6, M: 6, L: 6 }
const TWO = { '.tick-it/skills/principal/SKILL.md': SKILLS['.tick-it/skills/principal/SKILL.md'] ?? '', '.tick-it/skills/security/SKILL.md': SKILLS['.tick-it/skills/security/SKILL.md'] ?? '' }
const agent = (skill: string, extra: Record<string, unknown> = {}) => ({ skill, blocking: 0, optional: 0, headSha: HEAD, ...extra })
const round2 = (...agents: Record<string, unknown>[]) => [{ type: 'review', round: 2, agents }]
/** Each timer the mod sets (the reviewers' time box, the heartbeat) stays pending. */
const timers = (on: Parameters<typeof engine>[0]) => on('clock.every', () => new Promise<{ value: undefined }>(() => undefined) as never)
const rerun = ($: Parameters<typeof start>[0] & { tool: { call: (e: never) => Promise<unknown> } }, skill: string) =>
  $.tool.call({ tool: 'mcp__tick-it__rerun_reviewer', tool_use_id: 'tu-rerun', skill } as never) as Promise<{ result?: string }>
const take = async ($: Parameters<typeof start>[0] & { command: { run: (e: never) => Promise<unknown> } }, seen: Seen, status = 'In review') => {
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' } as never)
  const ticket = seen.server.find(t => t.key === 'TCK-143')
  if (ticket !== undefined) ticket.status = status
}
const ticketOf = (seen: Seen) => seen.server.find(t => t.key === 'TCK-143') ?? {}
const net = (timeline: Net['timeline'], extra: Net = {}): Net => ({ timeline, ...extra })

test('session start registers the rerun tool for Claude, with a required skill input', async ($, on) => {
  timers(on)
  const seen = engine(on, { lines: 10 }, true, TWO)
  await start($)
  expect(seen.tools.map(t => t.name)).toContain('rerun_reviewer')
  expect(seen.tools.find(t => t.name === 'rerun_reviewer')?.inputSchema).toMatchObject({ properties: { skill: { type: 'string' } }, required: ['skill'] })
})

test('a held ticket whose latest tests run failed: the rerun tool starts that reviewer alone on the same head and its run is recorded with record_runs as the next round', async ($, on) => {
  timers(on)
  const seen = engine(on, { lines: 10 }, true, TWO, net(round2(agent('principal'), agent('security', { failed: true }))))
  await take($, seen)
  Object.assign(ticketOf(seen), { reviewState: { heldBack: 'A reviewer’s latest run did not finish' } })
  const out = await rerun($, 'security')
  expect(out.result).toContain('Round 3: security reviewing TCK-143')
  expect(seen.spawned.map(s => s.description)).toEqual(['tick-it review: security on TCK-143, round 3'])
  Object.assign(ticketOf(seen), { reviewState: {} })
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  const runs = seen.recorded.flatMap(r => r.args.runs).filter(r => r.skill !== undefined)
  expect(runs).toHaveLength(1)
  expect(runs[0]).toMatchObject({ skill: 'security', round: 3, headSha: HEAD, ticket: 'TCK-143' })
})

for (const [why, timeline] of [
  ['finished clean', round2(agent('security'))],
  ['finished blocking', round2(agent('security', { blocking: 1 }))],
] as const) {
  test(`the rerun tool does not run a reviewer again whose run on this head ${why}`, async ($, on) => {
    timers(on)
  const seen = engine(on, { lines: 10 }, true, TWO, net([...timeline]))
    await take($, seen)
    const out = await rerun($, 'security')
    expect(out.result).toContain('already reviewed this head')
    expect(seen.spawned).toEqual([])
    expect(seen.recorded).toEqual([])
  })
}

for (const [why, status, timeline, skill, said] of [
  ['the ticket is not In review', 'Done', round2(agent('security', { failed: true })), 'security', 'is Done, not In review'],
  ['there is no such review skill', 'In review', round2(), 'nope', 'no review skill "nope"'],
  ['the recorded rounds cannot be read', 'In review', 'unreachable', 'security', 'could not be read'],
] as const) {
  test(`the rerun tool starts nothing when ${why}`, async ($, on) => {
    timers(on)
  const seen = engine(on, { lines: 10 }, true, TWO, net(timeline === 'unreachable' ? timeline : [...timeline]))
    await take($, seen, status)
    const out = await rerun($, skill)
    expect(out.result).toContain(said)
    expect(seen.spawned).toEqual([])
    expect(seen.recorded).toEqual([])
  })
}

test('the rerun tool starts nothing for a reviewer that already failed on this head in two rounds', async ($, on) => {
  timers(on)
  const seen = engine(on, { lines: 10 }, true, TWO, net([...round2(agent('security', { failed: true })), { type: 'review', round: 3, agents: [agent('security', { failed: true })] }]))
  await take($, seen)
  const out = await rerun($, 'security')
  expect(out.result).toContain('has failed on this head')
  expect(seen.spawned).toEqual([])
  expect(seen.recorded).toEqual([])
})

test('a recorded failed run is no clean review of the head: /tick-it done starts the reviewers again', async ($, on) => {
  timers(on)
  const seen = engine(on, { lines: 10 }, true, TWO, net(round2(agent('principal'), agent('security', { failed: true })), { acceptanceItems: false }))
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  expect(seen.spawned.map(s => s.description)).toContain('tick-it review: security on TCK-143, round 3')
})

test('a review report from an agent the mod did not start is not recorded, and Claude is told so and what to do', async ($, on) => {
  timers(on)
  const seen = engine(on, { lines: 10 }, true, TWO)
  await take($, seen, 'In progress')
  await $.turn.complete(finishTurn('claudes-own', 'OPTIONAL: hooks/a.ts:1 a nit\nVERDICT: clean'))
  expect(seen.recorded).toEqual([])
  expect(seen.toasts.some(t => t.includes('was not recorded'))).toBe(true)
  await $.turn.complete(finishTurn(undefined, 'The reviewer says it is clean.'))
  const told = seen.submitted.find(p => p.includes('was not recorded')) ?? ''
  expect(told).toContain('claudes-own')
  expect(told).toContain('mcp__tick-it__rerun_reviewer tool with its skill (principal, security)')
  expect(told).toContain('do not call record_runs')
})

test('an agent that is no review says nothing: no note and no toast', async ($, on) => {
  timers(on)
  const seen = engine(on, { lines: 10 }, true, TWO)
  await take($, seen, 'In progress')
  await $.turn.complete(finishTurn('explorer', 'I found the file in hooks/a.ts.'))
  await $.turn.complete(finishTurn(undefined, 'ok'))
  expect(seen.toasts.some(t => t.includes('not recorded'))).toBe(false)
  expect(seen.submitted.some(p => p.includes('not recorded'))).toBe(false)
})

const OWN = 'Its latest session (s_taken12345) is reviewing, not done.'
const FOREIGN = 'A reviewer’s latest run did not finish or found something required.'

/** A clean round on TCK-143 while Tick-it holds the ticket for this session; once a done is reported the hold is `after`. */
const cleanWhileHeld = async ($: Parameters<Parameters<typeof test>[1]>[0], on: Parameters<typeof engine>[0], after: string | undefined) => {
  timers(on)
  const seen = engine(on, { lines: 10 }, true, { '.tick-it/skills/principal/SKILL.md': TWO['.tick-it/skills/principal/SKILL.md'] })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  Object.defineProperty(ticketOf(seen), 'reviewState', { enumerable: true, get: () => (reports(seen).some(r => r.status === 'done') ? (after === undefined ? {} : { heldBack: after }) : { heldBack: OWN }) })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  return seen
}
const movedDone = (seen: Seen) => seen.ticketCalls.some(c => c.tool === 'update_ticket' && c.args.status === 'Done')

test('a clean round on a ticket Tick-it still holds back is not reported clean or done: the report names the hold', async ($, on) => {
  const seen = await cleanWhileHeld($, on, FOREIGN)
  expect(movedDone(seen)).toBe(false)
  const last = reports(seen).at(-1)
  expect(last?.status).toBe('stopped')
  expect(last?.summary).toBe(`Not clean: Tick-it holds TCK-143 back: ${FOREIGN}`)
  expect(reports(seen).some(r => String(r.summary).startsWith('Clean'))).toBe(false)
  expect(seen.toasts.some(t => t.includes('were clean'))).toBe(false)
})

test('a hold that only waits for this session to say done clears, and the round is then reported clean', async ($, on) => {
  const seen = await cleanWhileHeld($, on, undefined)
  expect(movedDone(seen)).toBe(true)
  expect(reports(seen).at(-1)?.status).toBe('done')
  expect(String(reports(seen).at(-1)?.summary)).toContain('Clean after 1 round')
})


test('a rerun is not read as clean while another reviewer has a blocking finding on record: the steward stops and names it', async ($, on) => {
  timers(on)
  const seen = engine(on, { lines: 10 }, true, TWO, net(round2(agent('principal', { blocking: 1 }), agent('security', { failed: true }))))
  await take($, seen)
  await rerun($, 'security')
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(movedDone(seen)).toBe(false)
  expect(reports(seen).at(-1)?.status).toBe('stopped')
  expect(reports(seen).at(-1)?.summary).toContain('only security ran again on TCK-143')
  expect(reports(seen).at(-1)?.summary).toContain('from: principal.')
})

for (const [why, blocking, done] of [
  ['a person accepted its only blocking finding', 1, true],
  ['it counted more blocking findings than a person accepted', 2, false],
] as const) {
  test(`after a clean rerun, another reviewer ${why}: the ticket is ${done ? '' : 'not '}read as clean`, async ($, on) => {
    timers(on)
    const findings = [{ id: 'f1', skill: 'principal', round: 2, file: 'hooks/a.ts', text: 'a race', required: true, fixed: false, decision: 'accepted' }]
    const seen = engine(on, { lines: 10 }, true, TWO, net(round2(agent('principal', { blocking }), agent('security', { failed: true })), { findings }))
    await take($, seen)
    await rerun($, 'security')
    await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
    expect(movedDone(seen)).toBe(done)
    if (!done) expect(reports(seen).at(-1)?.summary).toContain('from: principal.')
  })
}

test('the rerun tool reads the pull request head, not the commit checked out before it', async ($, on) => {
  timers(on)
  const pullRequests = [{ number: 12, state: 'open', draft: false, ci: 'success', headSha: OTHER_HEAD, branch: 'tck-143' }]
  const seen = engine(on, { lines: 10, changed: ['hooks/a.ts'], remoteHead: OTHER_HEAD, remoteBranches: { 'tck-143': OTHER_HEAD } }, true, TWO, net(round2(agent('security', { headSha: OTHER_HEAD })), { pullRequests }))
  await take($, seen)
  const out = await rerun($, 'security')
  expect(out.result).toContain('already reviewed this head (cd34cd3)')
  expect(seen.spawned).toEqual([])
})

for (const [why, given, said] of [
  ['the ticket waits for a person', { needsHuman: { kind: 'decide-finding', note: 'x' } }, 'waits for a person (decide-finding)'],
  ['the round ceiling is used up', {}, 'has used its'],
] as const) {
  test(`the rerun tool starts nothing when ${why}`, async ($, on) => {
    timers(on)
    const rounds = why === 'the round ceiling is used up' ? [1, 2, 3, 4, 5, 6, 7, 8].map(round => ({ type: 'review', round, agents: [agent('security', { failed: true, headSha: `${round}`.repeat(40) })] })) : round2(agent('security', { failed: true }))
    const seen = engine(on, { lines: 10 }, true, TWO, net(rounds))
    await take($, seen)
    Object.assign(ticketOf(seen), given)
    const out = await rerun($, 'security')
    expect(out.result).toContain(said)
    expect(seen.spawned).toEqual([])
    expect(seen.recorded).toEqual([])
  })
}

test('the rerun tool starts nothing after a person stopped stewarding with s', async ($, on) => {
  timers(on)
  const seen = engine(on, { lines: 10 }, true, TWO, net([]))
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  const board = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  await board.press({ key: 'stop-stewarding' })
  await board.unmount()
  const before = seen.spawned.length
  const out = await rerun($, 'security')
  expect(out.result).toContain('was stopped by a person')
  expect(seen.spawned).toHaveLength(before)
})

test('a round left with an unticked check is not reported clean while Tick-it holds the ticket: the report names the hold', async ($, on) => {
  timers(on)
  const seen = engine(on, { lines: 10 }, true, { '.tick-it/skills/principal/SKILL.md': TWO['.tick-it/skills/principal/SKILL.md'] }, { acceptanceItems: true })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  Object.assign(ticketOf(seen), { reviewState: { heldBack: FOREIGN } })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  await $.turn.complete(finishTurn(undefined, 'I could not tick them.'))
  await $.turn.complete(finishTurn('agent-2', 'VERDICT: clean'))
  expect(reports(seen).at(-1)?.status).toBe('stopped')
  expect(reports(seen).at(-1)?.summary).toBe(`Not clean: Tick-it holds TCK-143 back: ${FOREIGN}`)
  expect(seen.toasts.some(t => t.includes('were clean'))).toBe(false)
})

test('a ticket no reviewer applies to is not moved to Done while Tick-it holds it back', async ($, on) => {
  timers(on)
  const seen = engine(on, { lines: 10 }, true, { '.tick-it/skills/migrations/SKILL.md': SKILLS['.tick-it/skills/migrations/SKILL.md'] ?? '' })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  Object.assign(ticketOf(seen), { reviewState: { heldBack: FOREIGN } })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  expect(movedDone(seen)).toBe(false)
  expect(reports(seen).at(-1)?.summary).toContain('Tick-it holds TCK-143 back')
})

test('a rerun stays a rerun through a fix of the pull request alone: a reviewer with an open blocker still keeps it from Done', async ($, on) => {
  timers(on)
  const pr = { number: 12, state: 'open', draft: false, ci: 'failure', behind: false, headSha: HEAD }
  const seen = engine(on, { lines: 10, changed: ['hooks/a.ts'] }, true, TWO, net(round2(agent('principal', { blocking: 1 }), agent('security', { failed: true })), { pullRequests: [pr] }))
  await take($, seen)
  await rerun($, 'security')
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(seen.submitted.at(-1)).toContain('[ci]')
  pr.ci = 'success'
  await $.turn.complete(finishTurn(undefined, 'fixed CI'))
  expect(movedDone(seen)).toBe(false)
  expect(reports(seen).at(-1)?.summary).toContain('from: principal.')
})

test('a report that ends just after Claude moved the ticket to review is still said to be unrecorded', async ($, on) => {
  timers(on)
  const seen = engine(on, { lines: 10 }, true, TWO, { noSession: true })
  await take($, seen, 'In progress')
  await $.tool.call({ tool: 'mcp__plugin_tick-it_tickit__update_ticket', tool_use_id: 'tu-review', repository: 'acme/web-app', key: 'TCK-143', status: 'In review' } as never)
  await $.turn.complete(finishTurn('claudes-own', 'VERDICT: clean'))
  expect(seen.toasts.some(t => t.includes('review of TCK-143') && t.includes('was not recorded'))).toBe(true)
})

test('the rerun tool starts nothing in the turn Claude moved the ticket to review: its end runs every reviewer once', async ($, on) => {
  timers(on)
  const seen = engine(on, { lines: 10 }, true, TWO, net([]))
  await take($, seen, 'In progress')
  await $.tool.call({ tool: 'mcp__plugin_tick-it_tickit__update_ticket', tool_use_id: 'tu-review', repository: 'acme/web-app', key: 'TCK-143', status: 'In review' } as never)
  const out = await rerun($, 'security')
  expect(out.result).toContain('was just moved to review')
  expect(seen.spawned).toEqual([])
  await $.turn.complete(finishTurn(undefined, 'Built.'))
  expect(seen.spawned.map(s => s.description)).toEqual(['tick-it review: principal on TCK-143, round 1', 'tick-it review: security on TCK-143, round 1'])
})

test('after one ticket is finished and another taken, the rerun tool runs the reviewer on the one taken', async ($, on) => {
  timers(on)
  const seen = engine(on, { lines: 10 }, true, TWO, net([]))
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  await $.turn.complete(finishTurn('agent-2', 'VERDICT: clean'))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-151' })
  const ticket = seen.server.find(t => t.key === 'TCK-151')
  if (ticket !== undefined) ticket.status = 'In review'
  const out = await rerun($, 'security')
  expect(out.result).toContain('reviewing TCK-151')
})

test('the turn that asked for the rerun starts no other round when it ends', async ($, on) => {
  timers(on)
  const seen = engine(on, { lines: 10 }, true, TWO, net(round2(agent('principal'), agent('security', { failed: true }))))
  await take($, seen)
  await rerun($, 'security')
  await $.turn.complete(finishTurn(undefined, 'Started it.'))
  expect(seen.spawned.map(x => x.description)).toEqual(['tick-it review: security on TCK-143, round 3'])
})

test('a session that took the held ticket, so has it In progress, runs the reviewer and moves it back to review', async ($, on) => {
  timers(on)
  const seen = engine(on, { lines: 10 }, true, TWO, net(round2(agent('principal'), agent('security', { failed: true }))))
  await take($, seen, 'In progress')
  const out = await rerun($, 'security')
  expect(out.result).toContain('Round 3: security reviewing TCK-143')
  expect(seen.server.find(t => t.key === 'TCK-143')?.status).toBe('In review')
})

test('a rerun stays a rerun when its fix only merges the base and the review carries over', async ($, on) => {
  timers(on)
  const pr: Record<string, unknown> = { number: 12, state: 'open', draft: false, ci: 'success', behind: true, headSha: HEAD }
  const pullRequests = [pr] as unknown as Net['pullRequests']
  const seen = engine(on, { lines: 10, changed: ['hooks/a.ts'] }, true, TWO, net(round2(agent('principal', { blocking: 1 }), agent('security', { failed: true })), { pullRequests, reviewRounds: { XS: 6, S: 6, M: 6, L: 6 } }))
  await take($, seen)
  await rerun($, 'security')
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(seen.submitted.at(-1)).toContain('[base]')
  Object.assign(pr, { behind: false, reviewCarriedOver: true })
  await $.turn.complete(finishTurn(undefined, 'merged the base'))
  // principal is still unmet, so a round starts for it: one that runs reviewers, not the carried-over review, which would leave it unmet again.
  expect(movedDone(seen)).toBe(false)
  expect(seen.spawned.map(x => x.description)).toContain('tick-it review: principal on TCK-143, round 4')
})

test('in the fix round after a rerun no reviewer carries its clean verdict forward', async ($, on) => {
  timers(on)
  const skills = { '.tick-it/skills/api/SKILL.md': '---\nname: api\npaths: api/**\n---\nReview the API.', '.tick-it/skills/security/SKILL.md': TWO['.tick-it/skills/security/SKILL.md'] }
  const diff = { lines: 10, changed: ['api/a.ts'], since: ['README.md'], headNow: OTHER_HEAD as string | undefined }
  const seen = engine(on, diff, true, skills, net([], { reviewRounds: ROUNDS }))
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  await $.turn.complete(finishTurn('agent-2', ''))
  await $.turn.complete(finishTurn('agent-3', ''))
  // A new commit after api's clean run: api/a.ts changed since it.
  diff.headNow = undefined
  await rerun($, 'security')
  await $.turn.complete(finishTurn('agent-4', 'BLOCKING: api/a.ts:1 wrong\nVERDICT: changes'))
  const before = seen.spawned.length
  await $.turn.complete(finishTurn(undefined, 'fixed it'))
  expect(seen.spawned.slice(before).map(x => x.description)).toEqual(['tick-it review: api on TCK-143, round 3', 'tick-it review: security on TCK-143, round 3'])
})

const API_AND_SECURITY = { '.tick-it/skills/api/SKILL.md': '---\nname: api\npaths: api/**\n---\nReview the API.', '.tick-it/skills/security/SKILL.md': TWO['.tick-it/skills/security/SKILL.md'] ?? '' }

/** TCK-143 after a first round (api clean, security gave no verdict) and a rerun of security, whose reviewer is `agent-4`; the fix since changed only README.md, which api's paths do not match. `moved` sets the first round's head and what changed since each reviewer's own. */
type Diff = Parameters<typeof engine>[1]
const rerunAfterRound = async ($: Parameters<Parameters<typeof test>[1]>[0], on: Parameters<typeof engine>[0], extra: Net = {}, moved: { first: string; sinceBy?: Record<string, string[]> } = { first: OTHER_HEAD }) => {
  timers(on)
  const network = net([], { reviewRounds: ROUNDS, ...extra })
  const diff = { lines: 10, changed: ['api/a.ts'], since: ['README.md'], sinceBy: moved.sinceBy, headNow: moved.first as string | undefined }
  const seen = engine(on, diff, true, API_AND_SECURITY, network)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  await $.turn.complete(finishTurn('agent-2', ''))
  await $.turn.complete(finishTurn('agent-3', ''))
  // A new commit after api's clean run: api/a.ts changed since it.
  diff.headNow = undefined
  await rerun($, 'security')
  return { seen, network, diff: diff as Diff }
}
const both = (round: number) => [`tick-it review: api on TCK-143, round ${round}`, `tick-it review: security on TCK-143, round ${round}`]

test('after the mod stops a rerun round, the review of the fix carries no clean verdict forward', async ($, on) => {
  const { seen } = await rerunAfterRound($, on)
  await $.turn.complete(finishTurn('agent-4', ''))
  await $.turn.complete(finishTurn('agent-5', ''))
  expect(reports(seen).at(-1)?.status).toBe('stopped')
  const before = seen.spawned.length
  await $.tool.call({ tool: 'mcp__plugin_tick-it_tickit__update_ticket', tool_use_id: 'tu-review', repository: 'acme/web-app', key: 'TCK-143', status: 'In review' } as never)
  await $.turn.complete(finishTurn(undefined, 'fixed it'))
  expect(seen.spawned.slice(before).map(x => x.description)).toEqual(both(3))
})

test('a round that does not start after a rerun keeps its mark: the next one carries no clean verdict forward', async ($, on) => {
  const { seen, network } = await rerunAfterRound($, on)
  network.sessions = [{ id: 's_another1234', status: 'reviewing', live: true }]
  await $.turn.complete(finishTurn('agent-4', 'BLOCKING: api/a.ts:1 wrong\nVERDICT: changes'))
  const before = seen.spawned.length
  await $.turn.complete(finishTurn(undefined, 'fixed it'))
  expect(seen.spawned).toHaveLength(before)
  network.sessions = []
  const board = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  await board.press({ key: 'review-again' })
  await board.unmount()
  await $.turn.complete(finishTurn(undefined, 'reviewing again'))
  expect(seen.spawned.slice(before).map(x => x.description)).toEqual(both(3))
})

test('a round run again after a restart carries no clean verdict past a commit that reviewer never saw', async ($, on) => {
  const run = (skill: string, round: number, headSha: string) => ({ agentId: `old-${skill}`, ticket: 'TCK-143', epic: 'One-page checkout', round, skill, model: 'none', startedAt: round, status: 'done', durationMs: 1, blocking: 0, headSha, repository: 'acme/web-app' })
  const saved = { claudeSession: 'session-1', repository: 'acme/web-app', current: null, baseCommit: null, reviewNext: null, steward: { ticket: 'TCK-143', round: 3, phase: 'reviewing', maxRounds: 6 } }
  const stored = { tickets: [{ id: 'TCK-143', title: 'Persist checkout step', epic: 'One-page checkout', epicId: 'e-checkout', size: 'M', status: 'In review', acceptance: [] }], reviews: [run('api', 1, OTHER_HEAD), run('security', 2, HEAD)], 'resume-state': saved }
  timers(on)
  const seen = engine(on, { lines: 10, changed: ['api/a.ts'], since: ['README.md'], stored }, true, API_AND_SECURITY)
  seen.server.find(t => t.key === 'TCK-143')!.status = 'In review'
  await start($)
  await $.turn.complete(finishTurn(undefined, 'Carried on.'))
  expect(seen.spawned.map(x => x.description)).toEqual(both(3))
})

test('the rerun tool does not move a taken ticket to review past a failing copies:check', async ($, on) => {
  timers(on)
  const files = { 'package.json': JSON.stringify({ scripts: { 'copies:check': 'node scripts/copies-check.mjs' } }), 'node_modules/.bin/npm': '' }
  const seen = engine(on, { lines: 10, copies: { exitCode: 1, stdout: 'README.md:1: old words', stderr: '' } }, true, { ...TWO, ...files }, net(round2(agent('principal'), agent('security', { failed: true }))))
  await take($, seen, 'In progress')
  const out = await rerun($, 'security')
  expect(out.result).toContain('copies:check')
  expect(seen.server.find(t => t.key === 'TCK-143')?.status).toBe('In progress')
  expect(seen.spawned).toEqual([])
})

test('lost runs count toward the failed-run limit, and a lost reviewer that answers late is said to be unrecorded', async ($, on) => {
  timers(on)
  const seen = engine(on, { lines: 10 }, true, TWO, net([], { reviewRounds: ROUNDS }))
  await take($, seen)
  // Each reviewer is lost once it has started.
  expect((await rerun($, 'security')).result).toContain('reviewing TCK-143')
  seen.unlisted = ['agent-1']
  expect((await rerun($, 'security')).result).toContain('reviewing TCK-143')
  seen.unlisted = ['agent-1', 'agent-2']
  const third = await rerun($, 'security')
  expect(third.result).toContain('has failed on this head')
  expect(seen.spawned).toHaveLength(2)
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(seen.toasts.some(t => t.includes('had already ended'))).toBe(true)
  expect(seen.recorded).toEqual([])
})

test('a second answer from a reviewer whose run was already taken is not recorded again, and Claude is told so', async ($, on) => {
  timers(on)
  const seen = engine(on, { lines: 10 }, true, { '.tick-it/skills/principal/SKILL.md': TWO['.tick-it/skills/principal/SKILL.md'] ?? '' })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  const recorded = seen.recorded.length
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: hooks/a.ts:1 late\nVERDICT: changes'))
  await $.turn.complete(finishTurn(undefined, 'ok'))
  expect(seen.submitted.find(p => p.includes('had already ended')) ?? '').toContain('agent-1')
  expect(seen.recorded).toHaveLength(recorded)
})

test('a review report with no ticket taken is said to be unrecorded, and Claude is told to take it first', async ($, on) => {
  timers(on)
  const seen = engine(on, { lines: 10 }, true, TWO)
  await start($)
  await $.turn.complete(finishTurn('claudes-own', 'VERDICT: clean'))
  expect(seen.toasts.some(t => t.includes('was not recorded'))).toBe(true)
  await $.turn.complete(finishTurn(undefined, 'ok'))
  expect(seen.submitted.find(p => p.includes('was not recorded')) ?? '').toContain('take the ticket')
  expect(seen.recorded).toEqual([])
})

test('a review report in a repository with no review skill and no ticket says nothing', async ($, on) => {
  timers(on)
  const seen = engine(on, { lines: 10 }, true, {})
  await start($)
  await $.turn.complete(finishTurn('claudes-own', 'VERDICT: clean'))
  expect(seen.toasts.some(t => t.includes('not recorded'))).toBe(false)
})

const spend = (costUsd: number) => ({ size: 'XS', runs: 2, costUsd, unpriced: 0, lowerBound: false, budget: 3, remaining: 3 - costUsd, overBudget: costUsd > 3 })
const needs = (seen: Seen) => seen.ticketCalls.filter(c => c.tool === 'set_needs_human').length
/** What get_mod_config serves for a ticket with a $3 review budget. */
const BUDGET = { sizeBudgets: { XS: 11, S: 22, M: 33, L: 44 }, defaultReviewRounds: ROUNDS, maxReviewRounds: 10, briefLines: { memories: 'm', memoryTools: 't', deferredTools: 'd', done: 'x', branch: 'b', addToTicket: ['a'] }, reviewRounds: 6, reviewBudget: 3 }
/** A first round on a commit other than the merge base: since it api's files changed (`api`) or only README.md did, and nothing changed since the rerun's own head. */
const FIRST = 'ef56'.repeat(10)
const since = (api: string) => ({ first: FIRST, sinceBy: { [FIRST]: [api], [HEAD]: [] } })

test('a clean rerun with another reviewer unmet on the head starts a round that covers it, and raises no need', async ($, on) => {
  const { seen } = await rerunAfterRound($, on, { findings: [] }, since('api/a.ts'))
  const before = seen.spawned.length
  const raised = needs(seen)
  await $.turn.complete(finishTurn('agent-4', 'VERDICT: clean'))
  expect(seen.spawned.slice(before).map(x => x.description)).toEqual(['tick-it review: api on TCK-143, round 3'])
  await $.turn.complete(finishTurn('agent-5', 'VERDICT: clean'))
  expect(needs(seen)).toBe(raised)
  expect(reports(seen).at(-1)?.status).toBe('done')
  expect(movedDone(seen)).toBe(true)
})

test('after a clean rerun an unmet reviewer with nothing relevant changed carries its clean verdict forward and is not run again', async ($, on) => {
  const { seen } = await rerunAfterRound($, on, { findings: [] }, since('README.md'))
  const before = seen.spawned.length
  const raised = needs(seen)
  await $.turn.complete(finishTurn('agent-4', 'VERDICT: clean'))
  expect(seen.spawned).toHaveLength(before)
  const carried = seen.recorded.flatMap(r => r.args.runs).filter(r => r.skill === 'api' && r.round === 3)
  expect(carried).toHaveLength(1)
  expect(carried[0]?.notApplicable).toContain('carries forward')
  expect(needs(seen)).toBe(raised)
  expect(movedDone(seen)).toBe(true)
})

test('a clean rerun in the last round of the limit still starts the one round past it', async ($, on) => {
  const { seen } = await rerunAfterRound($, on, { findings: [], reviewRounds: { XS: 2, S: 2, M: 2, L: 2 } }, since('api/a.ts'))
  await $.turn.complete(finishTurn('agent-4', 'VERDICT: clean'))
  expect(seen.spawned.at(-1)?.description).toBe('tick-it review: api on TCK-143, round 3')
})

for (const [why, extra, then] of [
  ['past the round limit', { reviewRounds: { XS: 1, S: 1, M: 1, L: 1 } }, {}],
  ['at the review budget', { modConfig: BUDGET }, { reviewSpend: spend(3) }],
  ['with no budget left for another round', { modConfig: BUDGET }, { reviewSpend: spend(2.5) }],
] as const) {
  test(`a clean rerun ${why} starts no round for the unmet reviewer: the steward stops and names it`, async ($, on) => {
    const { seen, network } = await rerunAfterRound($, on, { findings: [], reviewBudgets: { XS: 3, S: 3, M: 3, L: 3 }, ...extra }, since('api/a.ts'))
    const before = seen.spawned.length
    Object.assign(network, then)
    await $.turn.complete(finishTurn('agent-4', 'VERDICT: clean'))
    expect(seen.spawned).toHaveLength(before)
    expect(movedDone(seen)).toBe(false)
    expect(reports(seen).at(-1)?.status).toBe('stopped')
    expect(reports(seen).at(-1)?.summary).toContain('only security ran again on TCK-143')
    expect(reports(seen).at(-1)?.summary).toContain('from: api.')
  })
}

test('a clean rerun with every other reviewer already clean on the head finishes with no further round', async ($, on) => {
  timers(on)
  const seen = engine(on, { lines: 10 }, true, TWO, net(round2(agent('principal'), agent('security', { failed: true })), { findings: [], reviewRounds: ROUNDS }))
  await take($, seen)
  await rerun($, 'security')
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(seen.spawned.map(x => x.description)).toEqual(['tick-it review: security on TCK-143, round 3'])
  expect(movedDone(seen)).toBe(true)
  expect(needs(seen)).toBe(0)
})

test('after a clean rerun a reviewer whose clean run of the head is only in Tick-it is carried, not run again', async ($, on) => {
  timers(on)
  const skills = { ...TWO, '.tick-it/skills/api/SKILL.md': API_AND_SECURITY['.tick-it/skills/api/SKILL.md'] }
  const seen = engine(on, { lines: 10, changed: ['api/a.ts'], since: [] }, true, skills, net(round2(agent('principal'), agent('api', { headSha: OTHER_HEAD }), agent('security', { failed: true })), { findings: [], reviewRounds: ROUNDS }))
  await take($, seen)
  await rerun($, 'security')
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(seen.spawned.map(x => x.description)).toEqual(['tick-it review: security on TCK-143, round 3', 'tick-it review: api on TCK-143, round 4'])
  const carried = seen.recorded.flatMap(r => r.args.runs).filter(r => r.skill === 'principal' && r.round === 4)
  expect(carried[0]?.notApplicable).toContain('Clean on this head')
})

test('a follow-up round that cannot start stops for a person, as one with no room does', async ($, on) => {
  const { seen, network } = await rerunAfterRound($, on, { findings: [] }, since('api/a.ts'))
  network.sessions = [{ id: 's_another1234', status: 'reviewing', live: true }]
  const raised = needs(seen)
  const before = seen.spawned.length
  await $.turn.complete(finishTurn('agent-4', 'VERDICT: clean'))
  expect(seen.spawned).toHaveLength(before)
  expect(needs(seen)).toBe(raised + 1)
  expect(reports(seen).at(-1)?.status).toBe('stopped')
  expect(reports(seen).at(-1)?.summary).toContain('from: api.')
  expect(reports(seen).at(-1)?.summary).toContain('s_another1234')
})

// Where a follow-up round's start can still be when the person presses s: looking for another session, having found one, and past it with a reviewer about to be refused.
for (const [when, arrange] of [
  ['while another session is looked for', (network: Net, _diff: Diff, _seen: Seen, press: () => Promise<unknown>) => void (network.during = tool => (tool === 'list_sessions' ? press() : undefined))],
  ['as another session is found reviewing', (network: Net, _diff: Diff, _seen: Seen, press: () => Promise<unknown>) => {
    network.sessions = [{ id: 's_another1234', status: 'reviewing', live: true }]
    network.during = tool => (tool === 'list_sessions' ? press() : undefined)
  }],
  ['as the reviewers are started and refused', (network: Net, diff: Diff, seen: Seen, press: () => Promise<unknown>) => {
    const from = seen.ticketCalls.length
    let pressed = false
    diff.refuse = () => 'no room'
    network.during = tool => {
      if (pressed || tool === 'list_sessions' || !seen.ticketCalls.slice(from).some(c => c.tool === 'list_sessions')) return undefined
      pressed = true
      return press()
    }
  }],
] as const) {
  test(`a person's stop pressed ${when} in the follow-up round stays theirs`, async ($, on) => {
    const { seen, network, diff } = await rerunAfterRound($, on, { findings: [] }, since('api/a.ts'))
    const ui = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
    let pressed: Promise<unknown> | undefined
    arrange(network, diff, seen, () => (pressed ??= ui.press({ key: 'stop-stewarding' })))
    const before = seen.spawned.length
    const noClean = () => seen.ticketCalls.filter(c => c.tool === 'set_needs_human' && c.args.kind === 'no-clean-round').length
    const raised = noClean()
    await $.turn.complete(finishTurn('agent-4', 'VERDICT: clean'))
    await pressed
    expect(pressed).toBeDefined()
    expect(seen.spawned).toHaveLength(before)
    expect(noClean()).toBe(raised)
    expect(seen.toasts.filter(x => x.includes('Not clean'))).toHaveLength(0)
    expect(reports(seen).at(-1)?.summary).toContain('Stopped after round')
    expect(movedDone(seen)).toBe(false)
  })
}

test("a person's stop pressed after the rerun settles and before the follow-up round starts stays theirs", async ($, on) => {
  let press: (() => Promise<unknown>) | undefined
  let audit: (() => boolean) | undefined
  // The decision to start the follow-up round is logged before the round starts: the press lands once that entry is written.
  on('env.get', async (_$, e) => {
    if (press !== undefined && e.name === 'TICK_IT_LOG_FILE' && audit?.()) {
      const now = press
      press = undefined
      await now()
    }
    return { value: e.name === 'HOME' ? '/home/me' : undefined }
  })
  const { seen } = await rerunAfterRound($, on, { findings: [] }, since('api/a.ts'))
  const ui = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  audit = () => [...seen.audit.files.values()].some(f => f.text.includes('others-unreviewed'))
  press = () => ui.press({ key: 'stop-stewarding' })
  const before = seen.spawned.length
  const recorded = seen.recorded.length
  const noClean = () => seen.ticketCalls.filter(c => c.tool === 'set_needs_human' && c.args.kind === 'no-clean-round').length
  const raised = noClean()
  await $.turn.complete(finishTurn('agent-4', 'VERDICT: clean'))
  expect(press).toBeUndefined()
  expect(seen.spawned).toHaveLength(before)
  expect(seen.recorded.slice(recorded).flatMap(r => r.args.runs).filter(r => r.round === 3)).toHaveLength(0)
  expect(noClean()).toBe(raised)
  expect(reports(seen).at(-1)?.summary).toContain('Stopped after round')
  expect(movedDone(seen)).toBe(false)
})
