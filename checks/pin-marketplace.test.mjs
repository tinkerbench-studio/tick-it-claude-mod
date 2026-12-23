import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

// Run with: node --test checks/*.test.mjs

test('a published release asks for its pin: one rule on release.published with one ticket step, made Ready in the marketplace (TCK-107)', () => {
  const rules = JSON.parse(read('.tick-it/config.json')).automations.rules
  assert.equal(rules.length, 1)
  const [rule] = rules
  assert.equal(rule.name, 'Ticket to pin in the marketplace')
  assert.equal(rule.on, 'release.published')
  assert.equal(rule.steps.length, 1)
  const [step] = rule.steps
  assert.equal(step.kind, 'ticket')
  assert.equal(step.repository, 'tinkerbench-studio/marketplace')
  assert.equal(step.status, 'Ready')
  assert.equal(step.title, 'Pin tick-it to {tag}')
  assert.ok(step.acceptance.some(line => line.includes('{tag}')), 'an acceptance line names the tag')
  assert.ok(step.description.includes('`node scripts/pin.mjs tick-it {tag}`'), 'the description gives the pin command')
})

test('the README says a release asks for its pin and where a failed ticket step shows and is retried', () => {
  const readme = read('README.md')
  for (const words of ['asks for its pin in the marketplace', '`Ticket to pin in the marketplace`', '`list_automation_runs`', '`retry_automation_step`', 'tinkerbench-studio/tick-it#TCK-2225']) assert.ok(readme.includes(words), `README no longer says ${words}`)
})
