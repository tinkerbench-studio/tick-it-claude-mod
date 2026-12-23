import { expect, test } from 'claude-code/testing'

import { PRINCIPAL_ONLY, RUN, STARTED, engine, finishTurn, reports, start, typed } from './helpers'
import type { Net, Seen } from './helpers'

type $ = Parameters<Parameters<typeof test>[1]>[0]
type On = Parameters<typeof engine>[0]

const ownHold = (session: string, status: unknown) => `Its latest session (${session}) is ${String(status)}, not done.`
const movedDone = (seen: Seen) => seen.ticketCalls.some(c => c.tool === 'update_ticket' && c.args.status === 'Done')

/** Tick-it's hold as it reads it: this session's status, as last reported, until that is done; `after` answers from then on. */
const holdFrom = (seen: Seen, key: string, sent: string[], session: string, after: () => string | undefined = () => undefined) =>
  Object.defineProperty(seen.server.find(t => t.key === key) ?? {}, 'reviewState', {
    enumerable: true,
    get: () => {
      const heldBack = sent.at(-1) === 'done' ? after() : sent.includes('done') ? ownHold(session, sent.at(-1)) : ownHold(session, 'reviewing')
      return heldBack === undefined ? {} : { heldBack }
    },
  })

/** A clean round on the taken TCK-143. `during` sees each call, with the statuses reported so far. */
const cleanRound = async ($: $, on: On, during?: (tool: string, sent: string[]) => Promise<unknown> | undefined, after?: () => string | undefined, extra: Net = {}) => {
  on('clock.every', () => new Promise<{ value: undefined }>(() => undefined) as never)
  const sent: string[] = []
  const net: Net = {
    ...extra,
    during: (tool, args) => {
      if (tool === 'report_session') sent.push(String(args.status))
      return during?.(tool, sent)
    },
  }
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL_ONLY, net)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  holdFrom(seen, 'TCK-143', sent, 's_taken12345', after)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  return { seen, sent }
}

test('a turn-end check-in while a clean round is settling sends nothing over its done, and the round ends clean', async ($, on) => {
  let checkedIn = false
  const { seen, sent } = await cleanRound($, on, (tool, so) => {
    if (checkedIn || tool !== 'get_ticket' || !so.includes('done')) return undefined
    checkedIn = true
    return $.turn.complete(finishTurn(undefined, 'ok'))
  })
  expect(checkedIn).toBe(true)
  expect(sent.slice(sent.indexOf('done'))).not.toContain('reviewing')
  expect(movedDone(seen)).toBe(true)
  expect(String(reports(seen).at(-1)?.summary)).toContain('Clean after 1 round')
})

test('once the round has settled, the next round reports the session reviewing again', async ($, on) => {
  const { sent } = await cleanRound($, on, undefined, () => '1 acceptance criterion is not ticked.')
  const before = sent.length
  await $.command.run({ ...RUN, command: 'tick-it', args: 'steward TCK-143' })
  expect(sent.slice(before)).toContain('reviewing')
})

for (const [when, reads] of [['clears after a second done', 1], ['still names only this session after that', Infinity]] as const) {
  test(`a hold naming only this session's unfinished status that ${when} does not stop a clean round`, async ($, on) => {
    let left: number = reads
    const { seen, sent } = await cleanRound($, on, undefined, () => (left-- > 0 ? ownHold('s_taken12345', 'reviewing') : undefined))
    expect(sent).not.toContain('stopped')
    expect(movedDone(seen)).toBe(true)
    expect(reports(seen).filter(r => String(r.summary).includes('checking whether'))).toHaveLength(2)
    expect(String(reports(seen).at(-1)?.summary)).toContain('Clean after 1 round')
  })
}

for (const status of ['starting', 'working', 'fixing', 'waiting']) {
  test(`a hold saying only that this session is ${status} does not stop a clean round`, async ($, on) => {
    const { seen } = await cleanRound($, on, undefined, () => ownHold('s_taken12345', status))
    expect(movedDone(seen)).toBe(true)
  })
}

test('a done Tick-it refuses is sent once, and the round stops with the refusal as its reason', async ($, on) => {
  const refusal = 'The pull request is behind its base.'
  const { seen } = await cleanRound($, on, undefined, () => ownHold('s_taken12345', 'reviewing'), { doneRefusal: refusal })
  expect(movedDone(seen)).toBe(false)
  expect(reports(seen).filter(r => r.status === 'done')).toHaveLength(1)
  expect(reports(seen).at(-1)?.status).toBe('stopped')
  expect(reports(seen).at(-1)?.summary).toBe(`Not clean: Tick-it holds TCK-143 back: it refused the done report: ${refusal}`)
})

test('with a question open, a refused done that goes as waiting still stops a clean round with the refusal', async ($, on) => {
  const refusal = 'The pull request is behind its base.'
  on('clock.every', () => new Promise<{ value: undefined }>(() => undefined) as never)
  const sent: string[] = []
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL_ONLY, {
    doneRefusal: refusal,
    during: (tool, args) => void (tool === 'report_session' && sent.push(String(args.status))),
  })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  Object.defineProperty(seen.server.find(t => t.key === 'TCK-143') ?? {}, 'reviewState', { enumerable: true, get: () => ({ heldBack: ownHold('s_taken12345', sent.includes('waiting') ? 'waiting' : 'reviewing') }) })
  await $.tool.call({ tool: 'mcp__plugin_tick-it_tickit__ask_question', tool_use_id: 'tu-ask', repository: 'acme/web-app', key: 'TCK-143', session: 's_taken12345', text: 'Which one?' } as never)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(sent).toContain('waiting')
  expect(movedDone(seen)).toBe(false)
  expect(reports(seen).some(r => String(r.summary) === `Not clean: Tick-it holds TCK-143 back: it refused the done report: ${refusal}`)).toBe(true)
})

for (const [why, hold] of [
  ['an open blocking finding', 'A reviewer’s latest run did not finish or found something required.'],
  ['an unticked criterion', '1 acceptance criterion is not ticked.'],
  ['another session', ownHold('s_other999999', 'reviewing')],
  ['this session stopped', ownHold('s_taken12345', 'stopped')],
] as const) {
  test(`a hold for ${why} still stops a clean round with that reason`, async ($, on) => {
    const { seen } = await cleanRound($, on, undefined, () => hold)
    expect(movedDone(seen)).toBe(false)
    expect(reports(seen).at(-1)?.status).toBe('stopped')
    expect(reports(seen).at(-1)?.summary).toBe(`Not clean: Tick-it holds TCK-143 back: ${hold}`)
  })
}

for (const [status, hold] of [['done', undefined], ['stopped', '1 acceptance criterion is not ticked.']] as const) {
  test(`a heartbeat that falls due during the ${status} report sends no reviewing status after it`, async ($, on) => {
    const waits: (() => void)[] = []
    on('clock.every', (_$, e) => new Promise<{ value: undefined }>(resolve => ((e as { ms: number }).ms === 60_000 ? waits.push(() => resolve({ value: undefined })) : undefined)) as never)
    const sent: { status: string; beat: boolean }[] = []
    let fell = false
    const net: Net = {
      during: (tool, args) => {
        if (tool !== 'report_session') return undefined
        sent.push({ status: String(args.status), beat: args.heartbeat !== undefined })
        if (fell || args.status !== status) return undefined
        fell = true
        waits.shift()?.()
        return new Promise(resolve => setTimeout(resolve, 50))
      },
    }
    const seen = engine(on, { lines: 10 }, true, PRINCIPAL_ONLY, net)
    await start($)
    await $.prompt.submit(typed(STARTED))
    Object.defineProperty(seen.server.find(t => t.key === 'TCK-151') ?? {}, 'reviewState', { enumerable: true, value: hold === undefined ? {} : { heldBack: hold } })
    await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
    // Something done since the turn began, so the beat is not a quiet one.
    await $.tool.call({ tool: 'Bash', tool_use_id: 'b1', command: 'ls' } as never)
    await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
    expect(fell).toBe(true)
    expect(sent.slice(sent.findIndex(s => s.status === status)).filter(s => s.status === 'reviewing')).toEqual([])
  })
}
