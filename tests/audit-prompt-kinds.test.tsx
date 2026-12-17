import { expect, test } from 'claude-code/testing'

import { PANE, PRINCIPAL, RUN, SKILLS, STARTED, engine, finishTurn, start, typed } from './helpers'
import type { Net } from './helpers'

// TCK-112: each call site of submitPrompt names its kind in the audit trail, never the prompt's text.
const kinds = (seen: ReturnType<typeof engine>) =>
  [...seen.audit.files.keys()].flatMap(f => seen.audit.entries(f)).filter(e => e.event === 'prompt-submitted').map(e => ({ kind: (e.why as { kind: string }).kind, why: (e.why as { why: string }).why }))
const home = (on: Parameters<typeof engine>[0]) => on('env.get', (_$, e) => ({ value: e.name === 'HOME' ? '/home/me' : undefined }))

test('the ticking prompt logs kind ticking and a fix round logs kind fix-round, both bounded', async ($, on) => {
  home(on)
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL)
  Object.assign(seen.server.find(t => t.key === 'TCK-143') ?? {}, { acceptanceItems: [{ id: 'c1', text: 'It saves', checked: false }] })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(kinds(seen)).toContainEqual({ kind: 'ticking', why: 'bounded' })
  await $.turn.complete(finishTurn(undefined, 'Nothing met yet.'))
  await $.turn.complete(finishTurn('agent-2', 'BLOCKING: api/a.ts:4 no test\nVERDICT: changes'))
  expect(kinds(seen)).toContainEqual({ kind: 'fix-round', why: 'bounded' })
  expect(JSON.stringify([...seen.audit.files.values()])).not.toContain('not ticked')
})

test('a breakdown offer logs kind breakdown', async ($, on) => {
  home(on)
  const net: Net = {}
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL, net)
  await start($)
  await $.prompt.submit(typed(STARTED.replace('TCK-151', 'TCK-143')))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  net.reportInstructions = ['Tick-it suggests breaking TCK-143 down: its last 3 review rounds in a row each ended with blocking findings. Do not start another fix round.']
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: still wrong'))
  await $.turn.complete(finishTurn(undefined, 'Tried to fix it.'))
  expect(kinds(seen)).toContainEqual({ kind: 'breakdown', why: 'bounded' })
})

test('r in the pane logs kind pane-r why person', async ($, on) => {
  home(on)
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL)
  await start($)
  await $.prompt.submit(typed(STARTED.replace('TCK-151', 'TCK-143')))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: still wrong'))
  const ui = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  await ui.press({ key: 'stop-stewarding' })
  await $.turn.complete(finishTurn(undefined, 'Fixed it.'))
  await ui.press({ key: 'review-again' })
  expect(kinds(seen)).toContainEqual({ kind: 'pane-r', why: 'person' })
  await ui.unmount()
})

test('f in the pane logs kind pane-f why person', async ($, on) => {
  home(on)
  const net: Net = { pullRequests: [{ number: 12, state: 'open', draft: false, ci: 'failure' }] }
  const seen = engine(on, { lines: 12 }, true, {}, net)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.turn.complete({ turnId: 't1', reason: 'answer', answer: 'ok', durationMs: 1 } as never)
  const ui = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  await ui.press({ key: 'fix-ci' })
  expect(kinds(seen)).toContainEqual({ kind: 'pane-f', why: 'person' })
  await ui.unmount()
})

const REQUEST = 'mcp__plugin_tick-it_tickit__request_review'
const ANSWER = 'Tick-it session s_abc12345: continue TCK-151 in acme/web-app.\nApproval request ar_1 (Saved card picker) was answered: confirmed. Items: page v2. Outcome: carry on.'

test('an approval answer handed over with no turn running logs kind approval, never its text', async ($, on) => {
  home(on)
  const waits: (() => void)[] = []
  on('clock.every', () => new Promise<{ value: undefined }>(resolve => waits.push(() => resolve({ value: undefined }))) as never)
  on('session.end', () => ({ sessionId: 's' }) as never)
  const instructions: string[] = []
  const seen = engine(on, { lines: 0 }, true, SKILLS, { reportInstructions: instructions })
  await start($)
  await $.prompt.submit(typed(STARTED))
  await $.tool.call({ tool: REQUEST, tool_use_id: 'tu-r', repository: 'acme/web-app', key: 'TCK-151', session: 's_abc12345' } as never)
  await $.turn.complete(finishTurn(undefined, 'Asked for approval.'))
  // The heartbeat timer's wait (TCK-136) is not the approval timer's.
  waits.shift()
  instructions.push(ANSWER)
  waits.shift()?.()
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(kinds(seen)).toContainEqual({ kind: 'approval', why: 'gate-open' })
  expect(JSON.stringify([...seen.audit.files.values()])).not.toContain('Saved card picker')
})

test('a prompt submitted between turns is not credited to the next turn end', async ($, on) => {
  home(on)
  const net: Net = { pullRequests: [{ number: 12, state: 'open', draft: false, ci: 'failure' }] }
  const seen = engine(on, { lines: 12 }, true, {}, net)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.turn.complete({ turnId: 't1', reason: 'answer', answer: 'ok', durationMs: 1 } as never)
  const ui = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  await ui.press({ key: 'fix-ci' })
  await $.prompt.submit(typed('a person types'))
  await $.turn.complete({ turnId: 't2', reason: 'answer', answer: 'ok', durationMs: 1 } as never)
  const ended = [...seen.audit.files.keys()].flatMap(f => seen.audit.entries(f)).filter(e => e.event === 'turn-ended').at(-1)
  expect(ended).toMatchObject({ why: { prompt: 'none', promptResult: 'none' } })
  await ui.unmount()
})
