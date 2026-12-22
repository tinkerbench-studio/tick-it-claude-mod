import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

// Run with: node --test checks/*.test.mjs
const base = role => readFileSync(new URL(`../skills/review-agents/bases/${role}/SKILL.md`, import.meta.url), 'utf8').split('\n')
const DEFINITION = 'A blocker is low impact only when it has no effect on behaviour, data, security, an acceptance criterion or a public contract. A blocker is marked low impact by ending its line with [low impact].'
const MARKS = `- ${DEFINITION} The marker goes at the end of the line, after everything else, so the file and line are still read. A BLOCKING line so marked stays BLOCKING. When a later round finds a blocker still open, ending its FINDING line with [low impact] or [impacting] changes its impact.`
const NEVER = `- ${DEFINITION} Yours never is: do not mark a BLOCKING or FINDING line [low impact].`

test('each base says when a blocker is low impact and how to mark it, and the security and acceptance bases that theirs never is', () => {
  for (const [role, rule] of [['principal', MARKS], ['tests', MARKS], ['ux-evidence', MARKS], ['acceptance', NEVER], ['security', NEVER]]) {
    assert.deepEqual(base(role).filter(line => line.includes('low impact')), [rule], role)
  }
})
