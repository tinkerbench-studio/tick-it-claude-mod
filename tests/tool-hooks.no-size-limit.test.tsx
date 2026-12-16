import { expect, test } from 'claude-code/testing'

import { sizeOfLines } from '../hooks/state'
import { RUN, engine, start } from './helpers'

// TCK-133: the size is an estimate, never a limit. An XS ticket (estimate 100 lines) already 90 lines in takes an edit far past it.
test('an edit far past the size’s lines goes through, with no refusal', async ($, on) => {
  engine(on, { lines: 90 })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  const big = await $.tool.call({ tool: 'Write', file_path: '/repo/api/b.ts', content: Array.from({ length: 2000 }, (_, i) => `line ${i}`).join('\n') })
  const text = JSON.stringify(big)
  expect(text).not.toContain('refused')
  expect(text).not.toContain('budget')
  expect('deny' in big).toBe(false)
})

// TCK-135: the size of a change is read from its changed lines at the BUDGET lines.
test('sizeOfLines draws the lines between the sizes at 100, 300 and 700', () => {
  expect([0, 100, 101, 300, 301, 700, 701].map(sizeOfLines)).toEqual(['XS', 'XS', 'S', 'S', 'M', 'M', 'L'])
})
