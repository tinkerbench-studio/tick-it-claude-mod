import { expect, test } from 'claude-code/testing'

import { RUN, engine, start } from './helpers'

const skill = (front: string, body: string) => `---\nname: x\ndescription: d\n${front}---\n${body}`
const taken = async ($: Parameters<typeof start>[0], on: Parameters<typeof engine>[0], skills: Record<string, string>) => {
  engine(on, { lines: 10 }, true, skills)
  await start($)
  const said = await $.command.run({ ...RUN, command: 'tick-it', args: 'take tck-151' })
  return said.context?.[0] ?? ''
}

test('the brief carries the Build rules of a skill whose sizes include the ticket, under one heading ahead of the build instructions', async ($, on) => {
  const text = await taken($, on, { '.tick-it/skills/tests/SKILL.md': skill('sizes: S, M\n', 'Intro.\n\n## Build rules\n\n- Test each criterion.\n\n## Review\n\nBLOCKING: a failing check.') })
  expect(text).toContain("Build rules from this repository's review skills")
  expect(text).toContain('From the tests review skill (.tick-it/skills/tests):\n- Test each criterion.')
  expect(text).not.toContain('Intro.')
  expect(text).not.toContain('a failing check')
  expect(text.match(/Build rules from this repository/g)).toHaveLength(1)
  expect(text.indexOf('Build rules from this repository')).toBeLessThan(text.indexOf('Size S is an estimate'))
})

test('a skill whose sizes leave out the ticket size is left out of the brief', async ($, on) => {
  const text = await taken($, on, {
    '.tick-it/skills/security/SKILL.md': skill('sizes: M, L\n', '## Build rules\n- Never log secrets.'),
    '.tick-it/skills/tests/SKILL.md': skill('sizes: S\n', '## Build rules\n- Test each criterion.'),
  })
  expect(text).toContain('Test each criterion.')
  expect(text).not.toContain('Never log secrets.')
})

test('a skill with no Build rules section contributes its BLOCKING list instead', async ($, on) => {
  const text = await taken($, on, { '.tick-it/skills/tests/SKILL.md': skill('sizes: S\n', 'Run the checks.\n\n- BLOCKING: a check that fails.\n- OPTIONAL: an edge case.') })
  expect(text).toContain('From the tests review skill (.tick-it/skills/tests):\n- BLOCKING: a check that fails.')
  expect(text).not.toContain('an edge case')
  expect(text).not.toContain('Run the checks.')
})

test('a repository with no .tick-it/skills gets no rules section and no error', async ($, on) => {
  const text = await taken($, on, {})
  expect(text).toContain('You are working on ticket TCK-151')
  expect(text).not.toContain('Build rules')
})

const BASE = 'skills/review-agents/bases/principal/SKILL.md'
const OWN = '.tick-it/skills/principal/SKILL.md'
// The shape of the principal base: a Build rules section, then the reviewer's own text. checks/skills.test.mjs holds the real file to it.
const base = (rules: string) => skill('sizes: S, M, L\n', `Read the change.\n\n${rules}\n\n## Review\n\nIn round 1, list them.`)
const section = '## Build rules\n\nCheck each action the change adds or changes:\n\n- its failure paths;\n- what a second concurrent call does;\n- what input it accepts;\n- what it does in each state it can be in.\n\n- BLOCKING: a base bug.'
const own = (body: string) => `---\nname: principal\nbase: principal\n---\n${body}`

test('the brief carries the principal base’s checks of each changed action to the builder', async ($, on) => {
  const text = await taken($, on, { [BASE]: base(section), [OWN]: own('- BLOCKING: hooks live in hooks/.') })
  for (const words of ['Check each action the change adds or changes:', 'its failure paths', 'a second concurrent call', 'what input it accepts', 'in each state it can be in']) expect(text).toContain(words)
  expect(text).not.toContain('In round 1, list them.')
})

test('a Build rules section in both the base and the repository’s skill carries both, the base first', async ($, on) => {
  const text = await taken($, on, { [BASE]: base(section), [OWN]: own('## Build rules\n- Use the outbox.\n\n## Review\n\nBLOCKING: not carried.') })
  expect(text).toContain('- BLOCKING: a base bug.\n- Use the outbox.')
  expect(text).not.toContain('not carried')
})

test('a section in the base alone leaves the repository’s BLOCKING lines in the brief', async ($, on) => {
  const text = await taken($, on, { [BASE]: base(section), [OWN]: own('Prose.\n\n- BLOCKING: hooks live in hooks/.') })
  expect(text).toContain('- BLOCKING: a base bug.\n- BLOCKING: hooks live in hooks/.')
  expect(text).not.toContain('Prose.')
})

test('a section in the repository’s skill alone leaves the base’s BLOCKING lines in the brief', async ($, on) => {
  const text = await taken($, on, { [BASE]: base('- BLOCKING: a base bug.'), [OWN]: own('## Build rules\n- Use the outbox.') })
  expect(text).toContain('- BLOCKING: a base bug.\n- Use the outbox.')
  expect(text).not.toContain('Read the change.')
})

test('the brief of an XS ticket carries no principal rules', async ($, on) => {
  engine(on, { lines: 10 }, true, { [BASE]: base(section), [OWN]: own('- BLOCKING: hooks live in hooks/.') })
  await start($)
  const said = await $.command.run({ ...RUN, command: 'tick-it', args: 'take tck-143' })
  const text = said.context?.[0] ?? ''
  expect(text).toContain('You are working on ticket TCK-143')
  expect(text).not.toContain('principal review skill')
  expect(text).not.toContain('its failure paths')
  expect(text).not.toContain('hooks live in hooks/')
})
