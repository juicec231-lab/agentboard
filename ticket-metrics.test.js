import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { summarizeScores } from './tools/ticket-metrics.mjs'

const cli = fileURLToPath(new URL('./tools/ticket-metrics.mjs', import.meta.url))

function invoke(input, args = []) {
  return spawnSync(process.execPath, [cli, ...args], { input, encoding: 'utf8' })
}

function entry(overrides = {}) {
  return {
    project: 'agentboard',
    branch: 'board/108-sample',
    commit: 'abcdef0',
    agents: ['worker'],
    complexity: 'low',
    result: 'external-block',
    checks: ['npm test'],
    review: 'CLEAN',
    steps: null,
    active_minutes: null,
    tokens: null,
    ...overrides,
  }
}

function usage(input, cached_input, output, runs = 1) {
  return { input, cached_input, output, runs, total: input + output }
}

test('10-ticket cohort computes first-pass, repeat-error and separated measured vs estimated costs', () => {
  // Matches the 6/8 first-pass (75%), 2/8 repeat-error (25%) and low-complexity breakdown in BOARD/workflow-proposal.md.
  const tickets = {
    '10': entry({ complexity: 'low', first_pass: true, repeat_error: false, steps: 3, active_minutes: 8, tokens: 1000, worker_usage: usage(900, 600, 100, 1) }),
    '11': entry({ complexity: 'low', first_pass: true, repeat_error: false, steps: 3, active_minutes: 12, tokens: 1000, worker_usage: usage(850, 500, 150, 1) }),
    '12': entry({ complexity: 'low', first_pass: true, repeat_error: false, steps: 3, active_minutes: null, tokens: 1000, worker_usage: usage(800, 400, 200, 1) }),
    '13': entry({ complexity: 'low', first_pass: false, repeat_error: true, steps: 3, active_minutes: null, tokens: 1000, worker_usage: usage(750, 250, 250, 2) }),
    '20': entry({ complexity: 'medium', first_pass: true, repeat_error: false, worker_usage: usage(2000, 1500, 500, 1) }),
    '21': entry({ complexity: 'medium', first_pass: true, repeat_error: false, worker_usage: usage(3000, 2000, 600, 1) }),
    '22': entry({ complexity: 'medium', first_pass: false, repeat_error: true }),
    '30': entry({ complexity: 'high', first_pass: true, repeat_error: false, steps: 9, active_minutes: 45, worker_usage: usage(10000, 8000, 2000, 2) }),
    '31': entry({ complexity: 'high', first_pass: null, repeat_error: null, review: null }),
    '32': entry({ complexity: 'high' }), // legacy entry without first_pass / repeat_error / worker_usage
  }
  const res = summarizeScores({ tickets })
  assert.deepEqual(res.ticketIds, ['10', '11', '12', '13', '20', '21', '22', '30', '31', '32'])
  assert.equal(res.totalTickets, 10)
  assert.deepEqual(res.firstPass, { passed: 6, evaluated: 8, missing: 2, pct: 75 })
  assert.deepEqual(res.repeatErrors, { repeated: 2, evaluated: 8, missing: 2, pct: 25 })
  assert.deepEqual(res.byComplexity.low, {
    tickets: 4,
    steps: { count: 4, missing: 0, sum: 12, mean: 3 },
    activeMinutes: { count: 2, missing: 2, sum: 20, mean: 10 },
    estimatedTokens: { count: 4, missing: 0, sum: 4000, mean: 1000 },
    workerUsage: {
      count: 4,
      missing: 0,
      runs: { sum: 5, mean: 1.25 },
      input: { sum: 3300, mean: 825 },
      cachedInput: { sum: 1750, mean: 437.5 },
      uncachedInput: { sum: 1550, mean: 387.5 },
      output: { sum: 700, mean: 175 },
      total: { sum: 4000, mean: 1000 },
    },
  })
  assert.deepEqual(res.byComplexity.medium.estimatedTokens, { count: 0, missing: 3, sum: null, mean: null })
  assert.equal(res.overall.workerUsage.count, 7)
  assert.equal(res.overall.workerUsage.missing, 3)
  assert.equal(res.overall.workerUsage.total.sum, 22100)
})

test('empty, single-ticket, window slicing (N and N+1), --window all and --ids selection', () => {
  const empty = summarizeScores({ tickets: {} })
  assert.equal(empty.totalTickets, 0)
  assert.equal(empty.firstPass.pct, null)
  assert.equal(empty.repeatErrors.pct, null)
  assert.equal(empty.overall.workerUsage.total.sum, null)

  // Out-of-order numeric keys and >10 tickets: default window takes the latest 10 by numeric ID, not lexicographic order.
  const tickets = {}
  for (const id of [100, 9, 12, 8, 105, 7, 11, 6, 10, 5, 111, 4]) {
    tickets[String(id)] = entry({ complexity: id % 2 ? 'high' : 'medium', first_pass: id % 3 !== 0 })
  }
  const def = summarizeScores({ tickets })
  assert.deepEqual(def.ticketIds, ['6', '7', '8', '9', '10', '11', '12', '100', '105', '111'])
  assert.equal(def.firstPass.pct, 50) // 5 of 10 (7, 8, 10, 11, 100; 111 = 3 * 37)

  const cliAll = invoke(JSON.stringify({ tickets }), ['--window', 'all'])
  assert.equal(cliAll.status, 0)
  assert.equal(cliAll.stderr, '')
  assert.equal(JSON.parse(cliAll.stdout).totalTickets, 12)

  const cliWin3 = invoke(JSON.stringify({ tickets }), ['--window', '3'])
  assert.equal(cliWin3.status, 0)
  assert.deepEqual(JSON.parse(cliWin3.stdout).ticketIds, ['100', '105', '111'])
  assert.equal(JSON.parse(cliWin3.stdout).firstPass.pct, 33.33) // 1 of 3 (100)

  const cliIds = invoke(JSON.stringify({ tickets }), ['--ids', '111,4,9'])
  assert.equal(cliIds.status, 0)
  assert.deepEqual(JSON.parse(cliIds.stdout).ticketIds, ['111', '4', '9'])
})

test('large safe integers round without intermediate multiplication overflow, and unsafe sums fail cleanly', () => {
  const big = Number.MAX_SAFE_INTEGER - 2
  const res = summarizeScores({
    tickets: {
      '1': entry({ tokens: big, worker_usage: { input: big - 5, cached_input: 0, output: 5, runs: 1, total: big } }),
      '2': entry({ tokens: 2 }),
    },
  })
  assert.equal(res.overall.estimatedTokens.sum, Number.MAX_SAFE_INTEGER)
  assert.equal(res.overall.workerUsage.total.mean, big)

  assert.throws(() => summarizeScores({
    tickets: {
      '1': entry({ tokens: Number.MAX_SAFE_INTEGER }),
      '2': entry({ tokens: 1 }),
    },
  }), /safe integer/)
})

test('rejects invalid inputs, bad CLI flags and malformed JSON without echoing private values', () => {
  const secret = 'ab_secret_private_token_999'
  const badInputs = [
    null,
    [],
    {},
    { tickets: {}, extra: secret },
    { tickets: [] },
    { tickets: { '0': entry() } },
    { tickets: { '01': entry() } },
    { tickets: { [secret]: entry() } },
    { tickets: { '1': { ...entry(), [secret]: 1 } } },
    { tickets: { '1': entry({ project: ` ${secret} ` }) } },
    { tickets: { '1': entry({ agents: [] }) } },
    { tickets: { '1': entry({ complexity: secret }) } },
    { tickets: { '1': entry({ first_pass: 'yes' }) } },
    { tickets: { '1': entry({ steps: 0 }) } },
    { tickets: { '1': entry({ tokens: -5 }) } },
    { tickets: { '1': entry({ worker_usage: { input: 10, cached_input: 11, output: 0, runs: 1, total: 10 } }) } },
    { tickets: { '1': entry({ worker_usage: { input: 10, cached_input: 5, output: 2, runs: 1, total: 11 } }) } },
    { tickets: { '1': entry({ worker_usage: { input: 10, cached_input: 5, output: 2, runs: 0, total: 12 } }) } },
  ]
  for (const bad of badInputs) {
    assert.throws(() => summarizeScores(bad), err => !err.message.includes(secret))
  }
  const base = { tickets: { '1': entry() } }
  assert.throws(() => summarizeScores(base, { window: 0 }))
  assert.throws(() => summarizeScores(base, { window: 1, ids: ['1'] }))
  assert.throws(() => summarizeScores(base, { ids: ['1', '1'] }))
  assert.throws(() => summarizeScores(base, { ids: ['2'] }))

  for (const [raw, args] of [
    [secret, []],
    [JSON.stringify(base), ['--window', '0']],
    [JSON.stringify(base), ['--window', secret]],
    [JSON.stringify(base), ['--ids', '']],
    [JSON.stringify(base), [secret]],
  ]) {
    const out = invoke(raw, args)
    assert.equal(out.status, 1)
    assert.equal(out.stdout, '')
    assert.ok(out.stderr.length > 0)
    assert.doesNotMatch(out.stderr, new RegExp(secret))
  }
})

test('property check: partition and token conservation invariants hold across 200 seeded cohorts', () => {
  // Deterministic LCG (fixed seed) per Engineering Standard: check invariants against direct summation.
  let seed = 0x108c0de
  const rand = max => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed % max
  }
  const levels = ['low', 'medium', 'high']
  for (let trial = 0; trial < 200; trial++) {
    const n = rand(25)
    const tickets = {}
    for (let i = 0; i < n; i++) {
      const id = String((i + 1) * (1 + rand(3)) + i * 5)
      const inp = rand(50_000), cached = inp ? rand(inp + 1) : 0, out = rand(10_000)
      tickets[id] = entry({
        complexity: levels[rand(3)],
        first_pass: [true, false, null][rand(3)],
        repeat_error: [true, false, null][rand(3)],
        steps: rand(2) ? 1 + rand(20) : null,
        active_minutes: rand(2) ? 1 + rand(120) : null,
        tokens: rand(2) ? 1 + rand(50_000) : null,
        worker_usage: rand(2) ? usage(inp, cached, out, 1 + rand(4)) : null,
      })
    }
    const win = [1, 5, 10, 'all'][rand(4)]
    const s = summarizeScores({ tickets }, { window: win })
    const buckets = levels.map(l => s.byComplexity[l])
    assert.equal(buckets.reduce((acc, b) => acc + b.tickets, 0), s.overall.tickets)
    assert.equal(s.overall.tickets, s.totalTickets)
    assert.equal(s.firstPass.evaluated + s.firstPass.missing, s.totalTickets)
    assert.equal(s.repeatErrors.evaluated + s.repeatErrors.missing, s.totalTickets)

    for (const key of ['steps', 'activeMinutes', 'estimatedTokens']) {
      assert.equal(buckets.reduce((acc, b) => acc + b[key].count, 0), s.overall[key].count)
      assert.equal(s.overall[key].count + s.overall[key].missing, s.totalTickets)
      const bucketSum = buckets.reduce((acc, b) => acc + (b[key].sum ?? 0), 0)
      assert.equal(s.overall[key].sum, s.overall[key].count ? bucketSum : null)
    }

    const wu = s.overall.workerUsage
    assert.equal(buckets.reduce((acc, b) => acc + b.workerUsage.count, 0), wu.count)
    assert.equal(wu.count + wu.missing, s.totalTickets)
    if (wu.count > 0) {
      assert.equal(wu.cachedInput.sum + wu.uncachedInput.sum, wu.input.sum)
      assert.equal(wu.input.sum + wu.output.sum, wu.total.sum)
    }
  }
})

test('hourly tickets and follow-up evidence remain in the cohort without invented complexity', () => {
  const tickets = {
    '107': entry({ followup_checks: ['offline tests'], worker_usage: usage(7, 4, 6) }),
    '114': entry({ complexity: null, checks: ['review requested'], review: null }),
  }
  const result = summarizeScores({ tickets })
  assert.equal(result.byComplexity.unknown.tickets, 1)
  assert.equal(result.overall.workerUsage.total.sum, 13)
  assert.equal(result.overall.workerUsage.missing, 1)
  assert.equal(result.firstPass.pct, null)
  assert.throws(() => summarizeScores({ tickets: { '1': entry({ followup_checks: [false] }) } }))
})

test('CLI detects repeated JSON fields including escaped IDs without treating text as keys', () => {
  const value = JSON.stringify(entry({ checks: ['{"1":"1"} and a }'] }))
  const raw = '{"tickets":{"1":' + value + ',"\\u0031":' + value + '}}'
  const duplicate = invoke(raw)
  assert.equal(duplicate.status, 1)
  assert.match(duplicate.stderr, /Duplicate JSON field/)
  assert.equal(duplicate.stdout, '')
  assert.equal(invoke('{"tickets":{"1":' + value + ',"2":' + value + '}}').status, 0)
})
