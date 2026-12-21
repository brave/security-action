// Shared constants and helpers for Dependabot-related
// modules (nudge, dismiss, reconciliation).

export const DEFAULT_SKIP_HOTWORDS = [
  'dos',
  'denial of service',
  'redos',
  'denial-of-service',
  'memory explosion',
  'inefficient regular expression',
  'regular expression complexity'
]

// Severity enum used by both nudge and dismiss.
export const Severity = {
  low: 0,
  medium: 1,
  high: 2,
  critical: 3
}

// Compute the minimum severity level that matches
// the nudge action's date-based logic:
//   - 'medium' if today is within the first 7 days
//     of the month (matching the nudge action)
//   - 'high' otherwise
//
// The nudge action (action.cjs) uses getDate() <= 7;
// this helper replicates that logic exactly. An optional `date`
// may be injected for testing.
export function nudgeSeverityForToday (date = new Date()) {
  return date.getDate() <= 7 ? 'medium' : 'high'
}

// Monday of the ISO week containing `date` (local time, matching
// the local getDate() used by nudgeSeverityForToday).
export function mondayOfIsoWeek (date = new Date()) {
  const monday = new Date(date)
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7))
  return monday
}

// Severity threshold the nudge used for the ISO week containing
// `date`. The nudge runs on Mondays and applies the day-of-month
// rule to that Monday, so every other run in the same week
// (reconciliation, refresh) must derive its threshold from the
// Monday as well. Using today's date instead would let a run one
// day past a month boundary qualify more alerts than the week's
// nudge posted (2026-08-31 incident: nudge on Monday Aug 31 at
// 'high', reconcile on Sep 1 at 'medium' appended 5 medium alerts
// to a high-only thread mid-week).
export function nudgeSeverityForWeek (date = new Date()) {
  return nudgeSeverityForToday(mondayOfIsoWeek(date))
}

// Return the severity keys at or above `minlevel`.
// E.g. severityKeysAbove('high') => ['high','critical']
export function severityKeysAbove (minlevel) {
  const min = typeof minlevel === 'string'
    ? Severity[minlevel]
    : minlevel
  return Object.keys(Severity).filter(
    s => Severity[s] >= min
  )
}

// Alert-age reaction tiers for a nudge thread's parent post:
// once the repo's oldest qualifying alert has been open longer
// than 3 weeks the parent carries :exclamation:, past 6 weeks
// it carries :bangbang: instead (a higher tier supersedes the
// lower one when a fresh parent is posted; the reconcile's
// downgrade-only clearing deliberately keeps the lower tier
// until then). Thresholds are
// "longer than", so an alert at exactly the boundary stays in
// the tier below.
export const AGE_REACTIONS = [
  { name: 'exclamation', afterDays: 21 },
  { name: 'bangbang', afterDays: 42 }
]

// :fire: marks any open critical alert, independent of the
// alert-age tiers: a parent can carry both.
export const CRITICAL_REACTION = 'fire'

// :boom: marks an exploited vulnerability: the CVE is in the
// CISA Known Exploited Vulnerabilities (KEV) catalog, or the
// advisory's EPSS score (probability of exploitation in the
// next 30 days) is at or above the threshold. Independent of
// the other reactions; a parent can carry all three kinds.
export const BOOM_REACTION = 'boom'
export const EPSS_BOOM_THRESHOLD = 0.5

// A development-dependency alert: the same predicate that appends
// the ' (dev)' marker to the alert reply (buildRepoMessage).
// Dev-only findings do not justify parent reactions — dev
// dependencies do not ship, so they do not page anyone (this
// mirrors the #secops-hotspots expectation that a repo whose
// alerts are all dev-scoped stays reaction-free).
export function isDevScopedAlert (alert) {
  return alert?.dependency?.scope === 'development'
}

// The alerts reactions are computed from: everything that is not
// explicitly development. A missing scope counts as runtime, so a
// half-shaped alert must not slip out of the reaction logic.
export function runtimeAlerts (alerts) {
  return (alerts || []).filter(a => !isDevScopedAlert(a))
}

const DAY_MS = 24 * 60 * 60 * 1000

// Reaction emoji name for a repo's open alerts at `now`
// (defaults to the current time), or null when no tier applies.
// The oldest runtime alert decides (dev-dependency alerts never
// count); alerts without a usable created_at are ignored, and a
// repo where none of the runtime alerts carries a parseable
// timestamp gets no reaction.
export function ageReactionForAlerts (alerts, now = new Date()) {
  const t = new Date(now).getTime()
  if (!Number.isFinite(t)) return null
  let oldest = null
  for (const a of runtimeAlerts(alerts)) {
    // null and undefined are both unusable (new Date(null)
    // would wrongly parse as the 1970 epoch).
    const raw = a ? a.created_at : null
    const c = raw == null ? NaN : new Date(raw).getTime()
    if (!Number.isFinite(c)) continue
    if (oldest === null || c < oldest) oldest = c
  }
  if (oldest === null) return null
  const ageDays = (t - oldest) / DAY_MS
  return AGE_REACTIONS
    .filter(tier => ageDays > tier.afterDays)
    .pop()?.name ?? null
}

// Reaction emoji name when any of the repo's open runtime alerts
// is critical (:fire:), or null. Dev-dependency alerts never
// react. Reads the same severity field the nudge scanner does:
// the advisory severity, falling back to a top-level one.
export function criticalReactionForAlerts (alerts) {
  for (const a of runtimeAlerts(alerts)) {
    if (!a) continue
    if (Severity[a.security_advisory?.severity || a.severity] ===
      Severity.critical) {
      return CRITICAL_REACTION
    }
  }
  return null
}

// Reaction emoji name when any of the repo's open runtime alerts
// is known exploited (:boom:): its CVE is in the KEV catalog
// (`kevCves`, fetched via fetchKevCves in exploitedVulns.js)
// or its EPSS percentage is at or above EPSS_BOOM_THRESHOLD.
// Dev-dependency alerts never react. Advisory epss is the live
// REST shape
// {percentage: 0..1 fraction, percentile} — the fraction is
// compared, not a 0-100 score. Alerts without an EPSS score
// need the KEV path — advisories without a CVE cannot match
// the catalog.
export function exploitedReactionForAlerts (alerts, kevCves = new Set()) {
  // Explicit null/undefined from a half-wired caller must not
  // crash the per-repo catch after the thread was posted.
  const kev = kevCves instanceof Set ? kevCves : new Set()
  for (const a of runtimeAlerts(alerts)) {
    if (!a) continue
    const advisory = a.security_advisory || {}
    const cve = advisory.cve_id || a.cve_id
    if (cve && kev.has(cve)) return BOOM_REACTION
    const epss = advisory.epss?.percentage
    if (typeof epss === 'number' && epss >= EPSS_BOOM_THRESHOLD) {
      return BOOM_REACTION
    }
  }
  return null
}
