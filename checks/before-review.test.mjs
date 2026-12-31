// Run with: node --test checks/*.test.mjs
// Holds what CLAUDE.md says to do before a ticket goes to review, and how a cloud session gets ways-of-working.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
/** The text of one `## ` section of CLAUDE.md, empty when it is not there. */
const section = title => read('CLAUDE.md').split(/^## /m).find(part => part.startsWith(`${title}\n`)) ?? ''
const says = (title, words) => {
  for (const word of words) assert.ok(section(title).includes(word), `"${title}" in CLAUDE.md no longer says "${word}"`)
}

const BEFORE = 'Before a ticket goes to review'

test('the section lists the two commands CI runs', () => {
  for (const command of ['claude plugin test .', 'node --test checks/*.test.mjs']) {
    says(BEFORE, [`\`${command}\``])
    assert.ok(read('.github/workflows/ci.yml').includes(command), `CI no longer runs ${command}`)
  }
})

test('the section says to search the README and skills for what changed', () => {
  says(BEFORE, ['each command, tool, config key or behaviour', 'search `README.md` and `skills/`'])
})

test('the section says to delete each new condition or registration and see a test fail', () => {
  says(BEFORE, ['Delete each new condition or registration once and see a test fail'])
})

test('CLAUDE.md says how a cloud session gets ways-of-working and what to do without its skills', () => {
  says('Getting ways-of-working in a cloud session', [
    'setup script runs `claude plugin marketplace add tinkerbench-studio/ways-of-working#<release>`',
    '`claude plugin install ways-of-working@tinkerbench-ways-of-working`',
    'skills are missing',
    '`add_repo`',
    'read `skills/<skill>/SKILL.md`',
  ])
})
