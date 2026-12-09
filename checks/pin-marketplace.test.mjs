import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

// Run with: node --test checks/*.test.mjs

test('a published release pins the marketplace: one rule on release.published with one workflow step (TCK-107)', () => {
  const rules = JSON.parse(read('.tick-it/config.json')).automations.rules
  assert.deepEqual(rules, [
    {
      name: 'Pin in the marketplace',
      on: 'release.published',
      steps: [{ kind: 'workflow', repository: 'tinkerbench-studio/marketplace', workflow: 'pin.yml', inputs: { plugin: 'tick-it', ref: '{tag}' } }],
    },
  ])
})

test('the README says a release pins itself and where a failed pin shows and is retried', () => {
  const readme = read('README.md')
  for (const words of ['pins itself in the marketplace', '`Pin in the marketplace`', '`list_automation_runs`', '`retry_automation_step`']) assert.ok(readme.includes(words), `README no longer says ${words}`)
})
