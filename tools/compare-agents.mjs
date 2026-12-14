import { readFileSync } from 'node:fs'

function check(ok, message) {
  if (!ok) throw new Error(message)
}

function fields(value, keys) {
  check(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k)),
    `Expected exactly these fields: ${keys.join(', ')}`)
}

const label = s => typeof s === 'string' && s.length > 0 && s === s.trim()
const positive = n => Number.isSafeInteger(n) && n > 0

function validateRun(run, total) {
  fields(run, ['passed', 'ms', 'tokens'])
  check(Number.isSafeInteger(run.passed) && run.passed >= 0 && run.passed <= total,
    'passed must be an integer between 0 and total')
  // tokens includes all models used in this run.
  for (const cost of [run.ms, run.tokens]) {
    check(cost === null || positive(cost), 'ms and tokens must be positive integers or null')
  }
}

function summarize(tasks, key) {
  let pairs = 0, solo = 0, assisted = 0
  for (const task of tasks) {
    if (task.solo[key] === null || task.assisted[key] === null) continue
    pairs++
    solo += task.solo[key]
    assisted += task.assisted[key]
  }
  check(Number.isSafeInteger(solo) && Number.isSafeInteger(assisted), 'Sum exceeds safe integer range')
  if (!pairs) return { pairs, solo: null, assisted: null, delta: null }
  return { pairs, solo, assisted, delta: assisted - solo }
}

export function compare(input) {
  fields(input, ['baseSha', 'tasks'])
  const { baseSha, tasks } = input
  check(typeof baseSha === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(baseSha),
    'Expected a full base SHA')
  check(Array.isArray(tasks) && tasks.length > 0, 'Expected a nonempty tasks array')
  const seen = new Set()
  let wins = 0, ties = 0, losses = 0, total = 0
  for (const task of tasks) {
    fields(task, ['id', 'suite', 'total', 'solo', 'assisted'])
    const { id, suite, solo, assisted } = task
    check(label(id) && !seen.has(id), 'Expected unique nonempty task IDs without surrounding spaces')
    seen.add(id)
    check(label(suite), 'Expected a hidden test suite ID without surrounding spaces')
    check(positive(task.total), 'total must be a positive integer')
    total += task.total
    validateRun(solo, task.total)
    validateRun(assisted, task.total)
    if (assisted.passed > solo.passed) wins++
    else if (assisted.passed === solo.passed) ties++
    else losses++
  }
  check(Number.isSafeInteger(total), 'Total exceeds safe integer range')
  return {
    wins, ties, losses,
    checks: { total, ...summarize(tasks, 'passed') },
    ms: summarize(tasks, 'ms'),
    tokens: summarize(tasks, 'tokens'),
  }
}

function main() {
  check(process.argv.length === 2, 'Usage: node tools/compare-agents.mjs < input.json')
  let input
  try {
    input = JSON.parse(readFileSync(0, 'utf8'))
  } catch {
    throw new Error('Expected valid JSON on stdin')
  }
  console.log(JSON.stringify(compare(input)))
}

if (import.meta.main ?? (process.argv[1] === import.meta.filename)) {
  try {
    main()
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
