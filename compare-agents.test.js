import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { compare } from './tools/compare-agents.mjs'

const cli = fileURLToPath(new URL('./tools/compare-agents.mjs', import.meta.url))
const baseSha = 'abcdef01'.repeat(5)
const run = (passed, ms = null, tokens = null) => ({ passed, ms, tokens })
const pair = (id, solo, assisted) => ({ id, suite: 'private-suite', total: 3, solo, assisted })
const task = pair('private-task', run(0), run(3))

function invoke(input) {
  return spawnSync(process.execPath, [cli], { input, encoding: 'utf8' })
}

function report(tasks) {
  const { status, stdout, stderr } = invoke(JSON.stringify({ baseSha, tasks }))
  assert.equal(status, 0)
  assert.equal(stderr, '')
  return JSON.parse(stdout)
}

test('assisted minus solo, with independent complete pairs for each cost', () => {
  assert.deepEqual(report([
    pair('one', run(0, 50, 100), run(3, 40, 130)),
    pair('two', run(2, 30), run(2, 25, 400)),
    pair('three', run(3, 80, 40), run(2, null, 60)),
  ]), {
    wins: 1, ties: 1, losses: 1,
    checks: { total: 9, pairs: 3, solo: 5, assisted: 7, delta: 2 },
    ms: { pairs: 2, solo: 80, assisted: 65, delta: -15 },
    tokens: { pairs: 2, solo: 140, assisted: 190, delta: 50 },
  })
})

test('unknown costs stay null and do not discard scores', () => {
  const result = compare({ baseSha, tasks: [task] })
  assert.equal(result.wins, 1)
  for (const key of ['ms', 'tokens']) {
    assert.deepEqual(result[key], { pairs: 0, solo: null, assisted: null, delta: null })
  }
})

test('rejects invalid or incomparable runs', () => {
  const changes = [
    { suite: ' ' }, { id: '' }, { total: 0 }, { assisted: undefined },
    { solo: { ...run(1), baseSha } }, { assisted: { ...run(1), suite: 'private-other' } },
    { solo: run(-1) }, { assisted: run(4) }, { solo: run(1.5) },
    { solo: run(1, 0) }, { assisted: run(1, null, 0) }, { solo: { passed: 1 } },
    { solo: run(1, '1') }, { assisted: run(1, null, -2) }, { total: 3.5 },
  ]
  const invalid = [
    { baseSha: 'private-sha', tasks: [task] },
    { baseSha, tasks: [] },
    { baseSha, tasks: [task, task] },
    ...changes.map(change => ({ baseSha, tasks: [{ ...task, ...change }] })),
  ]
  for (const input of invalid) {
    assert.throws(() => compare(input), err =>
      !err.message.includes(baseSha) && !err.message.includes('private'))
  }
})

test('CLI rejects malformed JSON without echoing input', () => {
  const { status, stdout, stderr } = invoke('private-malformed')
  assert.equal(status, 1)
  assert.equal(stdout, '')
  assert.match(stderr, /JSON/)
  assert.doesNotMatch(stderr, /private/)
})
