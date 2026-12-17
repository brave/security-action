/**
 * Tests for dependabotConstants module
 */
import { strict as assert } from 'assert'
import {
  DEFAULT_SKIP_HOTWORDS,
  Severity,
  ageReactionForAlerts,
  criticalReactionForAlerts,
  exploitedReactionForAlerts,
  nudgeSeverityForToday,
  severityKeysAbove
} from './dependabotConstants.js'

// ---- DEFAULT_SKIP_HOTWORDS ----

console.log('Testing DEFAULT_SKIP_HOTWORDS...')

assert.ok(Array.isArray(DEFAULT_SKIP_HOTWORDS), 'Should be an array')
assert.ok(DEFAULT_SKIP_HOTWORDS.length > 0, 'Should not be empty')
assert.ok(DEFAULT_SKIP_HOTWORDS.includes('dos'), 'Should include dos')
assert.ok(
  DEFAULT_SKIP_HOTWORDS.includes('denial of service'),
  'Should include denial of service'
)
console.log('  DEFAULT_SKIP_HOTWORDS: valid')

// ---- Severity ----

console.log('\nTesting Severity...')

assert.equal(Severity.low, 0)
assert.equal(Severity.medium, 1)
assert.equal(Severity.high, 2)
assert.equal(Severity.critical, 3)
console.log('  Severity: correct values')

// ---- nudgeSeverityForToday ----

console.log('\nTesting nudgeSeverityForToday...')

{
  const result = nudgeSeverityForToday()
  const today = new Date()
  const expected = today.getDate() <= 7 ? 'medium' : 'high'
  assert.equal(result, expected, `Should return ${expected} for day ${today.getDate()}`)
}
console.log('  nudgeSeverityForToday: correct for today')

// ---- severityKeysAbove ----

console.log('\nTesting severityKeysAbove...')

{
  const keys = severityKeysAbove('low')
  assert.deepEqual(keys, ['low', 'medium', 'high', 'critical'])
}
console.log('  severityKeysAbove: low includes all')

{
  const keys = severityKeysAbove('medium')
  assert.deepEqual(keys, ['medium', 'high', 'critical'])
}
console.log('  severityKeysAbove: medium includes medium+')

{
  const keys = severityKeysAbove('high')
  assert.deepEqual(keys, ['high', 'critical'])
}
console.log('  severityKeysAbove: high includes high+')

{
  const keys = severityKeysAbove('critical')
  assert.deepEqual(keys, ['critical'])
}
console.log('  severityKeysAbove: critical only')

// Test: accepts numeric values too
{
  const keys = severityKeysAbove(2)
  assert.deepEqual(keys, ['high', 'critical'])
}
console.log('  severityKeysAbove: accepts numeric input')

// ---- ageReactionForAlerts ----

console.log('\nTesting ageReactionForAlerts...')

const NOW = new Date('2026-12-15T12:00:00.000Z')
const DAY_MS = 24 * 60 * 60 * 1000
const alertOpenedDaysAgo = (days, extra = {}) => ({
  created_at: new Date(NOW.getTime() - days * DAY_MS).toISOString(),
  ...extra
})

// Test: no alerts, or no usable timestamps -> no reaction
{
  const unusable = [
    [],
    null,
    [{ number: 1 }],
    [{ created_at: 'garbage' }],
    // null is not the 1970 epoch: it is unusable.
    [{ created_at: null }],
    [{ created_at: null }, { number: 2 }]
  ]
  for (const alerts of unusable) {
    assert.equal(ageReactionForAlerts(alerts, NOW), null)
  }
}
console.log('  ageReactionForAlerts: missing timestamps mean no reaction')

// Test: fresh alerts carry no reaction
{
  const alerts = [alertOpenedDaysAgo(0), alertOpenedDaysAgo(20)]
  assert.equal(ageReactionForAlerts(alerts, NOW), null)
}
console.log('  ageReactionForAlerts: under 3 weeks -> none')

// Test: exactly 3 weeks is still no reaction ("longer than")
{
  const exact = [alertOpenedDaysAgo(21)]
  assert.equal(ageReactionForAlerts(exact, NOW), null)
}
console.log('  ageReactionForAlerts: exactly 21 days -> none')

// Test: past 3 weeks -> exclamation
{
  const pastBoundary = new Date(NOW.getTime() - 21 * DAY_MS - 1).toISOString()
  assert.equal(ageReactionForAlerts([{ created_at: pastBoundary }], NOW),
    'exclamation')
  assert.equal(ageReactionForAlerts([alertOpenedDaysAgo(25)], NOW),
    'exclamation')
  assert.equal(ageReactionForAlerts([alertOpenedDaysAgo(42)], NOW),
    'exclamation')
}
console.log('  ageReactionForAlerts: over 21 days up to 42 -> exclamation')

// Test: past 6 weeks -> bangbang instead of exclamation
{
  const pastBoundary = new Date(NOW.getTime() - 42 * DAY_MS - 1).toISOString()
  assert.equal(ageReactionForAlerts([{ created_at: pastBoundary }], NOW),
    'bangbang')
  assert.equal(ageReactionForAlerts([alertOpenedDaysAgo(50)], NOW), 'bangbang')
}
console.log('  ageReactionForAlerts: over 42 days -> bangbang')

// Test: the oldest alert decides
{
  const alerts = [alertOpenedDaysAgo(5), alertOpenedDaysAgo(50)]
  assert.equal(ageReactionForAlerts(alerts, NOW), 'bangbang')
  const mixed = [alertOpenedDaysAgo(25), alertOpenedDaysAgo(2)]
  assert.equal(ageReactionForAlerts(mixed, NOW), 'exclamation')
  // An unusable timestamp among usable ones is ignored.
  const withGarbage = [alertOpenedDaysAgo(25), { number: 9 }]
  assert.equal(ageReactionForAlerts(withGarbage, NOW), 'exclamation')
}
console.log('  ageReactionForAlerts: oldest alert decides, garbage ignored')

// ---- criticalReactionForAlerts ----

console.log('\nTesting criticalReactionForAlerts...')

const criticalAlert = (severity = 'critical') => ({
  severity,
  security_advisory: { severity }
})

// Test: any critical alert -> fire
{
  const both = [criticalAlert(), criticalAlert('high')]
  assert.equal(criticalReactionForAlerts(both), 'fire')
  assert.equal(criticalReactionForAlerts([criticalAlert()]), 'fire')
}
console.log('  criticalReactionForAlerts: any critical alert reacts fire')

// Test: no critical alert -> null
{
  const cases = [
    [criticalAlert('high')],
    [criticalAlert('medium')],
    [],
    null,
    [{ number: 1 }]
  ]
  for (const alerts of cases) {
    assert.equal(criticalReactionForAlerts(alerts), null)
  }
}
console.log('  criticalReactionForAlerts: no critical alert means no reaction')

// Test: the advisory severity wins over a stale top-level one
{
  const advisoryWins = [{
    severity: 'high',
    security_advisory: { severity: 'critical' }
  }]
  assert.equal(criticalReactionForAlerts(advisoryWins), 'fire')
}
console.log('  criticalReactionForAlerts: advisory severity preferred')

// ---- exploitedReactionForAlerts ----

console.log('\nTesting exploitedReactionForAlerts...')

const exploitableAlert = ({ cveId = 'CVE-2026-0001', epss = null } = {}) => ({
  security_advisory: {
    cve_id: cveId,
    ...(epss == null ? {} : { epss: { percentage: epss, percentile: 0 } })
  }
})

// Test: a KEV-listed CVE reacts boom regardless of EPSS
{
  const kev = new Set(['CVE-2026-0001'])
  assert.equal(
    exploitedReactionForAlerts([exploitableAlert({ cveId: 'CVE-2026-0001' })], kev),
    'boom'
  )
  assert.equal(
    exploitedReactionForAlerts([exploitableAlert({ cveId: 'CVE-2026-0001', epss: 0.001 })], kev),
    'boom'
  )
}
console.log('  exploitedReactionForAlerts: KEV membership reacts boom')

// Test: EPSS at or above the threshold reacts boom
{
  const cases = [
    [0.5, 'boom'],
    [0.9, 'boom'],
    [0.49, null]
  ]
  for (const [epss, expected] of cases) {
    assert.equal(
      exploitedReactionForAlerts([exploitableAlert({ epss })], new Set()),
      expected
    )
  }
}
console.log('  exploitedReactionForAlerts: EPSS threshold is inclusive')

// Test: no signal -> no reaction
{
  const noSignal = [
    [exploitableAlert({ epss: 0.1 })],
    [exploitableAlert({ cveId: 'CVE-2026-0001' })],
    [],
    null,
    [{ number: 1 }],
    [{ security_advisory: { cve_id: null, epss: null } }]
  ]
  for (const alerts of noSignal) {
    assert.equal(exploitedReactionForAlerts(alerts, new Set()), null)
  }
}
console.log('  exploitedReactionForAlerts: no KEV hit and low EPSS means no reaction')

// Test: the first exploited alert wins, garbage is skipped
{
  const kev = new Set(['CVE-2026-0002'])
  const alerts = [
    exploitableAlert({ epss: 0.1 }),
    null,
    exploitableAlert({ cveId: 'CVE-2026-0002' })
  ]
  assert.equal(exploitedReactionForAlerts(alerts, kev), 'boom')
}
console.log('  exploitedReactionForAlerts: garbage alerts are skipped')

console.log('\n✅ All dependabotConstants tests passed!')
