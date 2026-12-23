// The band says what the session is doing now, and what it waits on (TCK-159).
import { expect, test } from 'claude-code/testing'

import { BAND, RUN, SKILLS, STARTED, PRINCIPAL_ONLY, engine, finishTurn, roundThree, start, typed } from './helpers'
import type { Net, Seen, Workspace } from './helpers'
import { asOf, progressOf } from '../hooks/progress'
import type { ProgressFacts } from '../hooks/progress'
import type { PullRequestView, ReviewRun, Steward, Ticket } from '../types'

type Ctx = Parameters<Parameters<typeof test>[1]>[0]
type On = Parameters<Parameters<typeof test>[1]>[1]

/** The band's step, the rest of its line and its button, the same on the terminal and the desktop app, asking Tick-it for nothing. */
const shows = async ($: Ctx, seen: Seen, step: string, detail: string | RegExp, button: string, isWorking = false) => {
  const calls = seen.ticketCalls.length
  for (const surface of ['terminal', 'desktop'] as const) {
    const band = await $.ui.mount({ plugin: 'tick-it', surface, ...BAND, props: { ...BAND.props, isWorking } })
    const text = (await band.find({ type: 'Box' }))?.text
    expect(await band.find({ type: 'Text', text: step }), `${step} on ${surface}, not: ${text}`).toBeDefined()
    expect(await band.find({ type: 'Text', text: detail }), `${detail} on ${surface}, not: ${text}`).toBeDefined()
    expect(await band.find({ key: button }), `${button} on ${surface}`).toBeDefined()
    await band.unmount()
  }
  expect(seen.ticketCalls.length).toBe(calls)
}

const toReview = async ($: Ctx, on: On, skills: Record<string, string>, net: Net) => {
  const seen = engine(on, { lines: 10 }, true, skills, net)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  return seen
}
const PR12 = (over: Record<string, unknown> = {}) => ({ number: 12, state: 'open', draft: false, ci: 'success', ...over })
const main = (answer: string) => finishTurn(undefined, answer)

test('building: the title and changed lines while a turn runs, and your turn when none does', async ($, on) => {
  const seen = engine(on, { lines: 12 })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await shows($, seen, 'Building', 'Persist checkout step in session', 'board', true)
  await shows($, seen, 'Your turn', 'Claude stopped: press Continue, or type what to do next', 'continue')
})

test('a stopped turn that something will wake says there is nothing to do, and Continue prompts Claude when nothing will', async ($, on) => {
  const seen = engine(on, { lines: 12 })
  on('classic.Stop', () => ({}))
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  const stop = (tasks: { id: string; type: string; status: string; description: string }[]) => $.classic.Stop({ stop_hook_active: false, background_tasks: tasks, session_crons: [] })
  await stop([{ id: 'b1', type: 'shell', status: 'running', description: 'Run the full test suite' }])
  await shows($, seen, 'Waiting', 'nothing to do, Claude carries on after: Run the full test suite', 'board')
  await $.classic.Stop({ stop_hook_active: false, background_tasks: [], session_crons: [{ id: 'c1', schedule: '*/5 * * * *', recurring: false, prompt: 'check CI' }] })
  await shows($, seen, 'Waiting', 'nothing to do, Claude carries on after: a scheduled wake-up', 'board')
  await stop([{ id: 'b3', type: 'monitor', status: 'running', description: '' }])
  await shows($, seen, 'Waiting', 'nothing to do, Claude carries on after: monitor', 'board')
  await stop([{ id: 'b2', type: 'shell', status: 'running', description: 'Wait for the deploy' }])
  // The task wakes Claude and that turn is interrupted: no Stop runs for it.
  await $.turn.start({ turnId: 'turn-woken', text: 'The task finished.' })
  await $.turn.complete(main('Interrupted.'))
  await shows($, seen, 'Your turn', 'Claude stopped: press Continue, or type what to do next', 'continue')
  await stop([])
  const band = await $.ui.mount({ plugin: 'tick-it', surface: 'desktop', ...BAND, props: { ...BAND.props, isWorking: false } })
  await band.press({ key: 'continue' })
  // A person's press is never held back as a repeat.
  await band.press({ key: 'continue' })
  expect(seen.submitted).toEqual(['Carry on with TCK-143.', 'Carry on with TCK-143.'])
  await band.unmount()
})

test('subscribing to a pull request with CI running is waited for, and unsubscribing hands the turn back', async ($, on) => {
  const seen = engine(on, { lines: 12 }, true, {}, { pullRequests: [PR12({ ci: 'pending' })] })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.turn.complete(main('Pushed.'))
  const activity = (tool: string) => $.tool.call({ tool: `mcp__claude-code-remote__${tool}`, tool_use_id: `tu-${tool}`, owner: 'acme', repo: 'web-app', pullNumber: 12 } as never)
  await activity('subscribe_pr_activity')
  await shows($, seen, 'Waiting for CI', 'nothing to do, Claude carries on when PR #12 reports', 'board')
  // Unsubscribing from another pull request leaves this one watched.
  await $.tool.call({ tool: 'mcp__claude-code-remote__unsubscribe_pr_activity', tool_use_id: 'tu-other', owner: 'acme', repo: 'web-app', pullNumber: 11 } as never)
  await shows($, seen, 'Waiting for CI', 'nothing to do, Claude carries on when PR #12 reports', 'board')
  await activity('unsubscribe_pr_activity')
  await shows($, seen, 'Your turn', 'Claude stopped: press Continue, or type what to do next', 'continue')
})

test('a subscribe that fails leaves the turn with the person', async ($, on) => {
  const seen = engine(on, { lines: 12 }, true, {}, { pullRequests: [PR12({ ci: 'pending' })], toolResult: 'Resource not accessible', toolFails: true })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.turn.complete(main('Pushed.'))
  await $.tool.call({ tool: 'mcp__claude-code-remote__subscribe_pr_activity', tool_use_id: 'tu-failed', owner: 'acme', repo: 'web-app', pullNumber: 12 } as never)
  await shows($, seen, 'Your turn', 'Claude stopped: press Continue, or type what to do next', 'continue')
})

test('a subscribe that says another agent watches the pull request leaves the turn with the person', async ($, on) => {
  const result = 'Subscribed, but a Claude agent is already watching this PR: this session will not receive events.'
  const seen = engine(on, { lines: 12 }, true, {}, { pullRequests: [PR12({ ci: 'pending' })], toolResult: result })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.turn.complete(main('Pushed.'))
  await $.tool.call({ tool: 'mcp__claude-code-remote__subscribe_pr_activity', tool_use_id: 'tu-held', owner: 'acme', repo: 'web-app', pullNumber: 12 } as never)
  await shows($, seen, 'Your turn', 'Claude stopped: press Continue, or type what to do next', 'continue')
})

test('a watched pull request with CI running is waited for, not handed to the person', () => {
  const taken = { id: 'TCK-1', title: 't', size: 'S', status: 'In progress' } as Ticket
  const facts: ProgressFacts = { taken, steward: null, reviewNext: null, started: null, runs: [], lines: null, isWorking: false, pullRequest: { number: 12, state: 'open', ci: 'pending' } as PullRequestView }
  expect(progressOf({ ...facts, watched: 12 })?.step).toBe('Waiting for CI')
  expect(progressOf(facts)?.step).toBe('Your turn')
  expect(progressOf({ ...facts, watched: 11 })?.step).toBe('Your turn')
  for (const ci of ['success', 'failure', null]) expect(progressOf({ ...facts, watched: 12, pullRequest: { number: 12, state: 'open', ci } as PullRequestView })?.step).toBe('Your turn')
  for (const state of ['merged', 'closed']) expect(progressOf({ ...facts, watched: 12, pullRequest: { number: 12, state, ci: 'pending' } as PullRequestView })?.step).toBe('Your turn')
})

test('a narrow band cuts the title short while building, and the words after the step otherwise, with the button still beside it', async ($, on) => {
  engine(on, { lines: 12 })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  for (const surface of ['terminal', 'desktop'] as const) {
    for (const isWorking of [true, false]) {
      const band = await $.ui.mount({ plugin: 'tick-it', surface, ...BAND, props: { ...BAND.props, isWorking } })
      const detail = isWorking ? 'Persist checkout step in session' : 'Claude stopped: press Continue, or type what to do next'
      expect((await band.find({ type: 'Text', text: detail }))?.props.wrap).toBe('truncate-end')
      expect((await band.find({ type: 'Text', text: '· 12 lines · est. XS' }))?.props.wrap).toBeUndefined()
      const boxes = await band.findAll({ type: 'Box' })
      for (const box of boxes) expect(box.props.flexWrap).toBeUndefined()
      // The words take the room left and give it up when there is too little; the button's box does neither, so it stays at the right.
      expect(boxes.filter(box => box.props.flexGrow === 1 && box.props.flexShrink === 1 && box.props.minWidth === 0)).toHaveLength(1)
      expect(boxes.find(box => box.text === (isWorking ? 'Board' : 'Continue'))?.props.flexShrink).toBe(0)
      await band.unmount()
    }
  }
})

test('waiting on you: an approval Claude asked for', async ($, on) => {
  const seen = engine(on, { lines: 0 }, true, SKILLS)
  await start($)
  await $.prompt.submit(typed(STARTED))
  await $.tool.call({ tool: 'mcp__plugin_tick-it_tickit__request_review', tool_use_id: 'tu-r', repository: 'acme/web-app', key: 'TCK-151', session: 's_abc12345' } as never)
  await $.turn.complete(main('Asked.'))
  await shows($, seen, 'Waiting on you', 'an approval is open', 'open-ticket')
})

test('waiting on you: a question Claude asked', async ($, on) => {
  const seen = engine(on, { lines: 0 }, true, SKILLS)
  await start($)
  await $.prompt.submit(typed(STARTED))
  await $.tool.call({ tool: 'mcp__plugin_tick-it_tickit__ask_question', tool_use_id: 'tu-q', repository: 'acme/web-app', key: 'TCK-151', session: 's_abc12345', text: 'Which store?' } as never)
  await $.turn.complete(main('I asked which store to use.'))
  await shows($, seen, 'Waiting on you', 'Claude asked you a question', 'open-ticket')
})

test('reviewing, then fixing: the reviewers done of those started, then the findings being fixed', async ($, on) => {
  const seen = await toReview($, on, SKILLS, { pullRequests: [PR12()] })
  await shows($, seen, 'Review round 1 of 2', /^0 of 2 reviewers done/, 'board')
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: a.ts:1 wrong\nBLOCKING: a.ts:2 wrong too'))
  await shows($, seen, 'Review round 1 of 2', /^1 of 2 reviewers done/, 'board')
  await $.turn.complete(finishTurn('agent-2', 'VERDICT: clean', 'claude-sonnet-5-5'))
  await shows($, seen, 'Fixing 2 findings', /^from round 1 · round 2 starts when Claude finishes/, 'board', true)
})

test('waiting for CI: the reviewer held back until it finishes', async ($, on) => {
  on('clock.every', () => new Promise(() => undefined) as never)
  const seen = await toReview($, on, { '.tick-it/skills/tests/SKILL.md': '---\nname: tests\n---\nRead the CI result.' }, { pullRequests: [PR12({ ci: 'pending' })] })
  await shows($, seen, 'Waiting for CI', /^round 1 of 2 · the tests reviewer starts when it finishes/, 'board')
})

test('stopped: why, with a button that reviews again', async ($, on) => {
  const seen = await roundThree($, on, 'BLOCKING: still wrong')
  await shows($, seen, 'Stopped', '1 blocking after 3 rounds · you decide what happens next', 'review-again')
})

test('clean, queued, then merged: the pull request is read when a turn ends, and no more once it merged', async ($, on) => {
  const net: Net = { pullRequests: [PR12()] }
  const seen = await toReview($, on, PRINCIPAL_ONLY, net)
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  await shows($, seen, 'Reviewed, waiting to merge', /^clean after 1 round · PR #12 · CI passing · as of \d\d:\d\d/, 'open-ticket')
  net.pullRequests = [PR12({ mergeQueue: { position: 1 } })]
  await $.turn.complete(main('Waiting.'))
  await shows($, seen, 'In the merge queue', /^PR #12 · as of \d\d:\d\d/, 'open-ticket')
  net.pullRequests = [PR12({ state: 'merged' })]
  await $.turn.complete(main('It merged.'))
  await shows($, seen, 'Merged', /^PR #12 · as of \d\d:\d\d/, 'open-ticket')
  const reads = () => seen.ticketCalls.filter(c => c.tool === 'list_pull_requests').length
  const before = reads()
  await $.turn.complete(main('Anything else?'))
  expect(reads()).toBe(before)
})

test('a reviewed ticket’s pull request is read from its own repository when the shell has moved to another', async ($, on) => {
  const checkout = (name: string) => ({ origin: `git@github.com:acme/${name}.git\n`, head: 'ab12'.repeat(10), changed: ['app/a.ts'], skills: PRINCIPAL_ONLY })
  const workspace: Workspace = { cwd: '/work/web-app', root: '/work', checkouts: { '/work/web-app': checkout('web-app'), '/work/other': checkout('other') } }
  const seen = engine(on, { lines: 4, changed: ['app/a.ts'], alsoServes: 'acme/other', workspace }, true, {}, { pullRequests: [PR12()] })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  workspace.cwd = '/work/other'
  await $.turn.complete(main('Looking elsewhere.'))
  expect(seen.ticketCalls.filter(c => c.tool === 'list_pull_requests').at(-1)?.args).toMatchObject({ repository: 'acme/web-app', key: 'TCK-143' })
})

// The words for the states a session reaches less often, from the facts alone.
const S = (over: Partial<Steward>): Steward => ({ ticket: 'TCK-9', round: 2, phase: 'reviewing', maxRounds: 3, ...over })
const run = (skill: string, over: Partial<ReviewRun> = {}) => ({ agentId: skill, ticket: 'TCK-9', epic: '', round: 2, skill, model: 'm', startedAt: 0, status: 'done', ...over }) as ReviewRun
const pr = (over: Partial<PullRequestView> = {}): PullRequestView => ({ number: 7, state: 'open', draft: false, ci: 'success', behind: false, conflicting: false, queued: false, ciInstructed: false, ...over })
const line = (over: Partial<ProgressFacts>) => {
  const p = progressOf({ steward: null, reviewNext: null, started: null, runs: [], pullRequest: null, lines: null, isWorking: false, ...over })
  return p === undefined ? undefined : `${p.step} | ${[p.detail, p.keep].filter(part => part !== undefined).join(' · ')} | ${p.button}`
}
const done = (over: Partial<ProgressFacts>, s: Partial<Steward> = {}) => line({ steward: S({ phase: 'done', ...s }), runs: [run('tests')], ...over })
const ticket = (status: Ticket['status']) => ({ id: 'TCK-9', title: 'A', epic: '', size: 'S', status, acceptance: [] }) as Ticket
const session = (over: object) => ({ id: 's_1', repository: 'acme/web-app', ticket: 'TCK-9', status: 'working', reportedAt: 0, ...over }) as NonNullable<ProgressFacts['started']>

test('no ticket says nothing', () => expect(line({})).toBeUndefined())

test('a reviewer run again counts once, and one that does not apply not at all', () => {
  expect(line({ steward: S({}), runs: [run('tests', { status: 'failed' }), run('tests', { status: 'running', retry: true }), run('security'), run('ux', { notApplicable: 'no path' }), run('tests', { round: 1 })], spend: '$1.27/$3' })).toBe('Review round 2 of 3 | 1 of 2 reviewers done · $1.27/$3 | board')
  expect(line({ steward: S({ pullRequestOnly: true }) })).toBe('Review round 2 of 3 | reading the pull request | board')
})

test('while other reviewers still run, a reviewer held for CI counts as not done', () => {
  const ciWait = { head: 'a', pullRequest: 7, since: 0, held: [{ skill: 'tests', prompt: '', description: '' }] }
  expect(line({ steward: S({ ciWait }), runs: [run('security', { status: 'running' })] })).toBe('Review round 2 of 3 | 0 of 2 reviewers done | board')
  expect(line({ steward: S({ ciWait }), runs: [run('security')] })).toBe('Waiting for CI | round 2 of 3 · the tests reviewer starts when it finishes | board')
})

test('between rounds: the pull request’s own findings, the acceptance list, and a round about to start', () => {
  expect(line({ steward: S({ phase: 'fixing', pullRequestOnly: true }), runs: [run('tests')] })).toBe('Fixing the pull request | from round 2 · it is read again when Claude finishes | board')
  expect(line({ steward: S({ phase: 'fixing', ticking: true }) })).toBe('Checking the acceptance list | round 2 was clean · round 3 starts when Claude finishes | board')
  expect(line({ steward: S({ phase: 'fixing', round: 0 }) })).toBe('Review starts next | round 1 starts when Claude finishes | board')
  expect(line({ reviewNext: 'TCK-9' })).toBe('Review starts next | round 1 starts when Claude finishes | board')
})

test('stopped says who stopped it, and asks for a decision only when one is needed', () => {
  expect(line({ steward: S({ phase: 'stopped', byPerson: true, note: 'x' }) })).toBe('Stopped | you stopped the review at round 2 | review')
  expect(line({ steward: S({ phase: 'stopped', stoppedBy: 'mod', noCheckout: true, note: 'No checkout was found.' }) })).toBe('Stopped | No checkout was found | review')
  expect(line({ steward: S({ phase: 'stopped', stoppedBy: 'mod', note: `${'x'.repeat(300)}\u001b[31m` }) })).toBe(`Stopped | ${'x'.repeat(159)}… · you decide what happens next | review`)
  expect(line({ taken: ticket('In progress'), started: session({ status: 'stopped', summary: 'The time limit was reached.' }) })).toBe('Stopped | The time limit was reached | ticket')
})

test('after a clean review: what still holds the pull request back', () => {
  expect(done({ pullRequest: pr({ ci: 'pending' }) })).toBe('Reviewed, waiting to merge | clean after 2 rounds · PR #7 · CI running | ticket')
  expect(done({ pullRequest: pr({ ci: 'failure' }) })).toBe('CI is failing | clean after 2 rounds · PR #7 | ticket')
  expect(done({ pullRequest: pr({ conflicting: true }) })).toBe('Cannot merge yet | clean after 2 rounds · PR #7 · conflicts with its base | ticket')
  expect(done({ pullRequest: pr({ state: 'closed' }) })).toBe('Pull request closed | PR #7 · not merged | ticket')
  expect(done({ pullRequest: pr() }, { waitingOn: 'person' })).toBe('Waiting on you | clean after 2 rounds · PR #7 needs your review | ticket')
  expect(done({ pullRequest: pr() }, { unticked: true, note: 'Clean after 2 rounds, but 1 acceptance check is not ticked.' })).toBe('Waiting on you | Clean after 2 rounds, but 1 acceptance check is not ticked | ticket')
  expect(done({ stewarded: ticket('Done') })).toBe('Done | clean after 2 rounds | ticket')
  expect(done({}, { unreviewed: true })).toBe('Not reviewed | no reviewer applied | ticket')
  // A review carried over, or recorded by another session, has no run here and is still a review.
  expect(done({ runs: [] })).toBe('Reviewed | clean after 2 rounds | ticket')
  expect(done({ runs: [], pullRequest: pr() }, { round: 0 })).toBe('Reviewed, waiting to merge | clean · PR #7 · CI passing | ticket')
})

test('waiting on you says how long ago the approval was asked, and goes once Claude is at work on the answer', () => {
  expect(line({ taken: ticket('In progress'), started: session({ status: 'waiting' }), approvalAsked: '5 minutes' })).toBe('Waiting on you | approval asked 5 minutes ago | ticket')
  expect(line({ taken: ticket('In progress'), started: session({ asked: { head: '', lines: 0 } }), isWorking: true })).toBe('Building | A · est. S | board')
  expect(line({ taken: ticket('In progress'), started: session({ ticket: 'TCK-8', status: 'waiting' }), isWorking: true })).toBe('Building | A · est. S | board')
  expect(line({ taken: ticket('In review'), isWorking: true, lines: 1 })).toBe('Working | A · 1 line · est. S | board')
})

test('the time a pull request was read names UTC on a machine set to it', () => {
  const at = new Date(2026, 11, 22, 14, 2)
  expect(asOf(at.getTime())).toBe(`as of 14:02${at.getTimezoneOffset() === 0 ? ' UTC' : ''}`)
  expect(asOf(undefined)).toBeUndefined()
})

test('waiting on you: a clean round that leaves an acceptance check unticked', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL_ONLY, { pullRequests: [PR12()] })
  Object.assign(seen.server.find(t => t.key === 'TCK-143') ?? {}, { acceptanceItems: [{ id: 'c1', text: 'It saves', checked: false }] })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  await $.turn.complete(main('It saves is not met.'))
  await $.turn.complete(finishTurn('agent-2', 'VERDICT: clean'))
  await shows($, seen, 'Waiting on you', 'Clean after 2 rounds, but 1 acceptance check is not ticked', 'open-ticket')
})

test('a question Tick-it would not take done beside is still a question, not an approval', () => {
  expect(line({ taken: ticket('In progress'), started: session({ status: 'waiting', asked: { head: '', lines: 0 } }) })).toBe('Waiting on you | Claude asked you a question | ticket')
})

test('another ticket’s pull request is not shown for the one reviewed', async ($, on) => {
  const net: Net = { pullRequests: [PR12()] }
  const seen = await toReview($, on, PRINCIPAL_ONLY, net)
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  net.pullRequests = [PR12({ number: 99, state: 'merged' })]
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-151' })
  await $.turn.complete(main('Looked at the other one.'))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'drop' })
  const band = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...BAND })
  expect(await band.find({ type: 'Text', text: /PR #99|Merged/ })).toBeUndefined()
  await band.unmount()
  net.pullRequests = [PR12()]
  await $.turn.complete(main('Back.'))
  await shows($, seen, 'Reviewed, waiting to merge', /PR #12/, 'open-ticket')
})

test('a kept review run from another repository under the same key is not counted', async ($, on) => {
  const other = run('elsewhere', { ticket: 'TCK-143', round: 1, repository: 'acme/other', blocking: 4 })
  const seen = engine(on, { lines: 10, stored: { reviews: [other] } }, true, PRINCIPAL_ONLY, { pullRequests: [PR12()] })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await shows($, seen, 'Review round 1 of 2', /^0 of 1 reviewer done/, 'board')
})

test('queued says so though a check was left unticked, and a title is drawn without characters that reorder the line', () => {
  expect(done({ pullRequest: pr({ queued: true }) }, { unticked: true })).toBe('In the merge queue | PR #7 | ticket')
  expect(line({ taken: { ...ticket('In progress'), title: 'A\u202eB\u2028C' }, isWorking: true })).toBe('Building | A B C · est. S | board')
})
