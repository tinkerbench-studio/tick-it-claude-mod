// The shell outside the ticket's checkout (TCK-148): the review reads the ticket's repository, or does not start.
import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { engine, finishTurn, start, STARTED, typed, reports, RUN, PANE } from './helpers'
import type { Net, Seen, Workspace } from './helpers'

const WEB = '/work/web-app'
const OTHER = '/work/other'
const WEB_HEAD = 'aa11'.repeat(10)
const SETTLED_HEAD = 'ab12'.repeat(10)
const OTHER_HEAD = 'bb22'.repeat(10)
const SKILL = '---\nname: principal\npaths: app/**\n---\nCheck the tests prove each decision.'

/** Two checkouts under /work, which is in no repository; /tmp/elsewhere holds nothing. */
const world = (on: On, over: { skills?: boolean; stored?: Record<string, unknown>; net?: Net; since?: string[] } = {}) => {
  const shell: Workspace = {
    cwd: '/work',
    root: '/work',
    checkouts: {
      [WEB]: { origin: 'git@github.com:acme/web-app.git\n', head: WEB_HEAD, changed: ['app/cards.ts'], skills: over.skills === false ? {} : { '.tick-it/skills/principal/SKILL.md': SKILL } },
      [OTHER]: { origin: 'git@github.com:acme/other.git\n', head: OTHER_HEAD, changed: ['docs/notes.md'], skills: { '.tick-it/skills/wrong/SKILL.md': '---\nname: wrong\n---\nAnother repository.' } },
    },
  }
  const seen = engine(on, { lines: 4, changed: ['app/cards.ts'], stored: over.stored, since: over.since, alsoServes: 'acme/other', workspace: shell }, true, {}, over.net)
  return { seen, shell }
}

type Engine$ = Parameters<typeof start>[0] & Parameters<Parameters<typeof test>[1]>[0]

/** A session Tick-it started for TCK-151, with the shell where `cwd` says. */
const taken = async ($: Engine$, w: ReturnType<typeof world>, cwd: string) => {
  w.shell.cwd = cwd
  await start($)
  await $.prompt.submit(typed(STARTED))
}
/** Ends the one reviewer's turn, and gives the commit its recorded run names. */
const reviewedHead = async ($: Engine$, seen: Seen) => {
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  return seen.recorded.flatMap(c => c.args.runs).find(r => r.kind === undefined || r.kind === 'review')?.headSha
}
const moveToReview = ($: Engine$) => $.tool.call({ tool: 'mcp__plugin_tick-it_tickit__update_ticket', tool_use_id: 'tu-1', repository: 'acme/web-app', key: 'TCK-151', status: 'In review' } as never) as Promise<{ deny?: string; context?: string[] }>
const ticket = (seen: Seen) => seen.server.find(t => t.key === 'TCK-151')
const movedTo = (seen: Seen) => seen.ticketCalls.filter(c => c.tool === 'update_ticket').map(c => c.args.status)
const descriptions = (seen: Seen) => seen.spawned.map(a => a.description)
const ROUND_ONE = ['tick-it review: principal on TCK-151, round 1']

test('with the shell above the checkout, in no repository, a round starts with the checkout’s review skills', async ($, on) => {
  const w = world(on)
  await taken($, w, '/work')
  await moveToReview($)
  await $.turn.complete(finishTurn(undefined, 'Built it.'))
  expect(descriptions(w.seen)).toEqual(ROUND_ONE)
  expect(w.seen.spawned.map(a => a.cwd)).toEqual([WEB])
  expect(movedTo(w.seen)).toEqual(['In progress', 'In review'])
  expect(await reviewedHead($, w.seen)).toBe(WEB_HEAD)
})

test('with the shell in another repository’s checkout, the round reads the skills, changed files and head from the ticket’s', async ($, on) => {
  const w = world(on)
  await taken($, w, WEB)
  w.shell.cwd = OTHER
  await moveToReview($)
  await $.turn.complete(finishTurn(undefined, 'Built it.'))
  // principal reviews app/**, which only the ticket's checkout changed; the other repository's skill never runs.
  expect(descriptions(w.seen)).toEqual(ROUND_ONE)
  expect(w.seen.spawned.map(a => a.cwd)).toEqual([WEB])
  expect(await reviewedHead($, w.seen)).toBe(WEB_HEAD)
  expect(w.seen.ticketCalls.filter(c => c.tool === 'list_pull_requests').every(c => c.args.repository === 'acme/web-app')).toBe(true)
})

test('with no checkout to be found, Claude’s move to In review is refused with why and what to do', async ($, on) => {
  const w = world(on)
  await taken($, w, WEB)
  w.shell.cwd = '/tmp/elsewhere'
  const moved = await moveToReview($)
  expect(moved.deny).toContain('TCK-151 is still yours and was not moved to In review: no checkout of acme/web-app was found from /tmp/elsewhere. Change into its checkout, or clone it')
  await $.turn.complete(finishTurn(undefined, 'Built it.'))
  expect(w.seen.spawned).toEqual([])
  expect(ticket(w.seen)?.status).toBe('In progress')
  expect(movedTo(w.seen)).toEqual(['In progress'])
})

test('a checkout gone by the turn’s end starts no round and is not Done; the round starts once it is found', async ($, on) => {
  const w = world(on)
  await taken($, w, WEB)
  await moveToReview($)
  w.shell.cwd = '/tmp/elsewhere'
  await $.turn.complete(finishTurn(undefined, 'Built it.'))
  expect(w.seen.spawned).toEqual([])
  expect(ticket(w.seen)?.status).toBe('In review')
  expect(movedTo(w.seen)).toEqual(['In progress', 'In review'])
  const told = w.seen.submitted.filter(p => p.includes('No review started for TCK-151'))
  expect(told).toHaveLength(1)
  expect(told[0]).toContain('no checkout of acme/web-app was found from /tmp/elsewhere. Change into its checkout')
  expect(told[0]).toContain('set_needs_human')
  // A turn that ends with it still missing says no more and starts nothing.
  await $.turn.complete(finishTurn(undefined, 'Looking.'))
  expect(w.seen.submitted.filter(p => p.includes('No review started'))).toHaveLength(1)
  expect(w.seen.spawned).toEqual([])
  w.shell.cwd = '/work'
  await $.turn.complete(finishTurn(undefined, 'Changed folder.'))
  expect(descriptions(w.seen)).toEqual(ROUND_ONE)
  expect(w.seen.spawned.map(a => a.cwd)).toEqual([WEB])
})

test('/tick-it done with no checkout hands Claude the reason, and moves nothing', async ($, on) => {
  const w = world(on)
  await taken($, w, WEB)
  w.shell.cwd = '/tmp/elsewhere'
  const answer = (await $.command.run({ command: 'tick-it', args: 'done', ...RUN })) as { text: string; context?: string[] }
  expect(answer.context?.join(' ')).toContain('no checkout of acme/web-app was found')
  expect(movedTo(w.seen)).toEqual(['In progress'])
  expect(w.seen.spawned).toEqual([])
})

const RESUMED = { 'started-session': { id: 's_abc12345', repository: 'acme/web-app', ticket: 'TCK-151', status: 'working', reportedAt: 0, claudeSession: 'session-1' } }
const agentReports = (seen: Seen) => seen.ticketCalls.filter(c => c.tool === 'report_review_agents').map(c => c.args)

test('with no checkout of the session’s repository, no review agents are reported', async ($, on) => {
  const w = world(on, { stored: RESUMED })
  w.shell.cwd = '/tmp/elsewhere'
  await start($)
  expect(agentReports(w.seen)).toEqual([])
})

test('from above the checkout, the review agents reported are the checkout’s', async ($, on) => {
  const w = world(on, { stored: RESUMED })
  await start($)
  expect(agentReports(w.seen)).toMatchObject([{ repository: 'acme/web-app', agents: [{ skill: 'principal' }] }])
})

test('a session with no origin reports the checkout’s review agents once it has taken its ticket', async ($, on) => {
  const w = world(on)
  await start($)
  // Above the checkouts and with no ticket, session.start has no repository to report for (TCK-153).
  expect(agentReports(w.seen)).toEqual([])
  await $.prompt.submit(typed(STARTED))
  expect(movedTo(w.seen)).toEqual(['In progress'])
  expect(agentReports(w.seen)).toMatchObject([{ repository: 'acme/web-app', agents: [{ skill: 'principal' }] }])
})

test('a session with no origin that continues a ticket reports the checkout’s review agents too', async ($, on) => {
  const w = world(on)
  await start($)
  await $.prompt.submit(typed('Tick-it session s_abc12345: continue TCK-151 in acme/web-app.'))
  expect(movedTo(w.seen)).toEqual([])
  expect(agentReports(w.seen)).toMatchObject([{ repository: 'acme/web-app', agents: [{ skill: 'principal' }] }])
})

test('with no checkout to be found after the take, no review agents are reported', async ($, on) => {
  const w = world(on)
  await taken($, w, '/tmp/elsewhere')
  expect(ticket(w.seen)?.status).toBe('In progress')
  expect(agentReports(w.seen)).toEqual([])
})

test('a take from inside the checkout sends the review agents only once, at session.start', async ($, on) => {
  const w = world(on)
  await taken($, w, WEB)
  expect(movedTo(w.seen)).toEqual(['In progress'])
  expect(agentReports(w.seen)).toHaveLength(1)
})

test('a checkout found with no review skills goes to Done without review, as before', async ($, on) => {
  const w = world(on, { skills: false })
  await taken($, w, '/work')
  await moveToReview($)
  await $.turn.complete(finishTurn(undefined, 'Built it.'))
  expect(w.seen.spawned).toEqual([])
  expect(ticket(w.seen)?.status).toBe('Done')
  expect(w.seen.submitted.filter(p => p.includes('No review started'))).toEqual([])
  expect(reports(w.seen).some(r => String(r.summary).includes('No review skills in .tick-it/skills.'))).toBe(true)
})

test('after the ticket is given back, the folder the shell is in names the repository again', async ($, on) => {
  const w = world(on)
  await taken($, w, WEB)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'drop' })
  w.shell.cwd = OTHER
  const before = w.seen.ticketCalls.length
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-147' })
  expect(w.seen.ticketCalls.slice(before).find(c => c.tool === 'get_ticket')?.args.repository).toBe('acme/other')
})

test('an untracked file is read in the checkout, so what it holds still picks the reviewers', async ($, on) => {
  const w = world(on)
  const web = w.shell.checkouts[WEB]!
  web.skills['.tick-it/skills/keys/SKILL.md'] = '---\nname: keys\nsizes: L\nchanges: secrets\n---\nLook at keys.'
  web.untracked = { 'app/new.ts': 'const apiKey = read()' }
  await taken($, w, '/work')
  await moveToReview($)
  await $.turn.complete(finishTurn(undefined, 'Built it.'))
  expect(descriptions(w.seen)).toContain('tick-it review: keys on TCK-151, round 1')
})

test('a take that fails from another repository leaves the waiting review in the ticket’s', async ($, on) => {
  const w = world(on)
  await taken($, w, WEB)
  await moveToReview($)
  w.shell.cwd = OTHER
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-999' })
  await $.turn.complete(finishTurn(undefined, 'Built it.'))
  expect(descriptions(w.seen)).toEqual(ROUND_ONE)
  expect(w.seen.spawned.map(a => a.cwd)).toEqual([WEB])
})

const LOCAL = '/tmp/scratch'
const scratch = (w: ReturnType<typeof world>): void => {
  w.shell.checkouts[LOCAL] = { origin: '', head: OTHER_HEAD, changed: ['app/x.ts'], skills: {} }
}

test('a repository with no origin does not stand for a ticket taken in a checkout', async ($, on) => {
  const w = world(on)
  scratch(w)
  await taken($, w, WEB)
  w.shell.cwd = LOCAL
  const moved = await moveToReview($)
  expect(moved.deny).toContain('was not moved to In review: no checkout of acme/web-app was found from /tmp/scratch.')
  await $.turn.complete(finishTurn(undefined, 'Built it.'))
  expect(w.seen.spawned).toEqual([])
  expect(movedTo(w.seen)).toEqual(['In progress'])
})

test('a ticket taken in a repository with no origin is still read there when the shell moves', async ($, on) => {
  const w = world(on)
  scratch(w)
  w.shell.checkouts[LOCAL]!.skills = { '.tick-it/skills/principal/SKILL.md': SKILL }
  delete w.shell.checkouts[WEB]
  await taken($, w, LOCAL)
  w.shell.cwd = '/tmp/elsewhere'
  await moveToReview($)
  await $.turn.complete(finishTurn(undefined, 'Built it.'))
  expect(w.seen.spawned.map(a => a.cwd)).toEqual([LOCAL])
})

test('the stop button ends a round waiting for its checkout', async ($, on) => {
  const w = world(on)
  await taken($, w, WEB)
  await moveToReview($)
  w.shell.cwd = '/tmp/elsewhere'
  await $.turn.complete(finishTurn(undefined, 'Built it.'))
  const ui = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  await ui.press({ key: 'stop-stewarding' })
  w.shell.cwd = WEB
  await $.turn.complete(finishTurn(undefined, 'Changed folder.'))
  expect(w.seen.spawned).toEqual([])
})

test('a finished ticket’s repository does not come back when another ticket is stewarded', async ($, on) => {
  const w = world(on)
  await taken($, w, WEB)
  await moveToReview($)
  await $.turn.complete(finishTurn(undefined, 'Built it.'))
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  w.shell.cwd = OTHER
  await $.command.run({ ...RUN, command: 'tick-it', args: 'steward TCK-147' })
  const second = w.seen.spawned.slice(1)
  expect(second.map(a => a.description)).toEqual(['tick-it review: wrong on TCK-147, round 1'])
  expect(second.map(a => a.cwd)).not.toContain(WEB)
})

test('a second take from a repository with no origin does not let that folder stand for the ticket’s repository', async ($, on) => {
  const w = world(on)
  scratch(w)
  await taken($, w, WEB)
  w.shell.cwd = LOCAL
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-147' })
  const before = w.seen.ticketCalls.length
  const answer = (await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })) as { text: string }
  expect(answer.text).toContain('was not moved to In review: no checkout of acme/web-app was found from /tmp/scratch.')
  expect(w.seen.ticketCalls.slice(before).filter(c => c.tool === 'update_ticket')).toEqual([])
  expect(w.seen.spawned).toEqual([])
})

test('a reviewer that gave no verdict is not run again once no checkout can be found', async ($, on) => {
  const w = world(on)
  await taken($, w, WEB)
  await moveToReview($)
  await $.turn.complete(finishTurn(undefined, 'Built it.'))
  w.shell.cwd = '/tmp/elsewhere'
  await $.turn.complete(finishTurn('agent-1', 'I could not tell.'))
  expect(descriptions(w.seen)).toEqual(ROUND_ONE)
  expect(ticket(w.seen)?.status).toBe('In review')
})

test('a fix round that waited for its checkout still runs only the reviewers with work left', async ($, on) => {
  const w = world(on, { since: [] })
  // The head the fake answers "nothing changed since" for.
  w.shell.checkouts[WEB]!.head = SETTLED_HEAD
  w.shell.checkouts[WEB]!.skills['.tick-it/skills/second/SKILL.md'] = '---\nname: second\npaths: docs/**, app/**\n---\nLook again.'
  await taken($, w, WEB)
  await moveToReview($)
  await $.turn.complete(finishTurn(undefined, 'Built it.'))
  const spawned = (name: string) => w.seen.spawned.find(a => a.description.includes(`: ${name} on`))!.agentId
  await $.turn.complete(finishTurn(spawned('principal'), 'BLOCKING: app/cards.ts:1 wrong\nVERDICT: changes'))
  await $.turn.complete(finishTurn(spawned('second'), 'VERDICT: clean'))
  w.shell.cwd = '/tmp/elsewhere'
  await $.turn.complete(finishTurn(undefined, 'Fixed it.'))
  expect(w.seen.spawned).toHaveLength(2)
  w.shell.cwd = WEB
  await $.turn.complete(finishTurn(undefined, 'Changed folder.'))
  expect(descriptions(w.seen).slice(2)).toEqual(['tick-it review: principal on TCK-151, round 2'])
})

test('a pull-request-only fix that waited for its checkout still starts no reviewer', async ($, on) => {
  const failing = [{ number: 12, state: 'open', draft: false, ci: 'failure', behind: false, headSha: WEB_HEAD }]
  const modConfig = { sizeBudgets: { XS: 1, S: 1, M: 1, L: 1 }, defaultReviewRounds: { XS: 2, S: 3, M: 5, L: 6 }, maxReviewRounds: 10, reviewRounds: 3, reviewBudget: 1, briefLines: { memories: 'm', memoryTools: 't', deferredTools: 'd', done: 'x', branch: 'b', addToTicket: ['a'] } }
  const net: Net = { modConfig, reviewBudgets: { XS: 1, S: 1, M: 1, L: 1 }, pullRequests: failing, reviewSpend: { size: 'XS', runs: 1, costUsd: 0.97, unpriced: 0, lowerBound: false, budget: 1, remaining: 0.03, overBudget: false } }
  const w = world(on, { net })
  await taken($, w, WEB)
  await moveToReview($)
  await $.turn.complete(finishTurn(undefined, 'Built it.'))
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  w.shell.cwd = '/tmp/elsewhere'
  await $.turn.complete(finishTurn(undefined, 'Fixed CI.'))
  net.pullRequests = [{ ...failing[0]!, ci: 'success' }]
  w.shell.cwd = WEB
  await $.turn.complete(finishTurn(undefined, 'Changed folder.'))
  expect(descriptions(w.seen)).toEqual(ROUND_ONE)
})

/** TCK-151 reviewed in web-app and stopped with the stop button, the shell then in the other repository. */
const stoppedThenElsewhere = async ($: Engine$, w: ReturnType<typeof world>) => {
  await taken($, w, WEB)
  await moveToReview($)
  await $.turn.complete(finishTurn(undefined, 'Built it.'))
  const ui = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  await ui.press({ key: 'stop-stewarding' })
  w.shell.cwd = OTHER
}

test('drop lets go of a ticket whose review was stopped', async ($, on) => {
  const w = world(on)
  await stoppedThenElsewhere($, w)
  const answer = (await $.command.run({ ...RUN, command: 'tick-it', args: 'drop' })) as { text: string }
  expect(answer.text).toContain('Let go of TCK-151')
  const before = w.seen.ticketCalls.length
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-147' })
  expect(w.seen.ticketCalls.slice(before).find(c => c.tool === 'get_ticket')?.args.repository).toBe('acme/other')
})

test('drop leaves a running review its repository', async ($, on) => {
  const w = world(on)
  await taken($, w, WEB)
  await moveToReview($)
  await $.turn.complete(finishTurn(undefined, 'Built it.'))
  w.shell.cwd = OTHER
  const answer = (await $.command.run({ ...RUN, command: 'tick-it', args: 'drop' })) as { text: string }
  expect(answer.text).toContain('TCK-151 is being reviewed')
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(reports(w.seen).every(r => r.repository === 'acme/web-app')).toBe(true)
})

test('after a stopped review, Claude’s take in the shell’s repository is handled by the mod', async ($, on) => {
  const w = world(on)
  await stoppedThenElsewhere($, w)
  const took = (await $.tool.call({ tool: 'mcp__plugin_tick-it_tickit__update_ticket', tool_use_id: 'tu-2', repository: 'acme/other', key: 'TCK-147', status: 'In progress', assignee: 'me' } as never)) as { context?: string[] }
  expect(took.context?.join(' ')).toContain('TCK-147 is yours')
})

test('steward of another ticket from another checkout runs wholly in that repository', async ($, on) => {
  const w = world(on)
  await stoppedThenElsewhere($, w)
  const before = w.seen.ticketCalls.length
  await $.command.run({ ...RUN, command: 'tick-it', args: 'steward TCK-147' })
  const calls = w.seen.ticketCalls.slice(before)
  expect(calls.filter(c => c.tool === 'update_ticket').map(c => c.args.repository)).toEqual(['acme/other'])
  expect(calls.filter(c => c.args.repository === 'acme/web-app')).toEqual([])
})

test('steward of a ticket that cannot be read keeps the stopped review’s repository', async ($, on) => {
  const w = world(on)
  await stoppedThenElsewhere($, w)
  const answer = (await $.command.run({ ...RUN, command: 'tick-it', args: 'steward TCK-999' })) as { text: string }
  expect(answer.text).toContain('Could not read TCK-999')
  const dropped = (await $.command.run({ ...RUN, command: 'tick-it', args: 'drop' })) as { text: string }
  expect(dropped.text).toContain('Let go of TCK-151')
})

for (const status of ['Ready', 'Done']) {
  test(`a session’s ticket found ${status} at the turn’s end no longer holds its repository`, async ($, on) => {
    const w = world(on)
    await taken($, w, WEB)
    ticket(w.seen)!.status = status
    await $.turn.complete(finishTurn(undefined, 'Gave it back.'))
    w.shell.cwd = OTHER
    const before = w.seen.ticketCalls.length
    await $.command.run({ ...RUN, command: 'tick-it', args: 'add XS Follow up' })
    expect(w.seen.ticketCalls.slice(before).find(c => c.tool === 'create_ticket')?.args.repository).toBe('acme/other')
  })
}

test('a question stays open when the shell moves to another checkout between turns', async ($, on) => {
  const w = world(on)
  await taken($, w, WEB)
  await $.tool.call({ tool: 'mcp__plugin_tick-it_tickit__ask_question', tool_use_id: 'tu-q', repository: 'acme/web-app', key: 'TCK-151', session: 's_abc12345', text: 'Which store?', choices: ['D1', 'KV'] } as never)
  await $.turn.complete(finishTurn(undefined, 'Asked.'))
  w.shell.cwd = OTHER
  w.seen.advance(60_000)
  await $.turn.complete(finishTurn(undefined, 'Looked around.'))
  expect(reports(w.seen).map(r => r.status)).toEqual(['working', 'done'])
})

test('Claude’s take of the held repository’s ticket from another checkout stays in the held one', async ($, on) => {
  const w = world(on)
  await taken($, w, WEB)
  await moveToReview($)
  w.shell.cwd = OTHER
  const before = w.seen.ticketCalls.length
  await $.tool.call({ tool: 'mcp__plugin_tick-it_tickit__update_ticket', tool_use_id: 'tu-2', repository: 'acme/web-app', key: 'TCK-151', status: 'In progress', assignee: 'me' } as never)
  const calls = w.seen.ticketCalls.slice(before)
  expect(calls.map(c => c.tool)).toContain('get_ticket')
  expect(calls.map(c => c.args.repository).filter(r => r !== 'acme/web-app')).toEqual([])
})

test('a take from a board row listed from the held repository stays in it when the shell has moved', async ($, on) => {
  const w = world(on)
  await taken($, w, WEB)
  await moveToReview($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'board' })
  w.shell.cwd = OTHER
  const ui = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  const before = w.seen.ticketCalls.length
  await ui.press({ key: 'TCK-151' })
  const calls = w.seen.ticketCalls.slice(before)
  expect(calls.map(c => c.tool)).toContain('get_ticket')
  expect(calls.map(c => c.args.repository).filter(r => r !== 'acme/web-app')).toEqual([])
})

test('a row of the board cached before a restart is taken from the repository it was listed from', async ($, on) => {
  const stored = {
    tickets: [{ id: 'TCK-151', title: 'Cached row', epic: null, size: 'XS', status: 'In review', acceptance: [], assignee: null }],
    'tickets-repository': 'acme/web-app',
    'resume-state': { claudeSession: 'session-1', repository: 'acme/web-app', current: null, baseCommit: null, takenOnDefault: false, steward: null, reviewNext: 'TCK-151' },
  }
  // Tick-it cannot list at the restart, so the rows shown are the cached ones.
  const w = world(on, { stored, net: { listFails: true } })
  w.shell.cwd = WEB
  await start($)
  w.shell.cwd = OTHER
  const ui = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  const before = w.seen.ticketCalls.length
  await ui.press({ key: 'TCK-151' })
  const calls = w.seen.ticketCalls.slice(before)
  expect(calls.map(c => c.tool)).toContain('get_ticket')
  expect(calls.map(c => c.args.repository).filter(r => r !== 'acme/web-app')).toEqual([])
})

/** A session with no ticket taken, the board read in web-app and TCK-151 stewarded there. */
const stewarded = async ($: Engine$, w: ReturnType<typeof world>) => {
  w.shell.cwd = WEB
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'board' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'steward TCK-151' })
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: app/cards.ts:1 wrong\nVERDICT: changes'))
}

for (const [where, cwd] of [['another repository’s checkout', OTHER], ['a folder above the checkouts', '/work']] as const) {
  test(`a ticket stewarded without being taken keeps its repository when the shell moves to ${where}`, async ($, on) => {
    const w = world(on)
    await stewarded($, w)
    w.shell.cwd = cwd
    await $.turn.complete(finishTurn(undefined, 'Fixed it.'))
    expect(descriptions(w.seen)).toEqual([...ROUND_ONE, 'tick-it review: principal on TCK-151, round 2'])
    expect(w.seen.spawned.map(a => a.cwd)).toEqual([undefined, WEB])
  })
}

test('giving back the ticket in hand leaves another ticket’s stewarding its repository', async ($, on) => {
  const w = world(on)
  await taken($, w, WEB)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'board' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'steward TCK-147' })
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: app/cards.ts:1 wrong\nVERDICT: changes'))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'drop' })
  w.shell.cwd = OTHER
  await $.turn.complete(finishTurn(undefined, 'Fixed it.'))
  expect(w.seen.spawned.map(a => a.cwd)).toEqual([undefined, WEB])
})

test('the rerun tool with no checkout to be found starts nothing and says why', async ($, on) => {
  const w = world(on)
  await taken($, w, WEB)
  w.shell.cwd = '/tmp/elsewhere'
  const out = (await $.tool.call({ tool: 'mcp__tick-it__rerun_reviewer', tool_use_id: 'tu-rerun', skill: 'principal' } as never)) as { result?: string }
  expect(out.result).toContain('Not started: no checkout of acme/web-app was found from /tmp/elsewhere')
  expect(descriptions(w.seen)).toEqual([])
  expect(w.seen.recorded).toEqual([])
})
