import { expect, test } from 'claude-code/testing'

import { SKILLS, RUN, engine, finishTurn, start, STARTED, typed, reports } from './helpers'

/** The mocked clock: each `clock.every` wait stays pending until the test lets a minute pass (TCK-136). */
const minutes = (on: Parameters<typeof engine>[0]) => {
  const waits: { ms: number; pass: () => void }[] = []
  on('clock.every', (_$, e) => new Promise<{ value: undefined }>(resolve => waits.push({ ms: (e as { ms: number }).ms, pass: () => resolve({ value: undefined }) })) as never)
  return {
    waits,
    pass: async () => {
      waits.shift()?.pass()
      await new Promise(resolve => setTimeout(resolve, 20))
    },
  }
}
const beats = (seen: Parameters<typeof reports>[0]) => reports(seen).filter(r => r.heartbeat !== undefined)
const tool = ($: Parameters<Parameters<typeof test>[1]>[0], name: string, id: string) => $.tool.call({ tool: name, tool_use_id: id, file_path: '/x/a.ts', content: 'a', command: 'ls' } as never)

async function running($: Parameters<Parameters<typeof test>[1]>[0], on: Parameters<typeof engine>[0], net: Parameters<typeof engine>[4] = {}) {
  const seen = engine(on, { lines: 0 }, true, SKILLS, net)
  const clock = minutes(on)
  await start($)
  await $.prompt.submit(typed(STARTED))
  return { seen, clock }
}

test('while a turn runs, each minute sends one heartbeat with the session status and its last summary unchanged', async ($, on) => {
  const { seen, clock } = await running($, on)
  expect(clock.waits.map(w => w.ms)).toEqual([60_000])
  const summary = reports(seen).at(-1)?.summary
  await tool($, 'Bash', 'b1')
  await clock.pass()
  expect(beats(seen)).toHaveLength(1)
  expect(beats(seen)[0]).toMatchObject({ session: 's_abc12345', repository: 'acme/web-app', status: 'working', summary, heartbeat: { commands: 1 } })
})

test('the counts are the tool calls, writes, commands and running review subagents since the previous heartbeat', async ($, on) => {
  const { seen, clock } = await running($, on)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  expect(seen.spawned.length).toBeGreaterThan(0)
  await tool($, 'Write', 'w1')
  await tool($, 'Edit', 'w2')
  await tool($, 'Bash', 'b1')
  await tool($, 'Read', 'r1')
  await clock.pass()
  expect(beats(seen)[0]?.heartbeat).toEqual({ toolCalls: 4, filesWritten: 2, commands: 1, subagentsRunning: seen.spawned.length })
  // The next heartbeat counts from the previous one.
  await tool($, 'Bash', 'b2')
  await clock.pass()
  await clock.pass()
  expect(beats(seen)[1]?.heartbeat).toMatchObject({ toolCalls: 1, filesWritten: 0, commands: 1 })
})

test('with every count zero nothing is sent until 5 minutes have passed, then one', async ($, on) => {
  const { seen, clock } = await running($, on)
  await clock.pass()
  await clock.pass()
  expect(beats(seen)).toHaveLength(0)
  seen.advance(300_000)
  await clock.pass()
  expect(beats(seen)).toHaveLength(1)
  expect(beats(seen)[0]?.heartbeat).toEqual({ toolCalls: 0, filesWritten: 0, commands: 0, subagentsRunning: 0 })
  await clock.pass()
  expect(beats(seen)).toHaveLength(1)
})

test('it sends nothing once the turn has ended', async ($, on) => {
  const { seen, clock } = await running($, on)
  await $.turn.complete(finishTurn(undefined, 'Built it.'))
  await tool($, 'Bash', 'b1')
  await clock.pass()
  expect(beats(seen)).toHaveLength(0)
})

test('it sends nothing after a halt answer', async ($, on) => {
  const { seen, clock } = await running($, on, { reportAnswers: [{}, { halt: 'Released by a person' }] })
  await tool($, 'Bash', 'b1')
  await clock.pass()
  expect(beats(seen)).toHaveLength(1)
  expect(reports(seen).at(-1)).toMatchObject({ status: 'stopped' })
  await tool($, 'Bash', 'b2')
  await clock.pass()
  expect(beats(seen)).toHaveLength(1)
})

test('an instruction in a heartbeat answer is kept for the turn end, not dropped', async ($, on) => {
  const instructions: string[] = []
  const { seen, clock } = await running($, on, { reportInstructions: instructions })
  instructions.push('Tick-it session s_abc12345: merge the base into the branch.')
  await tool($, 'Bash', 'b1')
  await clock.pass()
  expect(beats(seen)).toHaveLength(1)
  await $.turn.complete(finishTurn(undefined, 'Built it.'))
  expect(seen.submitted.join('\n')).toContain('merge the base into the branch')
})

test('a refused or failed send does not throw, adds no prompt, and the next tick tries again', async ($, on) => {
  const net = { reportFails: 0 }
  const { seen, clock } = await running($, on, net)
  const submitted = seen.submitted.length
  net.reportFails = 1
  await tool($, 'Bash', 'b1')
  await clock.pass()
  await tool($, 'Bash', 'b2')
  await clock.pass()
  expect(beats(seen)).toHaveLength(2)
  expect(seen.submitted).toHaveLength(submitted)
})

test('a refusal that names the heartbeat field stops the timer for the session', async ($, on) => {
  const { seen, clock } = await running($, on, { heartbeatRefusal: 'Unknown field: heartbeat' })
  await tool($, 'Bash', 'b1')
  await clock.pass()
  expect(beats(seen)).toHaveLength(1)
  expect(clock.waits).toHaveLength(0)
  await $.turn.complete(finishTurn(undefined, 'Done a bit.'))
  await $.prompt.submit(typed('go on'))
  await tool($, 'Bash', 'b2')
  await clock.pass()
  expect(beats(seen)).toHaveLength(1)
})

test('it sends nothing once the session is done', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true)
  const clock = minutes(on)
  await start($)
  await $.prompt.submit(typed(STARTED))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  expect(reports(seen).at(-1)?.status).toBe('done')
  await tool($, 'Bash', 'b1')
  await clock.pass()
  await clock.pass()
  expect(beats(seen)).toHaveLength(0)
})

test('it sends nothing once the session is stopped by the steward', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, { '.tick-it/skills/principal/SKILL.md': SKILLS['.tick-it/skills/principal/SKILL.md'] ?? '' })
  const clock = minutes(on)
  await start($)
  await $.prompt.submit(typed(STARTED.replace('TCK-151', 'TCK-143')))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'Looks fine to me.'))
  await $.turn.complete(finishTurn(seen.spawned.at(-1)?.agentId, 'Still no verdict.'))
  expect(reports(seen).at(-1)?.status).toBe('stopped')
  // A person types again: a turn runs, but the session stays stopped.
  await $.prompt.submit(typed('go on'))
  await tool($, 'Bash', 'b1')
  await clock.pass()
  await clock.pass()
  expect(beats(seen)).toHaveLength(0)
})

test('once the session has ended, the timer sends nothing', async ($, on) => {
  on('session.end', () => ({ sessionId: 's' }) as never)
  const { seen, clock } = await running($, on)
  await $.session.end({ reason: 'exit' } as never)
  await tool($, 'Bash', 'e1')
  await clock.pass()
  expect(beats(seen)).toHaveLength(0)
})
