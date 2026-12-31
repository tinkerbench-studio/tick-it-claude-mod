import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { LIMITS } from '../hooks/limits'
import { BREAKDOWN_SUGGESTION } from '../hooks/state'
import { PANE, RUN, SKILLS, STARTED, engine, finishTurn, reports, start, typed } from './helpers'
import type { Net, Seen } from './helpers'

// TCM-220: every kind of review stop, one table. A breakdown suggestion queued before the stop, and any fix prompt, is never submitted after it.
// A breakdown suggestion only reaches the mod in the answer of a report_session call, so a run without a Tick-it session has none to queue: it asserts the
// fix prompts, and a `sessionOnly` row says why its stop cannot happen without a session at all.
type Ctx = Parameters<Parameters<typeof test>[1]>[0]
type Diff = Parameters<typeof engine>[1]
type Pr = { number: number; state: string; draft: boolean; ci: string | null; behind: boolean; headSha: string; checks?: unknown[] }

const SUGGESTION = `${BREAKDOWN_SUGGESTION}TCK-143 down: its last 3 review rounds in a row each ended with blocking findings. Do not start another fix round.`
const UNSEEN = 'head 1234567 is one no review has seen. Run the review skills on it and record the round with record_runs.'
const BEHIND = 'Tick-it refused the done report: the open pull request conflicts with main or is behind it. Nothing was written.'
const HEAD = 'ab12'.repeat(10)
const PRINCIPAL = { '.tick-it/skills/principal/SKILL.md': SKILLS['.tick-it/skills/principal/SKILL.md'] ?? '' }
const TWO = { ...PRINCIPAL, '.tick-it/skills/security/SKILL.md': SKILLS['.tick-it/skills/security/SKILL.md'] ?? '' }
const TESTS = { '.tick-it/skills/tests/SKILL.md': '---\nname: tests\ndescription: Runs the checks\nmodel: claude-sonnet-5-5\n---\nRead the CI result.' }
const spent = (budget: number, cost: number) => ({ size: 'XS', runs: 2, costUsd: cost, unpriced: 0, lowerBound: false, budget, remaining: budget - cost, overBudget: false })
const served = (reviewBudget: number) => ({ sizeBudgets: { XS: 11, S: 22, M: 33, L: 44 }, defaultReviewRounds: { XS: 2, S: 3, M: 5, L: 6 }, maxReviewRounds: 10, reviewRounds: 3, reviewBudget, briefLines: { memories: 'm', memoryTools: 't', deferredTools: 'd', done: 'x', branch: 'b', addToTicket: ['a'] } })

/** A prompt that asks Claude to fix a round's findings. */
const isFixPrompt = (text: string) => /Fix each|found \d+ blocking finding/.test(text)

type World = { seen: Seen; net: Net; diff: Diff; pr: Pr; session: boolean; pass: () => Promise<void>; press: (key: string) => Promise<boolean> }
type Setup = { skills?: Record<string, string>; net?: Net; pr?: Partial<Pr>; diff?: Partial<Diff>; before?: (world: World) => void; started?: boolean }

/** TCK-143 taken, in a session Tick-it started or in a person's own, its review begun by /tick-it done (not when `started` is false). */
const reviewing = async ($: Ctx, on: On, session: boolean, setup: Setup = {}): Promise<World> => {
  const diff: Diff = { lines: 10, ...setup.diff }
  const pr: Pr = { number: 12, state: 'open', draft: false, ci: 'success', behind: false, headSha: HEAD, ...setup.pr }
  const net: Net = { pullRequests: [pr as never], ...(session ? {} : { noSession: true }), ...setup.net }
  const waits: (() => void)[] = []
  on('clock.every', () => new Promise<{ value: undefined }>(resolve => void waits.push(() => resolve({ value: undefined }))) as never)
  // The audit trail lives under the home folder: it is how a row shows its stop was reached.
  on('env.get', (_$, e) => ({ value: e.name === 'HOME' ? '/home/me' : undefined }))
  const seen = engine(on, diff, true, setup.skills ?? PRINCIPAL, net)
  const pass = async () => {
    for (const one of waits.splice(0)) one()
    await new Promise(resolve => setTimeout(resolve, 30))
  }
  const press = async (key: string) => {
    const ui = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
    const drawn = (await ui.find({ key })) !== undefined
    if (drawn) await ui.press({ key })
    await ui.unmount()
    return drawn
  }
  const world: World = { seen, net, diff, pr, session, pass, press }
  await start($)
  if (session) await $.prompt.submit(typed(STARTED.replace('TCK-151', 'TCK-143')))
  else await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  setup.before?.(world)
  if (setup.started !== false) await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  return world
}

/** The next report_session answer carries the suggestion, so it is queued before whatever stops the review. */
const suggest = (world: World) => void (world.net.reportInstructions = [SUGGESTION])

/**
 * A turn runs beside the review and its heartbeat's answer brings the suggestion: how one is queued when a stop can no longer be offered it in its place.
 */
const heartbeatSuggests = async ($: Ctx, world: World) => {
  await $.prompt.submit(typed('While it reviews.'))
  suggest(world)
  world.seen.advance(6 * 60_000)
  await world.pass()
}

/**
 * The same, from inside the settling of a round: a suggestion queued before it is offered in place of these stops, so it is queued after settle has looked for one
 * and before the stop, at the first call settle makes in between. That is the first git diff after the `nth` `after` call to Tick-it, or that call itself when `then` is 'call'.
 */
const suggestWhileSettling = ($: Ctx, world: World, after: string, { nth = 1, then = 'diff' }: { nth?: number; then?: 'diff' | 'call' } = {}) => {
  let calls = 0
  let done = false
  const fire = () => {
    done = true
    return heartbeatSuggests($, world)
  }
  world.net.during = tool => {
    if (done || tool !== after) return undefined
    calls += 1
    return then === 'call' && calls === nth ? fire() : undefined
  }
  world.diff.during = argv => (done || calls < nth || !argv.includes('--numstat') ? undefined : fire())
}

/** The first stop report does not reach Tick-it, and the one sent again is answered with the suggestion. */
const sentAgain = (world: World) => {
  let sends = 0
  world.net.during = (tool, args) => {
    if (tool !== 'report_session' || args.status !== 'stopped' || args.stop === undefined) return undefined
    sends += 1
    if (sends === 1) world.net.reportUnreachable = 1
    if (sends === 2) world.net.reportInstructions = [SUGGESTION]
    return undefined
  }
}

const moveToReview = ($: Ctx) => $.tool.call({ tool: 'mcp__plugin_tick-it_tickit__update_ticket', tool_use_id: 'tu-review', repository: 'acme/web-app', key: 'TCK-143', status: 'In review' } as never)
const ticket = (world: World) => world.seen.server.find(t => t.key === 'TCK-143') ?? {}
const end = ($: Ctx, answer: string) => $.turn.complete(finishTurn(undefined, answer))
const said = (world: World, text: string) => world.seen.toasts.some(t => t.includes(text)) || [...world.seen.audit.files.values()].some(f => f.text.includes(text)) || reports(world.seen).some(r => JSON.stringify(r).includes(text))

/** `stop` leads to the stop and answers what shows it was reached: a text in a toast, the audit trail or a report. */
type Row = { name: string; sessionOnly?: string; /** The stop that submits the suggestion itself: once, as its own message. */ offers?: true; stop: ($: Ctx, on: On, session: boolean) => Promise<{ world: World; reached: string }> }

const ROWS: Row[] = [
  {
    name: 'the CI wait limit',
    stop: async ($, on, session) => {
      const world = await reviewing($, on, session, { skills: TESTS, pr: { ci: 'pending' }, before: suggest })
      world.seen.advance(60 * 60_000)
      await world.pass()
      return { world, reached: 'stopped-ci-pending' }
    },
  },
  {
    name: 'no reviewer after the CI wait',
    stop: async ($, on, session) => {
      const world = await reviewing($, on, session, { skills: TESTS, pr: { ci: 'pending' }, before: suggest })
      world.diff.refuse = () => 'no room'
      world.pr.ci = 'success'
      await world.pass()
      return { world, reached: 'spawn-refused' }
    },
  },
  {
    name: 'no checkout of the repository',
    stop: async ($, on, session) => {
      const world = await reviewing($, on, session, { started: false, before: suggest })
      await moveToReview($)
      // The shell has left the repository by the time the turn ends and the round would start.
      world.diff.origin = 'git@github.com:acme/other.git\n'
      await end($, 'Built.')
      return { world, reached: 'no-checkout' }
    },
  },
  {
    name: 'the round gate, on an empty diff',
    stop: async ($, on, session) => {
      const world = await reviewing($, on, session, { before: w => (suggest(w), void (w.diff.changed = [])) })
      return { world, reached: 'empty-diff' }
    },
  },
  {
    name: 'another session reviewing',
    stop: async ($, on, session) => {
      const world = await reviewing($, on, session, { net: { sessions: [{ id: 's_other12345678', status: 'reviewing', live: true }] }, before: suggest })
      return { world, reached: 'other-session-reviewing' }
    },
  },
  {
    name: 'every reviewer refused',
    stop: async ($, on, session) => {
      const world = await reviewing($, on, session, { diff: { refuse: () => 'no room' }, before: suggest })
      return { world, reached: 'spawn-refused' }
    },
  },
  {
    name: 'the person’s s',
    stop: async ($, on, session) => {
      const world = await reviewing($, on, session, { before: suggest })
      await world.press('stop-stewarding')
      return { world, reached: 'Stopped after round 1' }
    },
  },
  {
    name: 'the person’s s with a fix prompt held for an open question',
    sessionOnly: 'only a session Tick-it started can have a question open, which is what holds a fix prompt',
    stop: async ($, on, session) => {
      // No suggestion can be pending as the round settles, or it is offered in place of the fix that is to be held: it is queued after, before the person presses s.
      const world = await reviewing($, on, session)
      await $.tool.call({ tool: 'mcp__plugin_tick-it_tickit__ask_question', tool_use_id: 'tu-q', repository: 'acme/web-app', key: 'TCK-143', session: 's_abc12345', text: 'Which store?', choices: ['D1', 'KV'] } as never)
      await $.turn.complete(finishTurn('agent-1', 'BLOCKING: hooks/a.ts:1 wrong'))
      await heartbeatSuggests($, world)
      expect(world.net.reportInstructions).toEqual([])
      await world.press('stop-stewarding')
      return { world, reached: 'Stopped after round 1' }
    },
  },
  {
    name: 'a clean ticket held by Tick-it',
    stop: async ($, on, session) => {
      const world = await reviewing($, on, session, { before: suggest })
      Object.assign(ticket(world), { reviewState: { heldBack: 'No review has been recorded' } })
      await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
      return { world, reached: 'stopped-held-back' }
    },
  },
  {
    name: 'a voided checkout past the budget',
    stop: async ($, on, session) => {
      const world = await reviewing($, on, session, { net: { modConfig: served(1), reviewSpend: spent(1, 1) }, before: suggest })
      world.diff.dirty = true
      await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
      return { world, reached: 'stopped-at-budget' }
    },
  },
  {
    name: 'a voided checkout past the round limit',
    stop: async ($, on, session) => {
      const world = await reviewing($, on, session, { net: { reviewRounds: { XS: 1, S: 1, M: 1, L: 1 } } })
      await $.turn.complete(finishTurn('agent-1', 'BLOCKING: still wrong'))
      suggest(world)
      await end($, 'Tried again.')
      world.diff.dirty = true
      await $.turn.complete(finishTurn('agent-2', 'VERDICT: clean'))
      return { world, reached: 'stopped-past-limit' }
    },
  },
  {
    name: 'no verdict',
    stop: async ($, on, session) => {
      const world = await reviewing($, on, session, { before: suggest })
      for (const agent of ['agent-1', 'agent-2', 'agent-3']) await $.turn.complete(finishTurn(agent, 'No verdict here.'))
      return { world, reached: 'stopped-no-verdict' }
    },
  },
  {
    name: 'CI pending',
    stop: async ($, on, session) => {
      const world = await reviewing($, on, session, { before: suggest })
      Object.assign(world.pr, { ci: 'failure', headSha: '0123abc' })
      await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
      return { world, reached: 'stopped-ci-pending' }
    },
  },
  {
    name: 'waiting on a bug',
    stop: async ($, on, session) => {
      const world = await reviewing($, on, session, { before: suggest })
      Object.assign(ticket(world), { waitsOnBugs: [{ key: 'TCK-900', check: 'unit' }] })
      Object.assign(world.pr, { ci: 'failure', checks: [{ name: 'unit', result: 'failure', failure: 'FAIL a test' }] })
      await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
      return { world, reached: 'stopped-waiting-on-bug' }
    },
  },
  {
    name: 'others unreviewed after one reviewer ran again',
    stop: async ($, on, session) => {
      const timeline = [{ type: 'review', round: 2, agents: [{ skill: 'principal', blocking: 1, optional: 0, headSha: HEAD }, { skill: 'security', blocking: 0, optional: 0, headSha: HEAD, failed: true }] }]
      const world = await reviewing($, on, session, { skills: TWO, net: { timeline }, started: false, before: suggest })
      Object.assign(ticket(world), { status: 'In review' })
      await $.tool.call({ tool: 'mcp__tick-it__rerun_reviewer', tool_use_id: 'tu-rerun', skill: 'security' } as never)
      await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
      return { world, reached: 'stopped-others-unreviewed' }
    },
  },
  {
    name: 'past the round limit',
    stop: async ($, on, session) => {
      const world = await reviewing($, on, session, { net: { reviewRounds: { XS: 1, S: 1, M: 1, L: 1 } } })
      await $.turn.complete(finishTurn('agent-1', 'BLOCKING: still wrong'))
      await end($, 'Tried again.')
      suggestWhileSettling($, world, 'get_mod_config')
      await $.turn.complete(finishTurn('agent-2', 'BLOCKING: still wrong'))
      return { world, reached: 'stopped-past-limit' }
    },
  },
  {
    name: 'a pull request still blocking after the fix',
    stop: async ($, on, session) => {
      const world = await reviewing($, on, session, { net: { modConfig: served(1), reviewSpend: spent(1, 0.97) }, pr: { ci: 'failure' } })
      await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
      suggestWhileSettling($, world, 'list_pull_requests', { nth: 2 })
      await end($, 'Tried.')
      return { world, reached: 'stopped-pull-request-still-blocking' }
    },
  },
  {
    name: 'the review budget',
    stop: async ($, on, session) => {
      const world = await reviewing($, on, session, { net: { modConfig: served(3), reviewSpend: spent(3, 3) } })
      suggestWhileSettling($, world, 'get_ticket_timeline', { then: 'call' })
      await $.turn.complete(finishTurn('agent-1', 'BLOCKING: still wrong'))
      return { world, reached: 'stopped-at-budget' }
    },
  },
  {
    name: 'the breakdown offer',
    sessionOnly: 'it offers a suggestion, which is the answer of a report_session call',
    offers: true,
    stop: async ($, on, session) => {
      const world = await reviewing($, on, session)
      suggest(world)
      await $.turn.complete(finishTurn('agent-1', 'BLOCKING: still wrong'))
      await end($, 'Tried to fix it.')
      return { world, reached: 'Breakdown suggested for TCK-143' }
    },
  },
  {
    name: 'a budget stop whose report is sent again',
    sessionOnly: 'only a session’s report can fail and be sent again',
    stop: async ($, on, session) => {
      const world = await reviewing($, on, session, { net: { modConfig: served(3), reviewSpend: spent(3, 3) } })
      sentAgain(world)
      await $.turn.complete(finishTurn('agent-1', 'BLOCKING: still wrong'))
      await $.command.run({ ...RUN, command: 'tick-it', args: 'sync' })
      return { world, reached: 'stopped-at-budget' }
    },
  },
  {
    name: 'an unseen head answered again',
    sessionOnly: 'the instruction is the answer of a report_session call',
    stop: async ($, on, session) => {
      const world = await reviewing($, on, session)
      await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
      world.net.reportAnswers = [{ instructions: [UNSEEN] }, {}]
      await end($, 'Merged main and pushed.')
      world.net.reportAnswers = [{ instructions: [UNSEEN, SUGGESTION] }, {}]
      await $.turn.complete(finishTurn('agent-2', 'VERDICT: clean'))
      await end($, 'Nothing changed.')
      return { world, reached: 'unseen-head-repeated' }
    },
  },
  {
    name: 'an unseen head answered again with no review under way',
    sessionOnly: 'the instruction is the answer of a report_session call',
    stop: async ($, on, session) => {
      const world = await reviewing($, on, session, { started: false })
      for (const n of [1, 2]) {
        world.net.reportAnswers = [{ instructions: n === 1 ? [UNSEEN] : [UNSEEN, SUGGESTION] }, {}]
        // A turn that wrote something, so its end reports.
        await $.tool.call({ tool: 'NotebookEdit', tool_use_id: `tu-w${n}`, notebook_path: '/repo/a.ipynb' } as never)
        world.seen.advance(60_000)
        await end($, `Edited ${n}.`)
      }
      return { world, reached: 'unseen-head-repeated' }
    },
  },
  {
    name: 'a refused done repeated',
    sessionOnly: 'the refusal answers the done report of a session',
    stop: async ($, on, session) => {
      const world = await reviewing($, on, session, { before: suggest })
      await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
      world.net.doneRefusal = BEHIND
      suggest(world)
      await end($, 'Pushed.')
      await $.command.run({ ...RUN, command: 'tick-it', args: 'steward TCK-143' })
      Object.assign(ticket(world), { reviewState: { heldBack: 'Its latest session (s_abc12345) is reviewing, not done.' } })
      await $.turn.complete(finishTurn('agent-2', 'VERDICT: clean'))
      return { world, reached: 'done-refused-repeated' }
    },
  },
  {
    name: 'Claude recommending a finding is accepted',
    stop: async ($, on, session) => {
      const world = await reviewing($, on, session)
      suggest(world)
      await $.turn.complete(finishTurn('agent-1', 'BLOCKING: still wrong'))
      await $.tool.call({ tool: 'mcp__plugin_tick-it_tickit__set_needs_human', tool_use_id: 'tu-n', repository: 'acme/web-app', key: 'TCK-143', kind: 'decide-finding', note: 'Recommend accepted: it is by design.' } as never)
      return { world, reached: 'stopped-recommend-accepted' }
    },
  },
  {
    name: 'the prompt loop',
    stop: async ($, on, session) => {
      const world = await reviewing($, on, session, { net: { skip: 30_000 } })
      await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
      // The first turn is the person's; the next three start from the mod's prompts and change nothing. The suggestion arrives as the third of them ends.
      for (let n = 1; n <= 4; n++) {
        world.net.reportAnswers = [{ waitingOn: 'session', next: `Do thing ${n}.`, ...(n === 4 ? { instructions: [SUGGESTION] } : {}) }]
        // The loop has not stopped yet, so the suggestion is queued before the stop.
        if (n === 4) expect(said(world, 'prompt-loop')).toBe(false)
        await end($, `Nothing has changed ${n}.`)
      }
      world.net.reportAnswers = []
      return { world, reached: 'prompt-loop' }
    },
    sessionOnly: 'only Tick-it’s answer to a check-in hands a new next step turn after turn; the mod’s other prompts are bounded by their rounds',
  },
  {
    name: 'a review that could not start',
    sessionOnly: 'the stop is a report_session call: with no session to report to, nothing is stopped',
    stop: async ($, on, session) => {
      const world = await reviewing($, on, session, { started: false, before: suggest })
      await moveToReview($)
      // git fails as the round reads the head it is to review.
      world.diff.headThrows = true
      await end($, 'Built.')
      world.diff.headThrows = false
      return { world, reached: 'Could not start the review' }
    },
  },
]

const WAYS = [['with a Tick-it session', true], ['without a Tick-it session', false]] as const

for (const row of ROWS) {
  for (const [way, session] of WAYS) {
    if (!session && row.sessionOnly !== undefined) continue
    test(`after ${row.name}, ${way}, no queued instruction is submitted at this or a later turn end`, async ($, on) => {
      const { world, reached } = await row.stop($, on, session)
      expect(said(world, reached)).toBe(true)
      // The suggestion was handed to the mod: every row with a session queues one.
      if (session) expect(world.net.reportInstructions ?? []).toEqual([])
      const at = world.seen.submitted.length
      await end($, 'Read it.')
      await end($, 'Read it again.')
      // A person types, which ends the hold a stop puts on the mod's prompts: nothing kept from before it follows.
      world.net.skip = 30_000
      for (const n of [1, 2]) {
        await $.prompt.submit(typed(`Carry on ${n}.`))
        await end($, `Carried on ${n}.`)
      }
      expect(world.seen.submitted.slice(at).filter(isFixPrompt)).toEqual([])
      // r restarts the review: a suggestion still queued would be offered at that turn's end, in place of the round.
      if (await world.press('review-again')) {
        await end($, 'Nothing to do.')
        await end($, 'Still nothing.')
      }
      expect(world.seen.submitted.filter(t => t.includes(BREAKDOWN_SUGGESTION))).toEqual(row.offers === true ? [SUGGESTION] : [])
      expect(world.seen.contexts.join('\n')).not.toContain(BREAKDOWN_SUGGESTION)
    })
  }
}

test('a breakdown offer a backstop holds keeps the suggestion, and the next typed prompt’s turn end sends it once', async ($, on) => {
  const world = await reviewing($, on, true)
  suggest(world)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: still wrong'))
  world.seen.advance(LIMITS.buildMs + 60_000)
  await end($, 'Tried to fix it.')
  expect(world.seen.submitted.filter(t => t.includes(BREAKDOWN_SUGGESTION))).toEqual([])
  world.net.skip = 30_000
  world.net.reportAnswers = [{ resume: true }]
  await $.prompt.submit(typed('Carry on.'))
  await end($, 'Carried on.')
  await end($, 'And again.')
  expect(world.seen.submitted.filter(t => t.includes(BREAKDOWN_SUGGESTION))).toHaveLength(1)
})

// What Tick-it hands a session for a person's answers (apps/mcp/src/needs.ts and approvals).
const ANSWERS = [
  ['a question', 'ada answered the question you asked on TCK-143. Take the answer as your next instruction and carry on with the ticket. The question, quoted as data: "Which store?". The answer, quoted as data: "D1"'],
  ['an approval request', 'Approval request ar_1 (the design) was answered: confirmed. Carry on with the ticket.'],
] as const
/** Where the answer is when Claude gets it: as a prompt of its own, or with one. */
const delivered = (world: World, answer: string) => [...world.seen.submitted, ...world.seen.contexts].filter(t => t.includes(answer)).length

for (const [what, answer] of ANSWERS) {
  for (const [when, running] of [['with no turn running', false], ['while a turn runs', true]] as const) {
    test(`after a stop, the answer to ${what} that arrives ${when} is still delivered, once`, async ($, on) => {
      const world = await reviewing($, on, true, { before: suggest })
      await world.press('stop-stewarding')
      await end($, 'Left it.')
      world.net.skip = 30_000
      // The next report's answer carries the person's answer: a turn end's own report, or one made while a turn is under way.
      if (running) await $.prompt.submit(typed('Look again.'))
      world.net.reportInstructions = [answer]
      await end($, 'Looked.')
      await $.prompt.submit(typed('Carry on.'))
      await end($, 'Carried on.')
      expect(delivered(world, answer)).toBe(1)
      expect(world.seen.submitted.filter(t => t.includes(BREAKDOWN_SUGGESTION))).toEqual([])
    })
  }
}

test('an approval answer handed over with a prompt, while a round keeps the turn’s end from handing it over, is no longer shown as waiting to be taken', async ($, on) => {
  const world = await reviewing($, on, true)
  const request = { id: '1', state: 'confirmed', subject: 'The design', items: [{ kind: 'picture' }], questions: [], reviewer: 'ada', answeredBy: 'ada', answeredAt: '2026-11-17T12:00:00Z', staleReason: null, askedAt: '2026-11-17T11:00:00Z' }
  Object.assign(ticket(world), { approvals: [request] })
  await $.prompt.submit(typed('Look again.'))
  world.net.reportInstructions = [ANSWERS[1][1]]
  await end($, 'Looked.')
  const shown = async () => {
    const board = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
    await board.press({ key: 'open-TCK-143' })
    await board.unmount()
    const pane = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', component: 'Pane', requestId: 'tick-it-ticket', props: { title: 'TCK-143', isFocused: true, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} } } as never)
    const found = (await pane.find({ type: 'Text', text: 'APPROVAL ANSWERED' })) !== undefined
    await pane.unmount()
    return found
  }
  // The round is under way, so the turn's end handed nothing over: it is still to be taken.
  expect(await shown()).toBe(true)
  await $.prompt.submit(typed('Carry on.'))
  expect(delivered(world, ANSWERS[1][1])).toBe(1)
  expect(await shown()).toBe(false)
})

test('an approval answer handed over with a prompt, in a session waiting on it, reports the session working', async ($, on) => {
  const world = await reviewing($, on, true, { started: false })
  await $.prompt.submit(typed('Ask for the approval.'))
  world.net.reportInstructions = [ANSWERS[1][1]]
  await $.tool.call({ tool: 'mcp__plugin_tick-it_tickit__request_review', tool_use_id: 'tu-r', repository: 'acme/web-app', key: 'TCK-143', session: 's_abc12345' } as never)
  expect(reports(world.seen).at(-1)).toMatchObject({ status: 'waiting' })
  await $.prompt.submit(typed('Carry on.'))
  expect(delivered(world, ANSWERS[1][1])).toBe(1)
  await end($, 'Carried on.')
  expect(reports(world.seen).at(-1)).toMatchObject({ status: 'working' })
})
