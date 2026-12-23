import { expect, test } from 'claude-code/testing'

import { PANE, PRINCIPAL_ONLY, RUN, engine, finishTurn, start } from './helpers'
import type { Net, Seen } from './helpers'

const SURFACES = ['terminal', 'desktop'] as const
const TICKET = { component: 'Pane', requestId: 'tick-it-ticket', props: { title: 'TCK-143', isFocused: true, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} } } as const

const ITEMS = [
  { id: 'c1', text: 'Step stored in session on each transition', checked: true, afterDeploy: false },
  { id: 'c2', text: 'Expired session falls back to step 1', checked: false, afterDeploy: false },
]
const withItems = (seen: Seen, key = 'TCK-143') => Object.assign(seen.server.find(t => t.key === key)!, { acceptanceItems: ITEMS.map(i => ({ ...i })) })

const pr = (ci: string, checks?: unknown[]) => ({ number: 12, state: 'open', draft: true, ci, ...(checks === undefined ? {} : { checks }) })
const FAILING = [
  { name: 'unit', result: 'failure', failure: 'FAIL api/checkout/session.test.ts\nexpected 1, received 3' },
  { name: 'lint', result: 'failure' },
  { name: 'build', result: 'success' },
]

const turn = ($: { turn: { complete: (e: never) => Promise<unknown> } }, id: string) => $.turn.complete({ turnId: id, reason: 'answer', answer: 'ok', durationMs: 1 } as never)
const take = async ($: Parameters<typeof start>[0] & { command: { run: (e: never) => Promise<unknown> } }) => {
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' } as never)
}

test('each acceptance check shows ticked or unticked, on the terminal and the desktop', async ($, on) => {
  const seen = engine(on, { lines: 12 })
  withItems(seen)
  await take($)
  for (const surface of SURFACES) {
    const [ticked, unticked] = surface === 'terminal' ? ['[✓]', '[ ]'] : ['☑', '☐']
    const ui = await $.ui.mount({ plugin: 'tick-it', surface, ...TICKET })
    expect((await ui.find({ key: 'check-item-c1' }))?.text).toContain(ticked)
    expect((await ui.find({ key: 'check-item-c1' }))?.text).toContain('Step stored in session on each transition')
    expect((await ui.find({ key: 'check-item-c2' }))?.text).toContain(unticked)
    expect((await ui.find({ key: 'check-item-c2' }))?.text).toContain('Expired session falls back to step 1')
    expect(await ui.find({ key: 'acceptance' })).toBeDefined()
    expect(await ui.find({ type: 'Markdown', text: /Step stored/ })).toBeUndefined()
    await ui.unmount()
  }
})

test('with no acceptanceItems the checks show as a plain list, on the terminal and the desktop', async ($, on) => {
  engine(on, { lines: 12 })
  await take($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ plugin: 'tick-it', surface, ...TICKET })
    expect(await ui.find({ type: 'Markdown', text: '- GET /checkout resumes at stored step' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /\[[ ✓]\]|☑|☐/ })).toBeUndefined()
    await ui.unmount()
  }
})

test('the ticks stay through a board read and a move whose answer has none, and follow a tick Claude makes', async ($, on) => {
  const net: Net = {}
  const seen = engine(on, { lines: 12 }, true, {}, net)
  withItems(seen)
  // update_ticket answers no acceptanceItems: the ticket the fake holds loses them as the move reaches it.
  net.during = async tool => {
    if (tool === 'update_ticket') delete (seen.server.find(t => t.key === 'TCK-143') as { acceptanceItems?: unknown }).acceptanceItems
    return undefined
  }
  await take($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'board' })
  await $.tool.call({ tool: 'mcp__plugin_tick-it_tickit__set_criterion_checked', tool_use_id: 'tu-tick', repository: 'acme/web-app', key: 'TCK-143', criterion: 'c2', checked: true } as never)
  const ui = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...TICKET })
  expect((await ui.find({ key: 'check-item-c1' }))?.text).toContain('[✓]')
  expect((await ui.find({ key: 'check-item-c2' }))?.text).toContain('[✓]')
  await ui.unmount()
})

test('each failing check shows with its lines and the count of the rest, on the terminal and the desktop', async ($, on) => {
  const many = Array.from({ length: 12 }, (_, i) => ({ name: `job ${i}`, result: 'failure', failure: `boom ${i}` }))
  const net: Net = { pullRequests: [pr('failure', [...FAILING, ...many])] }
  engine(on, { lines: 12 }, true, {}, net)
  await take($)
  await turn($, 't1')
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ plugin: 'tick-it', surface, ...TICKET })
    expect(await ui.find({ type: 'Text', text: 'FAILING CHECKS' })).toBeDefined()
    for (const text of ['unit', 'FAIL api/checkout/session.test.ts', 'expected 1, received 3', 'lint', 'job 7', 'boom 7', 'and 4 more failed']) expect(await ui.find({ type: 'Text', text })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^(build|job 8)$/ })).toBeUndefined()
    await ui.unmount()
  }
})

test('CI failing with no failing checks held says only that CI is failing', async ($, on) => {
  const net: Net = { pullRequests: [pr('failure')] }
  engine(on, { lines: 12 }, true, {}, net)
  await take($)
  await turn($, 't1')
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ plugin: 'tick-it', surface, ...TICKET })
    expect(await ui.find({ type: 'Text', text: '#12 draft · CI failing' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /FAILING CHECKS|more failed/ })).toBeUndefined()
    expect(await ui.find({ key: 'failing-checks' })).toBeUndefined()
    await ui.unmount()
  }
})

test('the three buttons show for the taken ticket, Fix with Claude only while CI is failing', async ($, on) => {
  const net: Net = { pullRequests: [pr('failure')] }
  engine(on, { lines: 12 }, true, {}, net)
  await take($)
  await turn($, 't1')
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ plugin: 'tick-it', surface, ...TICKET })
    const labels = surface === 'terminal' ? ['f: Fix with Claude', 'r: Re-run failed', 'g: Open PR on GitHub'] : ['Fix with Claude', 'Re-run failed', 'Open PR on GitHub']
    for (const [i, key] of ['fix-ci', 'rerun-ci', 'open-pr'].entries()) expect((await ui.find({ type: 'Button', key }))?.props).toMatchObject({ label: labels[i], hotkey: ['f', 'r', 'g'][i] })
    expect(await ui.find({ type: 'Link', text: 'Open PR on GitHub' })).toBeUndefined()
    await ui.unmount()
  }
  net.pullRequests = [pr('success')]
  await turn($, 't2')
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ plugin: 'tick-it', surface, ...TICKET })
    expect(await ui.find({ type: 'Button', key: 'fix-ci' })).toBeUndefined()
    expect(await ui.find({ type: 'Button', key: 'rerun-ci' })).toBeDefined()
    expect(await ui.find({ type: 'Button', key: 'open-pr' })).toBeDefined()
    await ui.unmount()
  }
})

test('another ticket has no pull request actions or output', async ($, on) => {
  const net: Net = { pullRequests: [pr('failure', FAILING)] }
  engine(on, { lines: 12 }, true, {}, net)
  await take($)
  await turn($, 't1')
  const board = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  await board.press({ key: 'open-TCK-147' })
  await board.unmount()
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ plugin: 'tick-it', surface, ...TICKET })
    expect(await ui.find({ type: 'Text', text: /TCK-147/ })).toBeDefined()
    expect(await ui.find({ type: 'Button', key: 'start-session' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /#12|FAILING CHECKS/ })).toBeUndefined()
    for (const key of ['fix-ci', 'rerun-ci', 'open-pr']) expect(await ui.find({ type: 'Button', key })).toBeUndefined()
    await ui.unmount()
  }
})

test('a taken ticket with no pull request has no pull request actions', async ($, on) => {
  engine(on, { lines: 12 }, true, {}, { pullRequests: [] })
  await take($)
  await turn($, 't1')
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ plugin: 'tick-it', surface, ...TICKET })
    expect(await ui.find({ type: 'Text', text: /Persist checkout step/ })).toBeDefined()
    for (const key of ['fix-ci', 'rerun-ci', 'open-pr']) expect(await ui.find({ type: 'Button', key })).toBeUndefined()
    await ui.unmount()
  }
})

test('the buttons of the ticket pane give the toasts the board pane gives', async ($, on) => {
  const gh = (argv: string[]) => (argv.join(' ').startsWith('gh pr view 12') ? { exitCode: 1, stdout: '', stderr: 'no such pull request' } : undefined)
  const net: Net = { pullRequests: [pr('failure')] }
  const seen = engine(on, { lines: 12, gh }, true, {}, net)
  await take($)
  await turn($, 't1')
  const toasts = async (requestId: 'tick-it-board' | 'tick-it-ticket', surface: 'terminal' | 'desktop') => {
    const ui = await $.ui.mount({ plugin: 'tick-it', surface, ...(requestId === 'tick-it-board' ? PANE : TICKET) })
    const said: (string | undefined)[] = []
    for (const key of ['fix-ci', 'rerun-ci', 'open-pr']) {
      const before = seen.toasts.length
      await ui.press({ key })
      expect(seen.toasts.length).toBe(before + 1)
      said.push(seen.toasts.at(-1))
    }
    await ui.unmount()
    return said
  }
  const board = await toasts('tick-it-board', 'terminal')
  for (const [i, words] of ['tick-it: asked Claude to fix the failing checks on #12.', 'tick-it: could not read the branch of #12: no such pull request', 'tick-it: could not open #12: no such pull request'].entries()) expect(board[i]).toContain(words)
  for (const surface of SURFACES) expect(await toasts('tick-it-ticket', surface)).toEqual(board)
})

test('CI turning failing opens the ticket pane on the taken ticket, whatever was last viewed, once per failure', async ($, on) => {
  const net: Net = { pullRequests: [pr('pending')] }
  const seen = engine(on, { lines: 12 }, true, {}, net)
  withItems(seen)
  await take($)
  await turn($, 't1')
  const board = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  await board.press({ key: 'open-TCK-147' })
  await board.unmount()
  const opened = () => seen.opened.filter(id => id === 'tick-it-ticket').length
  const before = opened()
  const boards = seen.opened.filter(id => id === 'tick-it-board').length
  // Claude ticked nothing, but a person did on the web: the pane reads the ticket again when it opens.
  Object.assign(seen.server.find(t => t.key === 'TCK-143')!, { acceptanceItems: ITEMS.map(i => ({ ...i, checked: true })) })
  net.pullRequests = [pr('failure', FAILING)]
  await turn($, 't2')
  expect(opened()).toBe(before + 1)
  expect(seen.opened.filter(id => id === 'tick-it-board').length).toBe(boards)
  const ui = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...TICKET })
  expect(await ui.find({ type: 'Text', text: /TCK-143 Persist/ })).toBeDefined()
  expect((await ui.find({ key: 'check-item-c2' }))?.text).toContain('[✓]')
  await ui.unmount()

  await turn($, 't3')
  expect(opened()).toBe(before + 1)

  // Failing anew, after it has left failing, opens it again.
  net.pullRequests = [pr('success')]
  await turn($, 't4')
  net.pullRequests = [pr('failure', FAILING)]
  await turn($, 't5')
  expect(opened()).toBe(before + 2)
})

test('the ticket being stewarded shows its pull request and failing checks, with no actions since it is no longer taken', async ($, on) => {
  const net: Net = { pullRequests: [pr('pending')] }
  const seen = engine(on, { lines: 12 }, true, PRINCIPAL_ONLY, net)
  await take($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  // After the review the pull request is read at each turn's end, the ticket no longer taken.
  net.pullRequests = [pr('failure', FAILING)]
  await turn($, 't2')
  await turn($, 't3')
  expect(seen.opened).toContain('tick-it-ticket')
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ plugin: 'tick-it', surface, ...TICKET })
    expect(await ui.find({ type: 'Text', text: '#12 draft · CI failing' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'expected 1, received 3' })).toBeDefined()
    for (const key of ['fix-ci', 'rerun-ci', 'open-pr', 'start-session']) expect(await ui.find({ type: 'Button', key })).toBeUndefined()
    await ui.unmount()
  }
})

test('a pull request read for the ticket taken before is not shown on the one taken now', async ($, on) => {
  engine(on, { lines: 12 }, true, {}, { pullRequests: [pr('failure', FAILING)] })
  await take($)
  await turn($, 't1')
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-147' })
  const board = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  await board.press({ key: 'open-TCK-147' })
  await board.unmount()
  const ui = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...TICKET })
  expect(await ui.find({ type: 'Text', text: /TCK-147/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /#12|FAILING CHECKS/ })).toBeUndefined()
  for (const key of ['fix-ci', 'rerun-ci', 'open-pr']) expect(await ui.find({ type: 'Button', key })).toBeUndefined()
  await ui.unmount()
})
