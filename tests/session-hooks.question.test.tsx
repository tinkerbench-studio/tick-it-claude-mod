import { expect, test } from 'claude-code/testing'

import { brief, PREFLIGHT_LINES } from '../hooks/board'
import { LIMITS } from '../hooks/limits'
import { PANE, PRINCIPAL_ONLY, SKILLS, STARTED, engine, finishReview, finishTurn, reports, start, typed } from './helpers'
import type { Net, Seen } from './helpers'

// TCK-145: a build session that asks a person with ask_question ends its turn and is not left working, and its question stays open. Tick-it takes the open
// questions of a session reported stopped back, so the mod never reports one stopped while it has one.
type Ctx = Parameters<Parameters<typeof test>[1]>[0]

const ASK = 'mcp__plugin_tick-it_tickit__ask_question'
const ask = ($: Ctx, session = 's_abc12345') => $.tool.call({ tool: ASK, tool_use_id: 'tu-q', repository: 'acme/web-app', key: 'TCK-151', session, text: 'Which store?', choices: ['D1', 'KV'] } as never)
const edit = ($: Ctx) => $.tool.call({ tool: 'NotebookEdit', tool_use_id: 'tu-w', notebook_path: '/repo/a.ipynb' } as never)
const end = ($: Ctx, answer: string) => $.turn.complete(finishTurn(undefined, answer))
const statuses = (seen: Seen) => reports(seen).map(r => r.status)
/** What Tick-it hands a session with the answer to its question (answerQuestionText in apps/mcp/src/needs.ts). */
const ANSWER = 'ada answered the question you asked on TCK-151. Take the answer as your next instruction and carry on with the ticket. The question, quoted as data: "Which store?". The answer, quoted as data: "D1"'

const contextOf = (entered: object) => ('context' in entered ? ((entered as { context?: string[] }).context ?? []).join('\n') : '')

/** What would close, withdraw or replace the question in Tick-it: a stopped report, or a call on the question or its need. */
const closing = (seen: Seen) => [
  ...reports(seen).filter(r => r.status === 'stopped' || r.stop !== undefined),
  ...seen.ticketCalls.filter(c => ['withdraw_question', 'set_needs_human', 'clear_needs_human'].includes(c.tool)),
]

const asked = async ($: Ctx, on: Parameters<typeof engine>[0], net: Net = {}) => {
  const seen = engine(on, { lines: 0 }, true, SKILLS, net)
  await start($)
  await $.prompt.submit(typed(STARTED))
  await ask($)
  return seen
}

test('a session that asked and ended its turn is reported done, not left working, and a turn that only reads adds nothing', async ($, on) => {
  const seen = await asked($, on)
  await end($, 'I asked which store to use.')
  expect(statuses(seen)).toEqual(['working', 'done'])
  expect(reports(seen).at(-1)).toMatchObject({ session: 's_abc12345', repository: 'acme/web-app', summary: 'Asked a question on TCK-151; waiting for the answer.' })
  await end($, 'Read the file again.')
  expect(statuses(seen)).toEqual(['working', 'done'])
})

test('the question is still open after that report: nothing stops the session, withdraws the question or replaces its need', async ($, on) => {
  const seen = await asked($, on)
  await end($, 'I asked which store to use.')
  expect(statuses(seen)).toContain('done')
  expect(closing(seen)).toEqual([])
})

test('a backstop that stops the session while its question is open reports it done, so the question is not withdrawn', async ($, on) => {
  const seen = engine(on, { lines: 0 }, true, SKILLS)
  await start($)
  await $.prompt.submit(typed(STARTED))
  await ask($)
  // The asking turn is the one that passes the time limit.
  seen.advance(LIMITS.buildMs + 60_000)
  await end($, 'I asked which store to use.')
  expect(statuses(seen)).not.toContain('stopped')
  expect(statuses(seen).at(-1)).toBe('done')
  expect(closing(seen)).toEqual([])
})

test('a question another session asked, or one Tick-it refused, leaves the turn end reporting working', async ($, on) => {
  on('tool.call', { tool: ASK }, (_$, e) => ((e as { text?: string }).text === 'Which store?' && (e as { session?: string }).session === 's_abc12345' ? { result: 'refused', isError: true } : { result: 'ok' }))
  const seen = engine(on, { lines: 0 }, true, SKILLS)
  await start($)
  await $.prompt.submit(typed(STARTED))
  await ask($)
  await ask($, 's_other123')
  // Past the report throttle, so the turn's end says what the session is.
  seen.advance(60_000)
  await end($, 'Carried on.')
  expect(statuses(seen)).toEqual(['working', 'working'])
})

test('a prompt after the question reports working, which brings the answer; the session is then working as before', async ($, on) => {
  const instructions: string[] = []
  const seen = await asked($, on, { reportInstructions: instructions })
  await end($, 'I asked which store to use.')
  instructions.push(ANSWER)
  const next = await $.prompt.submit(typed('Carry on.'))
  expect(contextOf(next)).toContain(ANSWER)
  expect(statuses(seen)).toEqual(['working', 'done', 'working'])
  await end($, 'Read the answer.')
  // Handed over once, with the prompt that brought it.
  expect(seen.submitted.filter(t => t.includes(ANSWER))).toEqual([])
  expect(statuses(seen)).not.toContain('stopped')
  expect(statuses(seen).filter(s => s === 'done')).toHaveLength(1)
})

test('a later turn that brings no answer and does no work reports done again', async ($, on) => {
  const seen = await asked($, on)
  await end($, 'I asked which store to use.')
  await $.prompt.submit(typed('Is it answered?'))
  await end($, 'Not yet.')
  expect(statuses(seen)).toEqual(['working', 'done', 'working', 'done'])
})

test('a later turn that does work ends the wait', async ($, on) => {
  const seen = await asked($, on)
  await end($, 'I asked which store to use.')
  await $.prompt.submit(typed('Do the other half meanwhile.'))
  await edit($)
  await end($, 'Did it.')
  expect(statuses(seen).filter(s => s === 'done')).toHaveLength(1)
  expect(statuses(seen).at(-1)).toBe('working')
})

test('a done report Tick-it refuses leaves the session waiting, and the answer that arrives idle goes to Claude', async ($, on) => {
  const instructions: string[] = []
  // Each clock.every wait stays pending until the test lets the minute pass.
  const waits: (() => void)[] = []
  on('clock.every', () => new Promise<{ value: undefined }>(resolve => waits.push(() => resolve({ value: undefined }))) as never)
  on('session.end', () => ({ sessionId: 's' }) as never)
  const seen = await asked($, on, { doneRefusal: 'TCK-151’s pull request conflicts with its base.', reportInstructions: instructions })
  await end($, 'I asked which store to use.')
  expect(statuses(seen)).toEqual(['working', 'done', 'waiting'])
  // The heartbeat timer ended with the turn: its pending wait is not the answer timer's.
  waits.shift()
  instructions.push(ANSWER)
  waits.shift()?.()
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(seen.submitted.filter(t => t.includes('answered the question you asked on TCK-151'))).toHaveLength(1)
  expect(closing(seen)).toEqual([])
})

test('a backstop on the asking turn with done refused leaves the session waiting, not working', async ($, on) => {
  const seen = await asked($, on, { doneRefusal: 'TCK-151’s pull request conflicts with its base.' })
  seen.advance(LIMITS.buildMs + 60_000)
  await end($, 'I asked which store to use.')
  expect(statuses(seen).at(-1)).toBe('waiting')
  expect(closing(seen)).toEqual([])
})

test('done refused again for the same head still ends waiting, and nothing is reported stopped', async ($, on) => {
  const seen = await asked($, on, { doneRefusal: 'TCK-151’s pull request conflicts with its base.' })
  await end($, 'I asked which store to use.')
  await $.prompt.submit(typed('Is it answered?'))
  await end($, 'Not yet.')
  expect(statuses(seen).filter(s => s === 'done')).toHaveLength(2)
  expect(statuses(seen).at(-1)).toBe('waiting')
  expect(closing(seen)).toEqual([])
})

test('a done report that does not get through is kept and sent again', async ($, on) => {
  const net: Net = {}
  const seen = await asked($, on, net)
  net.reportUnreachable = 1
  await end($, 'I asked which store to use.')
  await end($, 'Read the file again.')
  await start($)
  expect(statuses(seen).filter(s => s === 'done')).toHaveLength(2)
})

test('a question asked in a fix turn starts no further review round until the session does work again', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL_ONLY)
  await start($)
  await $.prompt.submit(typed(STARTED))
  await finishReview($)
  await end($, 'Built it.')
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: wrong\nVERDICT: changes'))
  expect(seen.spawned).toHaveLength(1)
  await ask($)
  await end($, 'Which way should the fix go?')
  expect(seen.spawned).toHaveLength(1)
  expect(statuses(seen).at(-1)).toBe('done')
  await $.prompt.submit(typed('D1. Carry on.'))
  await edit($)
  await end($, 'Fixed it.')
  expect(seen.spawned).toHaveLength(2)
})

/** A fix turn of round 1 that has asked a question and not yet ended. */
const askedFixing = async ($: Ctx, on: Parameters<typeof engine>[0], net: Net = {}) => {
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL_ONLY, net)
  await start($)
  await $.prompt.submit(typed(STARTED))
  await finishReview($)
  await end($, 'Built it.')
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: wrong\nVERDICT: changes'))
  await ask($)
  return seen
}

test('an answer that comes with the prompt after a fix turn’s question is with Claude before the next round starts', async ($, on) => {
  const instructions: string[] = []
  const seen = await askedFixing($, on, { reportInstructions: instructions })
  await end($, 'Which way should the fix go?')
  instructions.push(ANSWER)
  const next = await $.prompt.submit(typed('Is it answered?'))
  expect(contextOf(next)).toContain(ANSWER)
  expect(seen.spawned).toHaveLength(1)
  await edit($)
  await end($, 'Fixed it.')
  expect(seen.spawned).toHaveLength(2)
})

test('an answer that comes with the asking fix turn’s own report is submitted before any round, once', async ($, on) => {
  const instructions: string[] = []
  const seen = await askedFixing($, on, { reportInstructions: instructions })
  instructions.push(ANSWER)
  await end($, 'Which way should the fix go?')
  expect(seen.spawned).toHaveLength(1)
  expect(seen.submitted.filter(t => t.includes(ANSWER))).toHaveLength(1)
  expect(statuses(seen).at(-1)).toBe('working')
  await edit($)
  await end($, 'Fixed it.')
  expect(seen.spawned).toHaveLength(2)
  expect(seen.submitted.filter(t => t.includes(ANSWER))).toHaveLength(1)
})

test('an answer that arrives in a heartbeat during a fix turn is submitted before the next round starts', async ($, on) => {
  const instructions: string[] = []
  const waits: (() => void)[] = []
  on('clock.every', () => new Promise<{ value: undefined }>(resolve => waits.push(() => resolve({ value: undefined }))) as never)
  on('session.end', () => ({ sessionId: 's' }) as never)
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL_ONLY, { reportInstructions: instructions })
  await start($)
  await $.prompt.submit(typed(STARTED))
  await finishReview($)
  await end($, 'Built it.')
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: wrong\nVERDICT: changes'))
  await $.prompt.submit(typed('Fix it.'))
  await ask($)
  await edit($)
  instructions.push(ANSWER)
  seen.advance(60_000)
  waits.splice(0).forEach(pass => pass())
  await new Promise(resolve => setTimeout(resolve, 20))
  await end($, 'Asked, and fixed what I could.')
  expect(seen.spawned).toHaveLength(1)
  expect(seen.submitted.filter(t => t.includes(ANSWER))).toHaveLength(1)
  await end($, 'Read the answer.')
  expect(seen.spawned).toHaveLength(2)
})

test('an answer handed over as a turn-end instruction is not attached to that prompt a second time', async ($, on) => {
  const instructions: string[] = []
  const seen = await asked($, on, { reportInstructions: instructions })
  // The asking turn did other work too, and a later one brings the answer with its turn-end report.
  await end($, 'I asked which store to use.')
  await $.prompt.submit(typed('Do the other half meanwhile.'))
  await edit($)
  instructions.push(ANSWER)
  seen.advance(60_000)
  await end($, 'Did it.')
  expect(seen.submitted.filter(t => t.includes(ANSWER))).toHaveLength(1)
  expect(seen.contexts.filter(c => c.includes(ANSWER))).toEqual([])
})

test('Tick-it repeating that no review has seen the head, with a question open, sends one report a turn end and stops nothing', async ($, on) => {
  const net: Net = {}
  const seen = await asked($, on, net)
  // On every answer, and then none, so a loop ends instead of running on.
  net.reportAnswers = [...Array.from({ length: 20 }, () => ({ instructions: ['The head abc123 is one no review has seen.'] })), {}]
  await end($, 'I asked which store to use.')
  await $.prompt.submit(typed('Answered yet?'))
  await end($, 'Not yet.')
  expect(statuses(seen)).toEqual(['working', 'done', 'working', 'done'])
  expect(closing(seen)).toEqual([])
})

test('r while a fix turn’s question is parked starts a turn, and the round starts when it ends', async ($, on) => {
  const seen = await askedFixing($, on)
  await end($, 'Which way should the fix go?')
  const ui = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  const before = seen.submitted.length
  await ui.press({ key: 'review-again' })
  expect(seen.submitted).toHaveLength(before + 1)
  expect(seen.spawned).toHaveLength(1)
  await end($, 'Stopped.')
  expect(seen.spawned).toHaveLength(2)
  expect(closing(seen)).toEqual([])
})

test('r while the asking fix turn is still running starts the round when it ends', async ($, on) => {
  const seen = await askedFixing($, on)
  const ui = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  const before = seen.submitted.length
  await ui.press({ key: 'review-again' })
  expect(seen.submitted).toHaveLength(before)
  await end($, 'Which way should the fix go?')
  expect(seen.spawned).toHaveLength(2)
})

test('the stop button ends the wait: the turn end does not report done over the person’s stop, and r starts a round again', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL_ONLY)
  await start($)
  await $.prompt.submit(typed(STARTED))
  await finishReview($)
  await end($, 'Built it.')
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: wrong\nVERDICT: changes'))
  await ask($)
  const ui = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  await ui.press({ key: 'stop-stewarding' })
  await end($, 'Which way should the fix go?')
  expect(statuses(seen).at(-1)).toBe('stopped')
  expect(statuses(seen)).not.toContain('done')
  const before = seen.submitted.length
  await ui.press({ key: 'review-again' })
  // The fix turn is over, so r has a turn to start the next round from.
  expect(seen.submitted).toHaveLength(before + 1)
})

test('the brief says to carry on with an answer ask_question returns, and otherwise to end the turn without report_session, which the hook refuses a build session', async ($, on) => {
  on('tool.check', () => ({ decision: 'allow' as const }))
  await asked($, on)
  expect((await $.tool.check({ tool: 'mcp__plugin_tick-it_tickit__report_session', input: { session: 's_abc12345', status: 'stopped' } })).decision).toBe('deny')
  const text = brief({ id: 'TCK-2', title: 'Two', epic: 'E', size: 'XS' as const, status: 'Ready' as const, acceptance: ['a'] })
  const lines = [text.split('\n').find(l => l.startsWith('To ask a person a question')) ?? '', PREFLIGHT_LINES.find(l => l.startsWith('- open-decision')) ?? '']
  expect(lines[0]).toContain('When the call returns an answer (the person filled its form in your session), carry on with it. Otherwise end your turn')
  expect(lines[1]).toContain('When the call returns an answer, go on as proceed with that decision; otherwise end your turn')
  for (const line of lines) {
    expect(line).toContain('call ask_question')
    expect(line).toContain('end your turn')
    expect(line).toContain('do not call report_session')
    expect(line).not.toContain('report_session stopped')
  }
})

// TCK-155: ask_question can show a form and return the answer in the same call; such a question is not one the session waits on.
/** ask_question's result, as Tick-it gives it (`form` is left out when no form was shown). */
const result = (form?: 'answered' | 'declined' | 'cancelled') => JSON.stringify({ question: 'q_1', ticket: { key: 'TCK-151' }, ...(form === undefined ? {} : { form }), ...(form === 'answered' ? { answer: 'D1' } : {}) })

test('a turn whose ask_question returned an answer is not reported done: it ends working, as any other turn', async ($, on) => {
  const seen = await asked($, on, { toolResult: result('answered') })
  // Past the report throttle, so the turn's end says what the session is.
  seen.advance(60_000)
  await end($, 'Asked, was answered, and carried on.')
  expect(statuses(seen)).toEqual(['working', 'working'])
})

test('a fix turn whose question was answered in the call starts the next review round when it ends', async ($, on) => {
  const seen = await askedFixing($, on, { toolResult: result('answered') })
  await end($, 'Fixed it as answered.')
  expect(seen.spawned).toHaveLength(2)
  expect(statuses(seen)).not.toContain('done')
})

for (const form of ['declined', 'cancelled', undefined] as const)
  test(`a turn whose ask_question returned no answer (form ${form ?? 'not shown'}) is still reported done`, async ($, on) => {
    const seen = await asked($, on, { toolResult: result(form) })
    await end($, 'I asked which store to use.')
    expect(statuses(seen)).toEqual(['working', 'done'])
  })

test('a question asked again in a later turn and answered in the call ends the wait on the earlier one', async ($, on) => {
  const net: Net = { toolResult: result('cancelled') }
  const seen = await asked($, on, net)
  await end($, 'I asked which store to use.')
  await $.prompt.submit(typed('Ask me again.'))
  net.toolResult = result('answered')
  await ask($)
  seen.advance(60_000)
  await end($, 'Answered; carried on.')
  expect(statuses(seen).filter(s => s === 'done')).toHaveLength(1)
  expect(statuses(seen).at(-1)).toBe('working')
})

test('an answered question does not end the wait on one the same turn asked and has no answer to', async ($, on) => {
  const net: Net = { toolResult: result('cancelled') }
  const seen = await asked($, on, net)
  net.toolResult = result('answered')
  await ask($)
  await end($, 'One answered, one open.')
  expect(statuses(seen).at(-1)).toBe('done')
})

test('an answer in a result of content blocks is read the same', async ($, on) => {
  on('tool.call', { tool: ASK }, () => ({ result: [{ type: 'text', text: result('answered') }] }) as never)
  const seen = await asked($, on)
  seen.advance(60_000)
  await end($, 'Asked, was answered, and carried on.')
  expect(statuses(seen)).toEqual(['working', 'working'])
})

// TCK-162: a form nobody fills in time ends ask_question as an error, though Tick-it has stored the question.
const TIMEOUT = 'tool "ask_question" timed out after 60s. The server asked the user a question, and no answer came before the time limit.'
const REFUSAL = 'TCK-151 has no session s_abc12345.'
/** Tick-it's list_sessions answer: this session and the question it asked, in the given state. */
const stored = (state: 'open' | 'answered') => [{ id: 's_abc12345', questions: [{ id: 'q_1', text: 'Which store?', state }] }]
/** ask_question ends as this error; every other tool is the engine's. */
const failing = (on: Parameters<typeof engine>[0], error: string) => on('tool.call', { tool: ASK }, () => ({ result: error, isError: true }) as never)

test('a fix turn whose ask_question timed out with the question stored is parked on it: done, no fix prompt and no next round', async ($, on) => {
  failing(on, TIMEOUT)
  const seen = await askedFixing($, on, { sessions: stored('open') })
  const before = seen.submitted.length
  await end($, 'Which way should the fix go?')
  expect(statuses(seen).at(-1)).toBe('done')
  expect(reports(seen).at(-1)).toMatchObject({ summary: 'Asked a question on TCK-151; waiting for the answer.' })
  expect(seen.submitted).toHaveLength(before)
  expect(seen.spawned).toHaveLength(1)
  expect(closing(seen)).toEqual([])
})

test('the answer to a question whose form timed out goes to Claude, and the next round then starts', async ($, on) => {
  failing(on, TIMEOUT)
  const instructions: string[] = []
  const seen = await askedFixing($, on, { sessions: stored('open'), reportInstructions: instructions })
  await end($, 'Which way should the fix go?')
  instructions.push(ANSWER)
  const next = await $.prompt.submit(typed('Is it answered?'))
  expect(contextOf(next)).toContain(ANSWER)
  expect(seen.spawned).toHaveLength(1)
  await end($, 'Read the answer; nothing to change.')
  expect(seen.spawned).toHaveLength(2)
})

test('an ask_question Tick-it refused stored nothing, so the fix turn is not parked and the next round starts', async ($, on) => {
  failing(on, REFUSAL)
  const seen = await askedFixing($, on, { sessions: [{ id: 's_abc12345', questions: [] }] })
  await end($, 'Carried on.')
  expect(statuses(seen)).not.toContain('done')
  expect(seen.spawned).toHaveLength(2)
})

test('a question asked while the reviewers run, its form timed out: no fix prompt is sent and no next round starts', async ($, on) => {
  failing(on, TIMEOUT)
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL_ONLY, { sessions: stored('open') })
  await start($)
  await $.prompt.submit(typed(STARTED))
  await finishReview($)
  await end($, 'Built it.')
  await ask($)
  await end($, 'I asked who should finish it.')
  expect(statuses(seen).at(-1)).toBe('done')
  const before = seen.submitted.length
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: wrong\nVERDICT: changes'))
  expect(seen.submitted).toHaveLength(before)
  await $.prompt.submit(typed('Anything yet?'))
  await end($, 'Waiting for the answer.')
  expect(seen.spawned).toHaveLength(1)
  expect(statuses(seen).at(-1)).toBe('done')
})

test('a timed-out question already answered on the ticket is not waited on: a report brings the answer before the next round', async ($, on) => {
  failing(on, TIMEOUT)
  const instructions: string[] = []
  const net: Net = { sessions: stored('answered'), reportInstructions: instructions }
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL_ONLY, net)
  await start($)
  await $.prompt.submit(typed(STARTED))
  await finishReview($)
  await end($, 'Built it.')
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: wrong\nVERDICT: changes'))
  instructions.push(ANSWER)
  await ask($)
  await end($, 'The form timed out.')
  expect(statuses(seen)).not.toContain('done')
  expect(seen.submitted.filter(t => t.includes(ANSWER))).toHaveLength(1)
  expect(seen.spawned).toHaveLength(1)
})

test('with Tick-it’s sessions unreadable, the time-out’s own message still parks the session', async ($, on) => {
  failing(on, TIMEOUT)
  const seen = await askedFixing($, on)
  await end($, 'Which way should the fix go?')
  expect(statuses(seen).at(-1)).toBe('done')
  expect(seen.spawned).toHaveLength(1)
})

test('with Tick-it’s sessions unreadable, another error parks nothing', async ($, on) => {
  failing(on, REFUSAL)
  const seen = await askedFixing($, on)
  await end($, 'Carried on.')
  expect(statuses(seen)).not.toContain('done')
  expect(seen.spawned).toHaveLength(2)
})

test('a refused ask_question leaves an earlier question with other words out of it: nothing is parked or collected', async ($, on) => {
  failing(on, REFUSAL)
  const questions = [{ id: 'q_1', text: 'Which queue?', state: 'open' }, { id: 'q_2', text: 'Which region?', state: 'answered' }]
  const seen = await askedFixing($, on, { sessions: [{ id: 's_abc12345', questions }] })
  await end($, 'Carried on.')
  expect(statuses(seen)).not.toContain('done')
  expect(reports(seen).filter(r => r.summary === 'Continuing; the question was answered.')).toEqual([])
  expect(seen.spawned).toHaveLength(2)
})

test('an ask_question of another session that timed out parks nothing', async ($, on) => {
  failing(on, TIMEOUT)
  const seen = engine(on, { lines: 0 }, true, SKILLS)
  await start($)
  await $.prompt.submit(typed(STARTED))
  await ask($, 's_other123')
  seen.advance(60_000)
  await end($, 'Carried on.')
  expect(statuses(seen)).toEqual(['working', 'working'])
})

// TCK-169: reviewers still running when the asking turn ends must not send their fix prompt to a session waiting on a person.
const FIX = 'Round 1 review of TCK-151 found 1 blocking finding.'
const fixPrompts = (seen: Seen) => seen.submitted.filter(t => t.includes(FIX))

/** A turn that asked while round 1's reviewer runs, has ended, and the reviewer has then answered with a blocking finding. */
const settledWhileAsked = async ($: Ctx, on: Parameters<typeof engine>[0], net: Net = {}) => {
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL_ONLY, net)
  await start($)
  await $.prompt.submit(typed(STARTED))
  await finishReview($)
  await end($, 'Built it.')
  await $.prompt.submit(typed('Anything to decide?'))
  await ask($)
  await end($, 'Which way should this go?')
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: wrong\nVERDICT: changes'))
  return seen
}

test('a round that settles while a question is open sends no fix prompt, and the session stays reported done', async ($, on) => {
  const seen = await settledWhileAsked($, on)
  expect(fixPrompts(seen)).toEqual([])
  expect(statuses(seen).at(-1)).toBe('done')
  expect(statuses(seen)).not.toContain('fixing')
  await $.prompt.submit(typed('Is it answered?'))
  await end($, 'Not yet.')
  expect(fixPrompts(seen)).toEqual([])
  expect(seen.spawned).toHaveLength(1)
})

test('the held findings reach Claude once the question is answered, once, and the next round follows the fix', async ($, on) => {
  const instructions: string[] = []
  const seen = await settledWhileAsked($, on, { reportInstructions: instructions })
  instructions.push(ANSWER)
  const next = await $.prompt.submit(typed('Is it answered?'))
  expect(contextOf(next)).toContain(ANSWER)
  await end($, 'Read the answer.')
  expect(fixPrompts(seen)).toHaveLength(1)
  expect(fixPrompts(seen)[0]).toContain('[principal] BLOCKING: wrong')
  expect(seen.spawned).toHaveLength(1)
  await edit($)
  await end($, 'Fixed it.')
  expect(fixPrompts(seen)).toHaveLength(1)
  expect(seen.spawned).toHaveLength(2)
})

test('a round that settles before the asking turn ends holds its fix prompt too', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL_ONLY)
  await start($)
  await $.prompt.submit(typed(STARTED))
  await finishReview($)
  await end($, 'Built it.')
  await $.prompt.submit(typed('Anything to decide?'))
  await ask($)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: wrong\nVERDICT: changes'))
  await end($, 'Which way should this go?')
  expect(fixPrompts(seen)).toEqual([])
  expect(statuses(seen).at(-1)).toBe('done')
})

test('the notice of a round whose fix waits on the open question says to answer it, once', async ($, on) => {
  const seen = await settledWhileAsked($, on)
  const texts = () => seen.notices.map(n => n.content[0]?.text ?? '')
  expect(texts()).toHaveLength(1)
  expect(texts()[0]).toContain('TCK-151 review round 1: fixes asked for. Blocking findings: 1.')
  expect(texts()[0]).toContain('What you need to do: answer the open question; Claude is asked after it.')
})

test('r sends the findings held for an open question, after an s stop too', async ($, on) => {
  const seen = await settledWhileAsked($, on)
  const ui = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  await ui.press({ key: 'stop-stewarding' })
  expect(fixPrompts(seen)).toEqual([])
  await ui.press({ key: 'review-again' })
  expect(fixPrompts(seen)).toHaveLength(1)
})

for (const form of ['timed out', 'answered'] as const)
  test(`a round that settles while the ask_question form is showing holds its fix prompt (form ${form})`, async ($, on) => {
    const whileShowing: number[] = []
    let submitted = () => 0
    on('tool.call', { tool: ASK }, async () => {
      await $.turn.complete(finishTurn('agent-1', 'BLOCKING: wrong\nVERDICT: changes'))
      whileShowing.push(submitted())
      return (form === 'answered' ? { result: result('answered') } : { result: TIMEOUT, isError: true }) as never
    })
    const seen = engine(on, { lines: 10 }, true, PRINCIPAL_ONLY, { sessions: stored('open') })
    submitted = () => fixPrompts(seen).length
    await start($)
    await $.prompt.submit(typed(STARTED))
    await finishReview($)
    await end($, 'Built it.')
    await $.prompt.submit(typed('Anything to decide?'))
    await ask($)
    await end($, 'Asked.')
    expect(whileShowing).toEqual([0])
    // Answered in the form, the turn's end sends it; timed out, it stays held.
    expect(fixPrompts(seen)).toHaveLength(form === 'answered' ? 1 : 0)
    expect(seen.spawned).toHaveLength(1)
  })
