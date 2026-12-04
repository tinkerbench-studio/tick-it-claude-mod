import { expect, test } from 'claude-code/testing'

import { engine, start } from './helpers'

const MAP = JSON.stringify([
  { glob: 'apps/mcp/src/tools*.ts', rule: 'a changed tool output: update every README and docs row that names the tool', skill: 'tick-it:build-rules' },
  { glob: 'store.ts', rule: 'a changed tool output: update every README row' },
  { glob: 'apps/web/src/pages*.tsx', rule: 'a UI change: a story per new state' },
])
const WITH = { '.tick-it/rules.json': MAP }

const edit = ($: never, file: string, tool: 'Edit' | 'Write' = 'Edit') =>
  ($ as { tool: { call: (e: never) => Promise<{ context?: string[] }> } }).tool.call({ tool, tool_use_id: `tu-${file}`, file_path: file, old_string: 'a', new_string: 'b', content: 'b' } as never)

test('an Edit or Write on a path the map covers adds its rule, with the skill it comes from', async ($, on) => {
  engine(on, { lines: 0 }, true, WITH)
  await start($)
  const edited = await edit($ as never, '/repo/apps/mcp/src/tools-a.ts')
  expect(edited.context?.join('\n')).toContain('rule for apps/mcp/src/tools-a.ts (from tick-it:build-rules): a changed tool output')
  const written = await edit($ as never, '/repo/apps/web/src/pages.tsx', 'Write')
  expect(written.context?.join('\n')).toContain('a UI change: a story per new state')
  const named = await edit($ as never, '/repo/apps/mcp/src/store.ts')
  expect(named.context?.join('\n')).toContain('update every README row')
})

test('the same rule is not repeated for the same path in one session, a new path still gets it', async ($, on) => {
  engine(on, { lines: 0 }, true, WITH)
  await start($)
  expect((await edit($ as never, '/repo/apps/web/src/pages.tsx')).context?.join('\n')).toContain('a story per new state')
  expect((await edit($ as never, '/repo/apps/web/src/pages.tsx')).context ?? []).toEqual([])
  expect((await edit($ as never, '/repo/apps/web/src/pages-b.tsx')).context?.join('\n')).toContain('a story per new state')
})

test('a path that matches nothing adds nothing', async ($, on) => {
  engine(on, { lines: 0 }, true, WITH)
  await start($)
  expect((await edit($ as never, '/repo/apps/web/src/other.tsx')).context ?? []).toEqual([])
})

test('a repository with no rules map adds nothing', async ($, on) => {
  engine(on, { lines: 0 })
  await start($)
  expect((await edit($ as never, '/repo/apps/web/src/pages.tsx')).context ?? []).toEqual([])
})

test('a malformed rules map adds nothing', async ($, on) => {
  engine(on, { lines: 0 }, true, { '.tick-it/rules.json': '{ not json' })
  await start($)
  expect((await edit($ as never, '/repo/apps/web/src/pages.tsx')).context ?? []).toEqual([])
})
