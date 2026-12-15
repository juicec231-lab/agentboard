import { readFileSync } from 'node:fs'

const COMPLEXITIES = ['low', 'medium', 'high']
const REQUIRED_KEYS = ['project', 'agents', 'complexity', 'result', 'review', 'steps', 'active_minutes', 'tokens']
const OPTIONAL_KEYS = ['branch', 'commit', 'checks', 'followup_checks', 'first_pass', 'repeat_error', 'worker_usage']
const ALLOWED_KEYS = new Set([...REQUIRED_KEYS, ...OPTIONAL_KEYS])
const USAGE_KEYS = ['input', 'cached_input', 'output', 'runs', 'total']

function check(ok, message) {
  if (!ok) throw new Error(message)
}

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function fields(value, keys) {
  check(isPlainObject(value) && Object.keys(value).length === keys.length &&
    keys.every(k => Object.hasOwn(value, k)), `Expected exact fields: ${keys.join(', ')}`)
}

const label = s => typeof s === 'string' && s.length > 0 && s === s.trim()
const positiveInt = n => Number.isSafeInteger(n) && n > 0
const nonNegativeInt = n => Number.isSafeInteger(n) && n >= 0
const isTicketId = s => typeof s === 'string' && /^[1-9]\d*$/.test(s) && positiveInt(Number(s))

function safeAdd(a, b) {
  const sum = a + b
  check(Number.isSafeInteger(sum), 'Sum exceeds safe integer range')
  return sum
}

function roundRatio(numerator, denominator) {
  // Exact half-up rounding to 2 decimal places using BigInt so numerator * 100 never overflows Number.
  const scale = 100n
  const n = BigInt(numerator) * scale
  const d = BigInt(denominator)
  const q = (n * 2n + d) / (2n * d)
  return Number(q / scale) + Number(q % scale) / 100
}

function validateUsage(usage) {
  if (usage === undefined || usage === null) return null
  fields(usage, USAGE_KEYS)
  check(nonNegativeInt(usage.input) && nonNegativeInt(usage.cached_input) &&
    nonNegativeInt(usage.output) && nonNegativeInt(usage.total),
    'worker_usage token counts must be non-negative safe integers')
  check(positiveInt(usage.runs), 'worker_usage.runs must be a positive safe integer')
  check(usage.cached_input <= usage.input, 'worker_usage.cached_input cannot exceed input')
  check(safeAdd(usage.input, usage.output) === usage.total, 'worker_usage.total must equal input + output')
  return usage
}

function validateTicket(ticket) {
  check(isPlainObject(ticket), 'Each ticket entry must be a plain object')
  for (const key of Object.keys(ticket)) check(ALLOWED_KEYS.has(key), 'Unexpected field in ticket entry')
  for (const key of REQUIRED_KEYS) check(Object.hasOwn(ticket, key), `Missing required ticket field: ${key}`)
  check(label(ticket.project) && label(ticket.result), 'project and result must be non-empty trimmed strings')
  check(Array.isArray(ticket.agents) && ticket.agents.length > 0 && ticket.agents.every(label),
    'agents must be a non-empty array of non-empty trimmed strings')
  check(ticket.complexity === null || COMPLEXITIES.includes(ticket.complexity), 'Invalid complexity')
  check(ticket.review === null || label(ticket.review), 'review must be a non-empty trimmed string or null')
  for (const optStr of ['branch', 'commit']) {
    if (ticket[optStr] !== undefined) check(ticket[optStr] === null || label(ticket[optStr]), `${optStr} must be a non-empty trimmed string or null`)
  }
  for (const field of ['checks', 'followup_checks']) {
    if (ticket[field] != null) check(Array.isArray(ticket[field]) && ticket[field].every(label), 'Invalid check list')
  }
  for (const flag of ['first_pass', 'repeat_error']) {
    if (ticket[flag] !== undefined) check(ticket[flag] === null || typeof ticket[flag] === 'boolean', `${flag} must be boolean or null`)
  }
  for (const numKey of ['steps', 'active_minutes', 'tokens']) {
    check(ticket[numKey] === null || positiveInt(ticket[numKey]), `${numKey} must be a positive safe integer or null`)
  }
  validateUsage(ticket.worker_usage)
}

function selectCohort(tickets, options) {
  check(isPlainObject(options), 'options must be a plain object')
  for (const key of Object.keys(options)) check(key === 'window' || key === 'ids', 'Unknown option')
  check(!(options.window !== undefined && options.ids !== undefined), 'Cannot combine window and ids')

  const allIds = Object.keys(tickets)
  for (const id of allIds) {
    check(isTicketId(id), 'Ticket IDs must be canonical positive safe integer strings')
    validateTicket(tickets[id])
  }

  if (options.ids !== undefined) {
    check(Array.isArray(options.ids) && options.ids.length > 0, 'ids must be a non-empty array of ticket IDs')
    const seen = new Set()
    for (const id of options.ids) {
      check(isTicketId(id) && !seen.has(id), 'ids must be unique canonical positive safe integer strings')
      check(Object.hasOwn(tickets, id), 'Requested ticket ID is missing from tickets')
      seen.add(id)
    }
    return [...options.ids]
  }

  const sorted = allIds.sort((a, b) => Number(a) - Number(b))
  const win = options.window === undefined ? 10 : options.window
  if (win === null || win === 'all') return sorted
  check(positiveInt(win), 'window must be a positive safe integer, "all", or null')
  return sorted.slice(-win)
}

function summarizeScalar(entries, key) {
  let count = 0, missing = 0, sum = 0
  for (const entry of entries) {
    const v = entry[key]
    if (v === null) {
      missing++
    } else {
      count++
      sum = safeAdd(sum, v)
    }
  }
  return { count, missing, sum: count ? sum : null, mean: count ? roundRatio(sum, count) : null }
}

function summarizeUsage(entries) {
  let count = 0, missing = 0
  let runs = 0, input = 0, cached = 0, uncached = 0, output = 0, total = 0
  for (const entry of entries) {
    const u = entry.worker_usage ?? null
    if (u === null) {
      missing++
      continue
    }
    count++
    runs = safeAdd(runs, u.runs)
    input = safeAdd(input, u.input)
    cached = safeAdd(cached, u.cached_input)
    uncached = safeAdd(uncached, u.input - u.cached_input)
    output = safeAdd(output, u.output)
    total = safeAdd(total, u.total)
  }
  const part = s => (count ? { sum: s, mean: roundRatio(s, count) } : { sum: null, mean: null })
  return {
    count,
    missing,
    runs: part(runs),
    input: part(input),
    cachedInput: part(cached),
    uncachedInput: part(uncached),
    output: part(output),
    total: part(total),
  }
}

function summarizeBucket(entries) {
  return {
    tickets: entries.length,
    steps: summarizeScalar(entries, 'steps'),
    activeMinutes: summarizeScalar(entries, 'active_minutes'),
    estimatedTokens: summarizeScalar(entries, 'tokens'),
    workerUsage: summarizeUsage(entries),
  }
}

function summarizeFlag(entries, field, trueName) {
  let yes = 0, evaluated = 0, missing = 0
  for (const entry of entries) {
    const v = entry[field] ?? null
    if (v === null) {
      missing++
    } else {
      evaluated++
      if (v) yes++
    }
  }
  return {
    [trueName]: yes,
    evaluated,
    missing,
    pct: evaluated ? roundRatio(yes * 100, evaluated) : null,
  }
}

export function summarizeScores(input, options = {}) {
  fields(input, ['tickets'])
  check(isPlainObject(input.tickets), 'tickets must be a plain object')
  const ticketIds = selectCohort(input.tickets, options)
  const entries = ticketIds.map(id => input.tickets[id])
  const byComplexity = Object.fromEntries(
    COMPLEXITIES.map(level => [level, summarizeBucket(entries.filter(e => e.complexity === level))])
  )
  byComplexity.unknown = summarizeBucket(entries.filter(e => e.complexity === null))
  return {
    ticketIds,
    totalTickets: entries.length,
    firstPass: summarizeFlag(entries, 'first_pass', 'passed'),
    repeatErrors: summarizeFlag(entries, 'repeat_error', 'repeated'),
    overall: summarizeBucket(entries),
    byComplexity,
  }
}

function parseArgs(argv) {
  if (argv.length === 0) return {}
  if (argv.length === 2 && argv[0] === '--window') {
    if (argv[1] === 'all') return { window: 'all' }
    check(/^[1-9]\d*$/.test(argv[1]) && positiveInt(Number(argv[1])), 'window must be a positive integer or "all"')
    return { window: Number(argv[1]) }
  }
  if (argv.length === 2 && argv[0] === '--ids') {
    check(argv[1].length > 0, 'ids must be a comma-separated list of ticket IDs')
    return { ids: argv[1].split(',') }
  }
  throw new Error('Usage: node tools/ticket-metrics.mjs [--window <N|all> | --ids <id1,id2,...>] < scores.json')
}

// JSON.parse keeps only the last duplicate. Scan keys in each valid object,
// decoding escapes so "1" and "\\u0031" cannot silently collapse into one ticket.
function checkUniqueKeys(raw) {
  const stack = []
  for (const [token] of raw.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}]/g)) {
    if (token === '{') stack.push(new Set())
    else if (token === '}') stack.pop()
    else if (token.endsWith(':')) {
      const key = JSON.parse(token.slice(0, -1))
      check(!stack.at(-1).has(key), 'Duplicate JSON field')
      stack.at(-1).add(key)
    }
  }
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  const raw = readFileSync(0, 'utf8')
  let input
  try {
    input = JSON.parse(raw)
  } catch {
    throw new Error('Expected valid JSON on stdin')
  }
  checkUniqueKeys(raw)
  console.log(JSON.stringify(summarizeScores(input, options)))
}

if (import.meta.main ?? (process.argv[1] === import.meta.filename)) {
  try {
    main()
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
