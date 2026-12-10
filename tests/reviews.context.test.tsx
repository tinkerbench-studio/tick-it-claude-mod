import { expect, test } from 'claude-code/testing'

import { contextLines, reviewPrompt } from '../hooks/register'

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
  expect(prompt).toContain('is not raised again, as BLOCKING or OPTIONAL, unless the lines it names changed since it was accepted')
})

test('the prompt still builds with no pull request body, no links and no accepted findings', () => {
  const none = contextLines({ links: [], accepted: [] }).join('\n')
  expect(none).toContain('Pull request: none is open yet.')
  expect(none).toContain('Links to other tickets: none.')
  expect(none).toContain('Findings a person accepted: none.')
  const noBody = reviewPrompt(ticket, skill, 1, [], undefined, undefined, undefined, { pullRequest: { number: 7 }, links: [], accepted: [] })
  expect(noBody).toContain('Pull request #7 has no body.')
  expect(reviewPrompt(ticket, skill, 1)).not.toContain('Findings a person accepted')
})
