const MAX_ANNOTATION_CHARS = 200
const TRIAGE_NOTE_PREFIX = '<br>🤖 triage'

/**
 * Rewrite reviewdog log lines in place according to triage verdicts.
 *
 * The reviewdog line format is `%t:%f:%l %m` (severity:path:line message).
 * Suppressed findings (policyDecision = suppress) are dropped entirely so
 * reviewdog never posts them; every other triaged finding carries a short
 * triage note appended to its comment. Untriaged and unparseable lines
 * pass through unchanged.
 */
export function applyTriageToLog (logLines, triageRows) {
  const byLocation = new Map()
  for (const r of triageRows ?? []) {
    if (!r || typeof r.file !== 'string' || !Number.isFinite(r.line)) continue
    const key = `${r.file}:${r.line}`
    if (!byLocation.has(key)) byLocation.set(key, [])
    byLocation.get(key).push(r)
  }
  const lines = []
  const suppressedLocations = []
  let suppressedCount = 0
  let annotatedCount = 0
  for (const raw of logLines ?? []) {
    const m = /^([A-Z]):(.+?):(\d+) (.*)$/.exec(raw)
    if (!m) {
      lines.push(raw)
      continue
    }
    const [, , file, lineStr, lineMsg] = m
    const candidates = byLocation.get(`${file}:${Number(lineStr)}`) ?? []
    // Multiple findings can share one file:line (different rules). When rows
    // carry their finding message, only the row whose message matches the
    // log line applies — an untriaged sibling finding on the same location
    // must not be dropped or annotated by another finding's verdict.
    const rows = candidates.filter((r) => !r.message || lineMsg.startsWith(r.message))
    const pool = rows.length > 0 ? rows : (candidates.some((r) => !r.message) ? candidates.filter((r) => !r.message) : [])
    if (pool.length === 0) {
      lines.push(raw)
      continue
    }
    // A line is only dropped when EVERY finding on it is suppressed; any
    // other decision keeps the line and appends one note per finding.
    if (pool.every((r) => r.decision === 'suppress')) {
      suppressedCount++
      suppressedLocations.push(`${file}:${Number(lineStr)}`)
      continue
    }
    annotatedCount++
    lines.push(pool.reduce((acc, r) => acc + note(r), raw))
  }
  return { lines, suppressedCount, annotatedCount, suppressedLocations }
}

function note (row) {
  const v = row.verdict ?? {}
  // Model-supplied reason text must not break the single-line log format or
  // the `<!-- ... -->` metadata markup: newlines would inject log lines,
  // a bare '-->' could close the comment early, and '](' would render an
  // attacker-controlled markdown link in the PR annotation.
  const reason = String(v.reason ?? '')
    .replace(/-->/g, '-- >')
    .replace(/\]\(/g, '] (')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_ANNOTATION_CHARS)
  return `${TRIAGE_NOTE_PREFIX} (${row.agent ?? 'agent'}): ${v.label ?? 'UNKNOWN'}/${v.confidence ?? 'low'} — ${reason}`
}
