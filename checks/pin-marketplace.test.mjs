import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

// Run with: node --test checks/*.test.mjs

test('a published release pins itself: one rule on release.published with one workflow step that runs pin.yml of the marketplace with the tag', () => {
  const rules = JSON.parse(read('.tick-it/config.json')).automations.rules
  assert.equal(rules.length, 1)
  const [rule] = rules
  assert.equal(rule.name, 'Pin in the marketplace')
  assert.equal(rule.on, 'release.published')
  assert.equal(rule.steps.length, 1)
  const [step] = rule.steps
  assert.equal(step.kind, 'workflow')
  assert.equal(step.repository, 'tinkerbench-studio/marketplace')
  assert.equal(step.workflow, 'pin.yml')
  assert.deepEqual(step.inputs, { plugin: 'tick-it', ref: '{tag}' })
})

test('the README says a release pins itself and where a failed step shows and is retried', () => {
  const readme = read('README.md')
  for (const words of ['pins itself in the marketplace', '`Pin in the marketplace`', '`pin.yml`', '`list_automation_runs`', '`retry_automation_step`']) assert.ok(readme.includes(words), `README no longer says ${words}`)
})
