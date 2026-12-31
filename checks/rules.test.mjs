import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

// Run with: node --test checks/*.test.mjs
// Holds .tick-it/rules.json to the mod's own reading of it (hooks/rules.ts) and to the files in the repository.
const root = new URL('..', import.meta.url).pathname

// hooks/rules.ts imports the engine, which only Claude Code has: its state helpers are stubbed, its parser and glob are the real ones.
const ENGINE = 'data:text/javascript,export const atom = () => null, read = () => null, update = () => null'
registerHooks({ resolve: (specifier, context, next) => (specifier === 'claude-code' ? { url: ENGINE, shortCircuit: true } : next(specifier, context)) })
const { RULES_FILE, parseRules, globMatches } = await import('../hooks/rules.ts')

const text = readFileSync(`${root}${RULES_FILE}`, 'utf8')
const files = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean)

/** What is wrong with a map: it does not parse, the mod would drop an entry, or a glob matches no file. */
function faults(map) {
  let entries
  try {
    entries = JSON.parse(map)
  } catch (error) {
    return [`does not parse: ${error.message}`]
  }
  if (!Array.isArray(entries) || entries.length === 0) return ['is not a list of rules']
  const kept = parseRules(map)
  if (kept.length !== entries.length) return [`the mod drops ${entries.length - kept.length} of its entries`]
  return kept.filter(r => !files.some(f => globMatches(r.glob, f))).map(r => `${r.glob} matches no file`)
}

/** The rules the mod would give for an edit of `path`, as one text. */
const rulesFor = path => parseRules(text).filter(r => globMatches(r.glob, path)).map(r => r.rule).join('\n')

test('.tick-it/rules.json parses and each glob matches a file in the repository', () => {
  assert.deepEqual(faults(text), [])
})

test('a map that does not parse, loses an entry or names no file is faulted', () => {
  assert.match(faults('[{ "glob": ')[0], /^does not parse/)
  assert.deepEqual(faults('{}'), ['is not a list of rules'])
  assert.deepEqual(faults('[{ "glob": "hooks/turn.ts" }]'), ['the mod drops 1 of its entries'])
  assert.deepEqual(faults('[{ "glob": "hooks/turn.ts", "rule": "r" }, { "glob": "hooks/gone.ts", "rule": "r" }]'), ['hooks/gone.ts matches no file'])
})

test('an edit of each hook where findings cluster is reminded of a stopped or resumed session and the README', () => {
  for (const path of ['hooks/reviews.ts', 'hooks/turn.ts', 'hooks/work.ts']) {
    assert.match(rulesFor(path), /stopped or resumed/, path)
    assert.match(rulesFor(path), /update the README/, path)
  }
})

test('an edit of tests/helpers.tsx is reminded that the fake returns only what Tick-it does and that the file is not reformatted', () => {
  assert.match(rulesFor('tests/helpers.tsx'), /must not return what Tick-it does not/)
  assert.match(rulesFor('tests/helpers.tsx'), /do not reformat/)
})
