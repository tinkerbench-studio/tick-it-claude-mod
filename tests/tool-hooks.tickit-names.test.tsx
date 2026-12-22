import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { BAND, COMPOSE, engine, start, typed } from './helpers'

const ID = '7f3c9a1e-52d4-4b8e-9c10-2a6f5d0b8e41'
/** Each name a session gives Tick-it's server. */
const SERVERS = ['Tick_It', 'Tick-It', ID, 'plugin_tick-it_tickit']

/** The tools the session lists: the connector's id-named server has Tick-it's, another has only an update_ticket and its like. */
const listed = (on: On) =>
  on('tool.list', () => ({
    value: [
      ...['update_ticket', 'report_session', 'get_mod_config', 'record_runs', 'report_review_agents'].map(t => `mcp__${ID}__${t}`),
      ...['update_ticket', 'report_session', 'record_runs', 'report_review_agents'].map(t => `mcp__linear__${t}`),
    ].map(name => ({ name, description: '', mcp: true })),
  }))

const take = (server: string) => ({ tool: `mcp__${server}__update_ticket`, tool_use_id: 'tu-1', repository: 'acme/web-app', key: 'TCK-147', status: 'In progress', assignee: 'me' }) as never

for (const server of SERVERS) {
  test(`update_ticket on the server ${server} takes the ticket: the brief and the band`, async ($, on) => {
    engine(on, { lines: 12 })
    listed(on)
    await start($)
    const taken = await $.tool.call(take(server))
    const context = 'context' in taken ? (taken.context ?? []) : []
    expect(context[0]).toBe('tick-it: TCK-147 is yours.')
    expect(context[1]).toContain('Timeouts fall back to unvalidated')
    expect((await $.prompt.compose(COMPOSE)).sections.some(s => s.id === 'tick-it:brief' && s.text.includes('TCK-147'))).toBe(true)
    const ui = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...BAND })
    expect(await ui.find({ type: 'Text', text: '12 lines · est. XS' })).toBeDefined()
    await ui.unmount()
  })

  for (const tool of ['record_runs', 'report_review_agents', 'report_session']) {
    test(`the guard refuses Claude's ${tool} on the server ${server}`, async ($, on) => {
      const seen = engine(on, { lines: 0 })
      listed(on)
      on('tool.check', () => ({ decision: 'allow' as const }))
      await start($)
      await $.prompt.submit(typed('Tick-it session s_abc12345: work on TCK-151 in acme/web-app.'))
      const calls = seen.ticketCalls.length
      const verdict = await $.tool.check({ tool: `mcp__${server}__${tool}`, input: { session: 's_abc12345', status: 'done' } })
      expect(verdict.decision).toBe('deny')
      expect(seen.ticketCalls.length).toBe(calls)
    })
  }
}

test("another server's update_ticket is left alone, and its report_session and record_runs are not refused", async ($, on) => {
  const seen = engine(on, { lines: 12 })
  listed(on)
  on('tool.check', () => ({ decision: 'allow' as const }))
  await start($)
  const calls = seen.ticketCalls.length
  const taken = await $.tool.call(take('linear'))
  expect('context' in taken ? (taken.context ?? []) : []).toEqual([])
  expect(seen.ticketCalls.length).toBe(calls)
  expect((await $.prompt.compose(COMPOSE)).sections.some(s => s.id === 'tick-it:brief')).toBe(false)
  for (const tool of ['record_runs', 'report_review_agents', 'report_session']) {
    expect((await $.tool.check({ tool: `mcp__linear__${tool}`, input: {} })).decision).toBe('allow')
  }
})

test("the id-named server's other Tick-it tools are heard too: request_review reports the session waiting", async ($, on) => {
  const seen = engine(on, { lines: 0 })
  listed(on)
  await start($)
  await $.prompt.submit(typed('Tick-it session s_abc12345: work on TCK-151 in acme/web-app.'))
  await $.tool.call({ tool: `mcp__${ID}__request_review`, tool_use_id: 'tu-r', repository: 'acme/web-app', key: 'TCK-151', session: 's_abc12345' } as never)
  expect(seen.ticketCalls.filter(c => c.tool === 'report_session').at(-1)?.args).toMatchObject({ status: 'waiting' })
})
