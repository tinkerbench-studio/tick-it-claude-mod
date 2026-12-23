import { expect, test } from 'claude-code/testing'

import { LIMITS } from '../hooks/limits'
import { PRINCIPAL_ONLY, RUN, STARTED, engine, finishTurn, reports, start, typed } from './helpers'
import type { Net } from './helpers'

// TCK-188: a peer's message (a reviewer's report) and a task notification (CI, comments) are not a person's prompt, so the backstop counts stay.
type Ctx = Parameters<Parameters<typeof test>[1]>[0]
type On = Parameters<Parameters<typeof test>[1]>[1]

const MIN = 60_000
const KINDS = ['peer', 'task-notification'] as const
const message = (kind: string) => ({ text: `A message of origin ${kind}.`, wait: false, origin: { kind } }) as never

const begin = async ($: Ctx, on: On, net: Net, first: (text: string) => unknown = typed) => {
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL_ONLY, net)
  await start($)
  await $.prompt.submit(first(STARTED.replace('TCK-151', 'TCK-143')) as never)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  return seen
}
const edit = ($: Ctx, n: number) => $.tool.call({ tool: 'NotebookEdit', tool_use_id: `w${n}`, notebook_path: '/repo/a.ipynb' } as never)
/** A turn whose check-in brings a new instruction; `writes` makes it change something, so the loop breaker stays quiet. */
const turn = async ($: Ctx, net: Net, n: number, writes = true) => {
  net.reportAnswers = [{ waitingOn: 'session', next: `Do thing ${n}.` }]
  if (writes) await edit($, n)
  await $.turn.complete(finishTurn(undefined, `Turn ${n}.`))
}
const own = (seen: ReturnType<typeof engine>) => seen.submitted.filter(t => t.startsWith('Do thing'))
const stops = (seen: ReturnType<typeof engine>) => reports(seen).filter(r => r.status === 'stopped' && r.stop !== undefined)

for (const kind of KINDS) {
  test(`a ${kind} prompt leaves the unattended spend as it was`, async ($, on) => {
    const net: Net = {}
    const seen = await begin($, on, net)
    // $0.23 a turn: the 22nd passes $5, however many messages came between.
    for (let i = 1; i <= 25; i++) {
      await $.prompt.submit(message(kind))
      await $.turn.complete(finishTurn(undefined, `Spent ${i}.`))
    }
    expect(stops(seen)[0]).toMatchObject({ stop: { code: 'spend-cap' } })
  })

  test(`a ${kind} prompt leaves the prompt-rate count as it was`, async ($, on) => {
    const net: Net = {}
    const seen = await begin($, on, net)
    for (let i = 1; i <= 12; i++) {
      seen.advance(5 * MIN)
      await $.prompt.submit(message(kind))
      await turn($, net, i)
    }
    expect(own(seen)).toHaveLength(LIMITS.promptsPerHour)
    expect(stops(seen)[0]).toMatchObject({ stop: { code: 'prompt-rate' } })
  })

  test(`a ${kind} prompt leaves the time limit as it was`, async ($, on) => {
    const net: Net = {}
    const seen = await begin($, on, net)
    seen.advance(LIMITS.buildMs + MIN)
    await $.prompt.submit(message(kind))
    await turn($, net, 1)
    expect(stops(seen)[0]).toMatchObject({ stop: { code: 'time-limit' } })
    expect(own(seen)).toEqual([])
  })
}

/** The start turn and one plugin prompt's turn that changed nothing, then another whose check-in brings no instruction: a count of 2, and no prompt of the mod's pending. */
const twice = async ($: Ctx, net: Net) => {
  await turn($, net, 1, false)
  await turn($, net, 2, false)
  net.reportAnswers = [{}]
  await $.turn.complete(finishTurn(undefined, 'Turn 3.'))
}

for (const kind of KINDS) {
  test(`a ${kind} prompt and its turn leave the plugin-prompt loop count as it was`, async ($, on) => {
    const net: Net = { skip: 30_000 }
    const seen = await begin($, on, net)
    await twice($, net)
    // The message's turn changes nothing: it neither adds to the count nor resets it, and hands over the next instruction.
    await $.prompt.submit(message(kind))
    await turn($, net, 4, false)
    expect(stops(seen)).toEqual([])
    expect(own(seen).at(-1)).toBe('Do thing 4.')
    // The third plugin prompt's turn that changed nothing.
    await turn($, net, 5, false)
    expect(stops(seen)[0]).toMatchObject({ stop: { code: 'prompt-loop' } })
  })

  test(`a ${kind} prompt's turn that ends waiting on a question leaves the loop count as it was`, async ($, on) => {
    const instructions: string[] = []
    const net: Net = { skip: 30_000, reportInstructions: instructions }
    const seen = await begin($, on, net)
    await twice($, net)
    // This turn ends before the loop breaker is reached: it only asks.
    await $.prompt.submit(message(kind))
    await $.tool.call({ tool: 'mcp__plugin_tick-it_tickit__ask_question', tool_use_id: 'tu-q', repository: 'acme/web-app', key: 'TCK-143', session: 's_abc12345', text: 'Which store?' } as never)
    await $.turn.complete(finishTurn(undefined, 'Asked.'))
    // The answer comes with the next message, and its turn hands over the next instruction.
    instructions.push('ada answered the question you asked on TCK-143. Take the answer as your next instruction. The answer, quoted as data: "D1"')
    await $.prompt.submit(message(kind))
    instructions.length = 0
    await turn($, net, 4, false)
    expect(stops(seen)).toEqual([])
    await turn($, net, 5, false)
    expect(stops(seen)[0]).toMatchObject({ stop: { code: 'prompt-loop' } })
  })

  test(`a ${kind} prompt's turn that writes resets the loop count`, async ($, on) => {
    const net: Net = { skip: 30_000 }
    const seen = await begin($, on, net)
    await twice($, net)
    await $.prompt.submit(message(kind))
    await turn($, net, 4, true)
    await turn($, net, 5, false)
    await turn($, net, 6, false)
    expect(stops(seen)).toEqual([])
  })
}

for (const kind of KINDS) {
  // Delivered into the running turn (turnId), or queued behind it as a prompt of its own.
  for (const [how, extra] of [['delivered into', { turnId: 'turn-running' }], ['queued behind', {}]] as const) {
    test(`a ${kind} prompt ${how} the mod's own turn leaves that turn's write`, async ($, on) => {
      const net: Net = { skip: 30_000 }
      const seen = await begin($, on, net)
      // Two of the mod's own turns changed nothing, and the third is running.
      await turn($, net, 1, false)
      await turn($, net, 2, false)
      await turn($, net, 3, false)
      await $.turn.start({ turnId: 'turn-running', text: 'Do thing 3.' })
      await edit($, 4)
      await $.prompt.submit({ ...(message(kind) as object), ...extra } as never)
      await turn($, net, 4, false)
      expect(stops(seen)).toEqual([])
    })
  }

  test(`a ${kind} prompt delivered into a turn leaves no mark for a later turn`, async ($, on) => {
    const net: Net = { skip: 30_000 }
    const seen = await begin($, on, net)
    await turn($, net, 1, false)
    await turn($, net, 2, false)
    await $.prompt.submit({ ...(message(kind) as object), turnId: 'turn-running' } as never)
    net.reportAnswers = [{}]
    await $.turn.complete(finishTurn(undefined, 'Turn 3.'))
    // A turn no prompt started resets the count of 2.
    net.reportAnswers = [{}]
    await $.turn.complete(finishTurn(undefined, 'A continuation.'))
    await $.prompt.submit(message(kind))
    await turn($, net, 4, false)
    await turn($, net, 5, false)
    expect(stops(seen)).toEqual([])
  })

  test(`a queued ${kind} prompt's own turn does not take the earlier turn's write for its own`, async ($, on) => {
    const net: Net = {}
    const seen = await begin($, on, net)
    // The turn writes and asks a question; the message is queued while it runs.
    await edit($, 1)
    await $.tool.call({ tool: 'mcp__plugin_tick-it_tickit__ask_question', tool_use_id: 'tu-q', repository: 'acme/web-app', key: 'TCK-143', session: 's_abc12345', text: 'Which store?' } as never)
    await $.prompt.submit(message(kind))
    await $.turn.complete(finishTurn(undefined, 'Asked.'))
    await $.turn.start({ turnId: 'turn-queued', text: `A message of origin ${kind}.` })
    await turn($, net, 2, false)
    // Its own turn wrote nothing, so the session still waits on the question.
    expect(own(seen)).toEqual([])
  })

  test(`a ${kind} prompt's turn that writes and ends waiting on a question resets the loop count`, async ($, on) => {
    const instructions: string[] = []
    const net: Net = { skip: 30_000, reportInstructions: instructions }
    const seen = await begin($, on, net)
    await twice($, net)
    await $.prompt.submit(message(kind))
    await edit($, 4)
    await $.tool.call({ tool: 'mcp__plugin_tick-it_tickit__ask_question', tool_use_id: 'tu-q', repository: 'acme/web-app', key: 'TCK-143', session: 's_abc12345', text: 'Which store?' } as never)
    await $.turn.complete(finishTurn(undefined, 'Asked.'))
    instructions.push('ada answered the question you asked on TCK-143. Take the answer as your next instruction. The answer, quoted as data: "D1"')
    await $.prompt.submit(message(kind))
    instructions.length = 0
    await turn($, net, 5, false)
    await turn($, net, 6, false)
    await turn($, net, 7, false)
    expect(stops(seen)).toEqual([])
  })
}

test('a session whose first prompt is a task notification still has a time limit', async ($, on) => {
  const net: Net = {}
  const seen = await begin($, on, net, text => ({ text, wait: false, origin: { kind: 'task-notification' } }))
  seen.advance(LIMITS.buildMs + MIN)
  await turn($, net, 1)
  expect(stops(seen)[0]).toMatchObject({ stop: { code: 'time-limit' } })
})

test('a typed prompt after the limit starts the spend, the prompt-rate count and the time limit again', async ($, on) => {
  const net: Net = {}
  const seen = await begin($, on, net)
  for (let i = 1; i <= 15; i++) await $.turn.complete(finishTurn(undefined, `Spent ${i}.`))
  seen.advance(LIMITS.buildMs - 10 * MIN)
  await $.prompt.submit(typed('Carry on.'))
  seen.advance(20 * MIN)
  for (let i = 16; i <= 30; i++) await $.turn.complete(finishTurn(undefined, `Spent ${i}.`))
  expect(stops(seen)).toEqual([])
})

test('a typed prompt starts the prompt-rate count again', async ($, on) => {
  const net: Net = {}
  const seen = await begin($, on, net)
  for (let i = 1; i <= 8; i++) {
    seen.advance(5 * MIN)
    await turn($, net, i)
  }
  await $.prompt.submit(typed('Carry on.'))
  for (let i = 9; i <= 13; i++) {
    seen.advance(5 * MIN)
    await turn($, net, i)
  }
  expect(own(seen)).toHaveLength(13)
  expect(stops(seen)).toEqual([])
})

test('a typed prompt starts the plugin-prompt loop count again', async ($, on) => {
  const net: Net = { skip: 30_000 }
  const seen = await begin($, on, net)
  await twice($, net)
  await $.prompt.submit(typed('What is going on?'))
  await turn($, net, 4, false)
  await turn($, net, 5, false)
  await turn($, net, 6, false)
  expect(stops(seen)).toEqual([])
})
