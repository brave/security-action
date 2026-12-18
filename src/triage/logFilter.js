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
  // rows sharing one location AND one message form an ordered group; the
  // k-th identical log line pairs with the k-th row of its group.
  const msgRows = new Map()
  for (const r of triageRows ?? []) {
    if (!r || typeof r.file !== 'string' || !Number.isFinite(r.line)) continue
    const key = `${r.file}:${r.line}`
    if (!byLocation.has(key)) byLocation.set(key, [])
    byLocation.get(key).push(r)
    const msgKey = `${key}\u0000${r.message ?? ''}`
    if (!msgRows.has(msgKey)) msgRows.set(msgKey, [])
    msgRows.get(msgKey).push(r)
  }
  // occurrence counter per (location, exact line text)
  const lineOcc = new Map()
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
    const key = `${file}:${Number(lineStr)}`
    const candidates = byLocation.get(key) ?? []
    // Multiple findings can share one file:line (different rules). Rows that
    // carry their finding message only apply to lines they prefix-match, and
    // identical duplicate findings zip one row per line occurrence so each
    // verdict lands on exactly its own finding — an untriaged sibling or an
    // already-paired duplicate must not be dropped or annotated twice.
    const occKey = `${key}\u0000${lineMsg}`
    const occ = (lineOcc.get(occKey) ?? 0) + 1
    lineOcc.set(occKey, occ)
    const rows = []
    const wildcards = []
    for (const r of candidates) {
      if (!r.message) {
        wildcards.push(r)
        continue
      }
      if (!lineMsg.startsWith(r.message)) continue
      const group = msgRows.get(`${key}\u0000${r.message}`)
      if (group[occ - 1] === r) rows.push(r)
    }
    const pool = rows.length > 0 ? rows : wildcards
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
    // Annotations go before the trailing ",<assignees>" tail (the line format
    // is `E:file:line msg <!--meta-->,assignees`), otherwise the assignee
    // field would swallow the note and break Cc parsing downstream.
    const suffix = /^(.*?-->)(,.*)$/.exec(raw)
    const base = suffix ? suffix[1] : raw
    const tail = suffix ? suffix[2] : ''
    lines.push(pool.reduce((acc, r) => acc + note(r), base) + tail)
  }
  return { lines, suppressedCount, annotatedCount, suppressedLocations }
}

function note (row) {
  const v = row.verdict ?? {}
  // Model-supplied reason text must not break the single-line log format or
  // the `<!-- ... -->` metadata markup: newlines would inject log lines, a
  // bare '-->' could close the comment early, '](' would render an
  // attacker-controlled markdown link, raw HTML could smuggle markup, and
  // '@name'/'#123' could ping real users or auto-link issues.
  // Neutralize injection vectors before the note lands in a PR comment:
  // newline splits the log line, '-->' would close the metadata comment,
  // '](' renders a markdown link, raw HTML/mentions auto-link, and token
  // shapes (ghp_/gho_/github_pat_) must never survive into public text.
  const reason = String(v.reason ?? '')
    .replace(/gh[posr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}/g, '[redacted]')
    // Provider key shapes (sk-or-v1-..., sk-ant-..., sk-...) must not survive
    // into public notes even when echoed through a symlinked file read.
    .replace(/sk-[A-Za-z0-9_-]{16,}/g, '[redacted]')
    // checkout stores credentials as "Authorization: basic <base64>"; the
    // base64 form carries the raw token without any gh*_ prefix shape.
    .replace(/authorization:\s*(?:\w+\s*)?[A-Za-z0-9+/=]{8,}/gi, '[redacted]')
    .replace(/x-access-token:[^"'`\s]{8,}/gi, '[redacted]')
    .replace(/-->/g, '-- >')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/@(?=\w)/g, '@\u200B')
    .replace(/\]\(/g, '] (')
    // bare URLs auto-link and '#123'/'org/repo#123' cross-reference issues:
    // break the scheme separator and insert a zero-width space after '#'
    // so GitHub renders them as plain text.
    .replace(/:\/\//g, ':/ /')
    .replace(/#(?=\d)/g, '#\u200B')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_ANNOTATION_CHARS)
  return `${TRIAGE_NOTE_PREFIX} (${row.agent ?? 'agent'}): ${v.label ?? 'UNKNOWN'}/${v.confidence ?? 'low'} — ${reason}`
}
