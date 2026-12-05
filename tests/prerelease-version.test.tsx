import { expect, test } from 'claude-code/testing'

import { MOD_VERSION_TEST_KEY } from '../hooks/state'
import { RUN, SKILLS, engine, finishTurn, reports, start } from './helpers'
import type { Net } from './helpers'

const PRERELEASE = '0.50.44-pre.2'
const prerelease = { [MOD_VERSION_TEST_KEY]: PRERELEASE }

test('a prerelease build sends its whole version as modVersion to get_mod_config', async ($, on) => {
  const net: Net = { modConfig: {} }
  const seen = engine(on, { lines: 10, stored: prerelease }, true, {}, net)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  const asked = seen.ticketCalls.filter(c => c.tool === 'get_mod_config')
  expect(asked.length).toBeGreaterThan(0)
  for (const c of asked) expect(c.args.modVersion).toBe(PRERELEASE)
})

test('a prerelease build sends its whole version as modVersion on every report_session call', async ($, on) => {
  const seen = engine(on, { lines: 12, stored: prerelease }, true, SKILLS)
  await start($)
  await $.tool.call({ tool: 'mcp__plugin_tick-it_tickit__update_ticket', tool_use_id: 'tu-1', repository: 'acme/web-app', key: 'TCK-147', status: 'In progress', assignee: 'me' } as never)
  await $.turn.complete(finishTurn(undefined, 'Wrapped the client.'))
  const sent = reports(seen)
  expect(sent.length).toBeGreaterThan(0)
  for (const r of sent) expect(r.modVersion).toBe(PRERELEASE)
})
