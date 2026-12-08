import { expect, test } from 'claude-code/testing'

import { ONE_PUSH } from '../hooks/register'
import { RUN, SKILLS, cleanRoundWith, engine, finishTurn, start } from './helpers'
import type { Net } from './helpers'

// TCK-121: a round's fixes are one push. The second sentence is tinkerbench-studio/tick-it#TCK-1924's ONE_PUSH_LINE (apps/mcp/src/sessions.ts) word for word.
const ASKS = ['Fix every finding of the round', 'run the repository\'s checks once', 'Commit a round of review fixes as you make them and push once, after the repository’s checks pass locally; a push that resolves a merge conflict, and one that fixes a failing check, may go on its own.', 'a push is never held back'.replace('a', 'A'), 'never amended or force-pushed']

const expectOnePush = (prompt: string | undefined) => {
  expect(prompt).toContain(ONE_PUSH)
  for (const ask of ASKS) expect(prompt).toContain(ask)
  expect(prompt?.match(/push once/g)).toHaveLength(1)
}

test('reviewer findings only: the fix prompt asks for every fix, the checks once and one push', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, SKILLS, {})
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: wrong'))
  await $.turn.complete(finishTurn('agent-2', 'VERDICT: clean', 'claude-sonnet-5-5'))
  expectOnePush(seen.submitted[0])
  expect(seen.submitted[0]).not.toContain('[ci]')
})

test('reviewer findings, then a [ci] finding: both prompts carry the one push, and the [ci] line is part of it', async ($, on) => {
  const net: Net = { pullRequests: [{ number: 12, state: 'open', draft: false, ci: 'failure' }] }
  const seen = engine(on, { lines: 10 }, true, SKILLS, net)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: wrong'))
  await $.turn.complete(finishTurn('agent-2', 'BLOCKING: wrong', 'claude-sonnet-5-5'))
  await $.turn.complete(finishTurn(undefined, 'Fixed it.'))
  await $.turn.complete(finishTurn('agent-3', 'VERDICT: clean'))
  await $.turn.complete(finishTurn('agent-4', 'VERDICT: clean', 'claude-sonnet-5-5'))
  const ci = seen.submitted.find(p => p.includes('[ci]'))
  expectOnePush(seen.submitted[0])
  expectOnePush(ci)
  expect(ci).toContain("fix them within the ticket (that fix goes in the round's one push)")
})

test('a [ci] and a [base] finding together: one prompt, one push, each line a part of it', async ($, on) => {
  const seen = await cleanRoundWith($, on, { ci: 'failure', behind: true })
  expect(seen.submitted).toHaveLength(1)
  expectOnePush(seen.submitted[0])
  expect(seen.submitted[0]).toContain("fix them within the ticket (that fix goes in the round's one push)")
  expect(seen.submitted[0]).toContain("run the repository's checks (this goes in the round's one push)")
})
