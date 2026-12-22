// Tick-it's tools under every name a session gives them (TCK-161).
import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { BAND, PANE, RUN, STARTED, engine, finishTurn, reports, start, typed, PRINCIPAL_ONLY } from './helpers'

const ID = '2d5c2c0f-a406-4aec-82f0-9378724d470d'
const SERVERS = ['Tick_It', 'Tick-It', 'claude_ai_Tick_It', 'plugin_tick-it_tickit', ID]
const OWN = ['record_runs', 'report_session', 'report_review_agents']

/** The session's tools: the server's, `names` of them. */
const listing = (on: On, server: string, names: string[]) => on('tool.list', () => ({ value: names.map(name => ({ name: `mcp__${server}__${name}`, description: name, mcp: true })) }))
const update = (server: string, id: string, change: Record<string, unknown>) => ({ tool: `mcp__${server}__update_ticket`, tool_use_id: id, repository: 'acme/web-app', key: 'TCK-147', ...change }) as never

for (const server of SERVERS) {
  test(`a ticket Claude takes through mcp__${server}__update_ticket is taken, shown in the band and stewarded`, async ($, on) => {
    const seen = engine(on, { lines: 12 }, true, PRINCIPAL_ONLY)
    listing(on, server, ['update_ticket', ...OWN])
    await start($)
    const taken = await $.tool.call(update(server, 'tu-1', { status: 'In progress', assignee: 'me' }))
    const context = 'context' in taken ? (taken.context ?? []) : []
    expect(context[0]).toBe('tick-it: TCK-147 is yours.')
    expect(context[1]).toContain('Timeouts fall back to unvalidated')
    const band = await $.ui.mount({ plugin: 'tick-it', surface: 'desktop', ...BAND })
    expect(await band.find({ type: 'Text', text: 'TCK-147' })).toBeDefined()
    await band.unmount()
    await $.tool.call(update(server, 'tu-2', { status: 'In review' }))
    await $.turn.complete(finishTurn(undefined, 'Done.'))
    expect(seen.spawned.map(a => a.description)).toEqual(['tick-it review: principal on TCK-147, round 1'])
  })

  test(`the guard refuses Claude the mod's own tools on ${server}`, async ($, on) => {
    engine(on, { lines: 12 })
    listing(on, server, ['update_ticket', ...OWN])
    await start($)
    for (const tool of OWN) expect((await $.tool.check({ tool: `mcp__${server}__${tool}`, input: {} })).decision).toBe('deny')
  })
}

// The other hooks on Claude's own Tick-it calls, each by its effect, under the two kinds of name the old pattern missed.
for (const server of ['Tick_It', ID]) {
  const call = (tool: string, id: string, input: Record<string, unknown>) => ({ tool: `mcp__${server}__${tool}`, tool_use_id: id, repository: 'acme/web-app', ...input }) as never
  const all = ['update_ticket', 'request_review', 'ask_question', 'set_criterion_checked', 'add_criterion_note', 'set_needs_human', ...OWN]

  test(`request_review on ${server} reports the session waiting`, async ($, on) => {
    const seen = engine(on, { lines: 0 })
    listing(on, server, all)
    await start($)
    await $.prompt.submit(typed(STARTED))
    await $.tool.call(call('request_review', 'tu-r', { key: 'TCK-151', session: 's_abc12345' }))
    expect(reports(seen).at(-1)?.status).toBe('waiting')
  })

  test(`ask_question on ${server} is noted: the turn's end reports the session waiting for its answer`, async ($, on) => {
    const seen = engine(on, { lines: 0 })
    listing(on, server, all)
    await start($)
    await $.prompt.submit(typed(STARTED))
    await $.tool.call(call('ask_question', 'tu-q', { key: 'TCK-151', session: 's_abc12345', text: 'Which store?' }))
    await $.turn.complete(finishTurn(undefined, 'I asked which store to use.'))
    expect(reports(seen).at(-1)).toMatchObject({ status: 'done', summary: 'Asked a question on TCK-151; waiting for the answer.' })
  })

  for (const tool of ['set_criterion_checked', 'add_criterion_note']) {
    test(`a stopped session in the answer of ${tool} on ${server} is shown in the pane`, async ($, on) => {
      engine(on, { lines: 10 }, true, PRINCIPAL_ONLY, { toolResult: JSON.stringify({ sessionStopped: { reason: 'Its latest session is stopped, not done' } }) })
      listing(on, server, all)
      await start($)
      await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
      await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
      await $.tool.call(call(tool, 'tu-c', { key: 'TCK-143' }))
      const pane = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
      expect(await pane.find({ type: 'Text', text: /Tick-it says its session is stopped/ })).toBeDefined()
      await pane.unmount()
    })
  }

  test(`set_needs_human decide-finding on ${server} during a fix stops the review`, async ($, on) => {
    engine(on, { lines: 10 }, true, PRINCIPAL_ONLY)
    listing(on, server, all)
    await start($)
    await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
    await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
    await $.turn.complete(finishTurn('agent-1', 'BLOCKING: a.ts:1 wrong'))
    await $.tool.call(call('set_needs_human', 'tu-n', { key: 'TCK-143', kind: 'decide-finding', note: 'Recommend accepted.' }))
    const pane = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
    expect(await pane.find({ type: 'Text', text: /Claude recommends accepting a finding after round 1/ })).toBeDefined()
    await pane.unmount()
  })
}

test('update_ticket on a server that is not Tick-it is left alone, whichever of its tools share a name', async ($, on) => {
  const seen = engine(on, { lines: 12 })
  listing(on, 'tracker', ['update_ticket', 'record_runs'])
  on('tool.check', () => ({ decision: 'allow' as const }))
  await start($)
  const calls = seen.ticketCalls.length
  const ran = await $.tool.call(update('tracker', 'tu-1', { status: 'In progress', assignee: 'me' }))
  expect('context' in ran ? ran.context : undefined).toBeUndefined()
  expect(seen.ticketCalls.length).toBe(calls)
  expect((await $.tool.check({ tool: 'mcp__tracker__record_runs', input: {} })).decision).toBe('allow')
})

test('a tool list that cannot be read leaves a server with no Tick-it in its name alone', async ($, on) => {
  const seen = engine(on, { lines: 12 })
  on('tool.list', () => {
    throw new Error('no list')
  })
  await start($)
  const calls = seen.ticketCalls.length
  await $.tool.call(update(ID, 'tu-1', { status: 'In progress', assignee: 'me' }))
  expect(seen.ticketCalls.length).toBe(calls)
})
