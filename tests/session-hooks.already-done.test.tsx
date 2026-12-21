import { expect, test } from 'claude-code/testing'

import { engine, finishTurn, reports, start, STARTED, typed } from './helpers'
import type { Net } from './helpers'

const toDone = { tool: 'mcp__plugin_tick-it_tickit__update_ticket', tool_use_id: 'tu-1', repository: 'acme/web-app', key: 'TCK-151', status: 'Done', reason: 'Already done on main' } as never

for (const [name, net] of [
  ['is reported done, not working', {}],
  // Tick-it down for the first done report: the next turn's end sends it again.
  ['sends its done report again when the first one did not get through', { reportFails: 1 }],
] as [string, Net][]) {
  test(`a build session that took the already-done outcome ${name}`, async ($, on) => {
    const seen = engine(on, { lines: 0 }, true, {}, net)
    const down = net.reportFails ?? 0
    net.reportFails = 0
    await start($)
    await $.prompt.submit(typed(STARTED))
    await $.tool.call(toDone)
    // The mock of Tick-it keeps the status the ticket was taken with: the move Claude made is set here.
    seen.server.find(t => t.key === 'TCK-151')!.status = 'Done'
    net.reportFails = down
    await $.turn.complete(finishTurn(undefined, 'Already done on main.'))
    if (down > 0) await $.turn.complete(finishTurn(undefined, 'Nothing left to do.'))
    // A later turn has nothing more to report: the ticket was released.
    await $.turn.complete(finishTurn(undefined, 'Goodbye.'))
    expect(reports(seen).map(r => [r.status, r.summary])).toEqual([
      ['working', 'Took TCK-151.'],
      ['done', 'Already done on main.'],
      ...(down > 0 ? [['done', 'Nothing left to do.']] : []),
    ])
  })
}
