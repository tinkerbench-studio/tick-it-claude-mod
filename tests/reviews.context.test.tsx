import { expect, test } from 'claude-code/testing'

import { contextLines, reviewPrompt } from '../hooks/register'
import { RUN, SKILLS, engine, start } from './helpers'
import type { Net } from './helpers'

const ticket = { id: 'TCK-1', title: 't', epic: 'e', size: 'S', acceptance: [] } as never
const skill = { name: 'ux-evidence', body: 'Look.' } as never

test('the reviewer prompt carries the pull request body, the ticket links and the accepted findings with their decision', () => {
  const prompt = reviewPrompt(ticket, skill, 2, [], undefined, undefined, undefined, {
    pullRequest: { number: 7, body: 'The board text says X on purpose.' },
    links: [{ other: 'NOK-994', reason: 'follows-up', note: 'board text' }],
    accepted: [{ skill: 'ux-evidence', file: 'board.md', line: 4, text: 'Board text is too long', decision: 'accepted' }],
  })
  expect(prompt).toContain('The board text says X on purpose.')
  expect(prompt).toContain('follows-up NOK-994: board text')
  expect(prompt).toContain('board.md:4 Board text is too long (decision: accepted)')
  expect(prompt).toContain('is not raised again, as BLOCKING or OPTIONAL and not with a "FINDING: <number> open" line, unless the lines it names changed since it was accepted')
})

test('the prompt still builds with no pull request body, no links and no accepted findings', () => {
  const none = contextLines({ links: [], accepted: [] }).join('\n')
  expect(none).toContain('Pull request: none is open yet.')
  expect(none).toContain('Links to other tickets: none.')
  expect(none).toContain('Findings a person accepted: none.')
  const noBody = reviewPrompt(ticket, skill, 1, [], undefined, undefined, undefined, { pullRequest: { number: 7, body: '' }, links: [], accepted: [] })
  expect(noBody).toContain('Pull request #7 has no body.')
  const notGiven = contextLines({ pullRequest: { number: 7 }, repository: 'a/b', links: [], accepted: [] }).join('\n')
  expect(notGiven).toContain('Tick-it did not give its body. Read it (gh api repos/a/b/pulls/7 --jq .body)')
  expect(reviewPrompt(ticket, skill, 1)).not.toContain('Findings a person accepted')
})

const begin = async ($: Parameters<typeof start>[0], on: Parameters<typeof engine>[0], net: Net) => {
  const seen = engine(on, { lines: 10 }, true, SKILLS, net)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  return seen
}

test('every reviewer the steward starts is given the pull request body, the links and only the accepted findings', async ($, on) => {
  const seen = await begin($, on, {
    pullRequests: [{ number: 12, state: 'open', draft: false, ci: 'success', body: 'Board text is meant to say X.' }],
    links: [{ other: 'NOK-994', reason: 'follows-up', note: 'board text' }],
    findings: [
      { id: 'f1', skill: 'principal', file: 'a.ts', line: 3, text: 'Board text is too long', required: true, fixed: null, decision: 'accepted', reason: 'follow-up exists' },
      { id: 'f2', skill: 'principal', file: 'b.ts', text: 'Rejected one', required: true, fixed: null, decision: 'fix' },
      { id: 'f3', skill: 'principal', file: 'c.ts', text: 'Undecided one', required: false, fixed: null, decision: null },
    ],
  })
  expect(seen.spawned.length).toBeGreaterThan(1)
  for (const s of seen.spawned) {
    expect(s.prompt).toContain('Board text is meant to say X.')
    expect(s.prompt).toContain('follows-up NOK-994: board text')
    expect(s.prompt).toContain('a.ts:3 Board text is too long (decision: accepted; reason: follow-up exists)')
    expect(s.prompt).not.toContain('Rejected one')
    expect(s.prompt).not.toContain('Undecided one')
  }
})

test('the round still starts when Tick-it gives no pull request, links or findings', async ($, on) => {
  const seen = await begin($, on, { pullRequests: 'unreachable' })
  expect(seen.spawned.length).toBeGreaterThan(1)
  for (const s of seen.spawned) {
    expect(s.prompt).toContain('Pull request: not available from Tick-it just now')
    expect(s.prompt).toContain('Links to other tickets: none.')
    expect(s.prompt).toContain('Findings a person accepted: none.')
  }
})

test('a ticket Tick-it cannot read is said to be not available, never none', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, SKILLS, {})
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  seen.failTicketReads = true
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  for (const s of seen.spawned) {
    expect(s.prompt).toContain('Links to other tickets: not available')
    expect(s.prompt).not.toContain('Findings a person accepted: none.')
  }
})
