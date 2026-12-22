import test from 'node:test'

// TCK-165: fails on purpose to capture a failing-check delivery. Reverted before review.
test('TCK-165 probe: deliberately failing check', () => {
  throw new Error('deliberate failure for TCK-165')
})
