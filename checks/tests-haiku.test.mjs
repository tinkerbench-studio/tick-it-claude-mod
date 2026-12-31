import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

// TCM-228: the trial of the tests reviewer on Haiku, beside the Sonnet one. Delete this file with the skill when the trial ends.
// Run with: node --test checks/*.test.mjs
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
const skill = name => {
  const [, front, body] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(read(`.tick-it/skills/${name}/SKILL.md`))
  return { front: front.split('\n'), body: body.trim() }
}
const trial = skill('tests-haiku')
const tests = skill('tests')
// Every front matter line but these two decides what a reviewer runs on: base, sizes, paths, changes.
const scope = front => front.filter(line => !/^(name|model):/.test(line)).sort()
const MARK = "Everything below is the `tests` skill's text, unchanged."

test('tests-haiku runs on Haiku', () => {
  assert.ok(trial.front.includes('name: tests-haiku'))
  assert.ok(trial.front.includes('model: claude-haiku-5-5'))
})

test('tests-haiku has the same scope as tests', () => {
  assert.deepEqual(scope(trial.front), scope(tests.front))
})

test('tests-haiku has the same checks as tests: its text after the marker is the whole of tests’', () => {
  assert.equal(trial.body.split(MARK).length, 2, 'the marker is there once')
  assert.equal(trial.body.split(MARK)[1].trim(), tests.body)
})

test('tests-haiku says it never blocks, marks each finding and ends clean', () => {
  const rules = /^## Trial rules\n([\s\S]*?)^## /m.exec(trial.body)?.[1] ?? ''
  for (const words of [
    'These override the base, the rest of this skill and the reporting instructions',
    'Never report a blocking finding: write no line starting `BLOCKING:`, in any round',
    'Report every finding as `OPTIONAL:`',
    'Start its text with `[would block]`',
    'otherwise `[optional]`',
    'End with `VERDICT: clean`, whatever you found.',
    'do not review, run no check, write no finding line and end with `VERDICT: clean`',
  ]) assert.ok(rules.includes(words), `tests-haiku no longer says "${words}"`)
})

// The trial rule for round 2 on keys on the mod's own words.
test('the mod still asks for BLOCKING findings only from round 2, in the words tests-haiku names', () => {
  for (const text of [read('hooks/reviews.ts'), trial.body]) assert.ok(text.includes('BLOCKING findings only'))
})
