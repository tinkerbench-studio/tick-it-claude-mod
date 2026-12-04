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
  expect(text.indexOf('Build rules from this repository')).toBeLessThan(text.indexOf('Size S: keep the whole diff'))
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

const withPaths = { '.tick-it/skills/tests/SKILL.md': skill('sizes: S\npaths: hooks/**\n', '## Build rules\n- Test each criterion.') }
const taking = async ($: Parameters<typeof start>[0], on: Parameters<typeof engine>[0], description: string | null) => {
  const seen = engine(on, { lines: 10 }, true, withPaths)
  Object.assign(seen.server.find(t => t.key === 'TCK-151')!, { description })
  await start($)
  const said = await $.command.run({ ...RUN, command: 'tick-it', args: 'take tck-151' })
  return said.context?.[0] ?? ''
}

test('a skill with paths is left out when the ticket names paths and none match', async ($, on) => {
  expect(await taking($, on, 'Change docs/guide.md')).not.toContain('Test each criterion.')
})

test('a skill with paths is kept when a path the ticket names matches, or it names none', async ($, on) => {
  expect(await taking($, on, 'Change hooks/board.ts')).toContain('Test each criterion.')
})

test('a skill with paths is kept for a ticket that names no path', async ($, on) => {
  expect(await taking($, on, null)).toContain('Test each criterion.')
})
