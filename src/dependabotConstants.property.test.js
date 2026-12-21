/**
 * Property tests for dependabotConstants (fast-check).
 */
import { test } from 'node:test'
import assert from 'assert'
import fc from 'fast-check'
import {
  Severity,
  ageReactionForAlerts,
  criticalReactionForAlerts,
  exploitedReactionForAlerts,
  nudgeSeverityForToday,
  severityKeysAbove
} from './dependabotConstants.js'

const ORDERED = ['low', 'medium', 'high', 'critical']
const levelArb = fc.constantFrom(...ORDERED)

test('property: keys at or above always include the level itself', async () => {
  await fc.assert(fc.asyncProperty(levelArb, level => {
    assert.ok(severityKeysAbove(level).includes(level))
  }))
})

test('property: keys at or above form a contiguous suffix of the ordered levels', async () => {
  await fc.assert(fc.asyncProperty(levelArb, level => {
    const keys = severityKeysAbove(level)
    const expected = ORDERED.slice(ORDERED.indexOf(level))
    assert.deepEqual(keys, expected)
  }))
})

test('property: numeric and string levels agree', async () => {
  await fc.assert(fc.asyncProperty(levelArb, level => {
    assert.deepEqual(severityKeysAbove(Severity[level]), severityKeysAbove(level))
  }))
})

test('property: severity values strictly increase low -> critical', () => {
  ORDERED.reduce((prev, level) => {
    assert.ok(Severity[level] > prev, `${level} must exceed previous severity`)
    return Severity[level]
  }, -1)
})

test('property: nudge severity is medium exactly within the first 7 days of the month', async () => {
  await fc.assert(fc.asyncProperty(
    fc.integer({ min: 2000, max: 2100 }),
    fc.integer({ min: 0, max: 11 }),
    fc.integer({ min: 1, max: 28 }),
    (year, month, day) => {
      const date = new Date(year, month, day)
      const severity = nudgeSeverityForToday(date)
      assert.equal(severity, day <= 7 ? 'medium' : 'high')
    }
  ))
})

test('property: nudge severity is always medium or high', async () => {
  await fc.assert(fc.asyncProperty(
    fc.integer({ min: 2000, max: 2100 }),
    fc.integer({ min: 0, max: 11 }),
    fc.integer({ min: 1, max: 28 }),
    (year, month, day) => {
      assert.ok(['medium', 'high'].includes(nudgeSeverityForToday(new Date(year, month, day))))
    }
  ))
})

// Alert-age reaction: the tier depends only on the age of the
// oldest open alert and never decreases as alerts get older.
const now = new Date('2026-12-15T12:00:00.000Z')
const DAY_MS = 24 * 60 * 60 * 1000

test('property: age reaction is monotone in the alert age', async () => {
  await fc.assert(fc.asyncProperty(
    fc.integer({ min: 0, max: 400 }),
    fc.integer({ min: 0, max: 400 }),
    (d1, d2) => {
      const rank = r => (r === null ? 0 : r === 'exclamation' ? 1 : 2)
      const older = Math.max(d1, d2)
      const younger = Math.min(d1, d2)
      const alerts = [
        { created_at: new Date(now.getTime() - older * DAY_MS).toISOString() },
        { created_at: new Date(now.getTime() - younger * DAY_MS).toISOString() }
      ]
      assert.ok(
        rank(ageReactionForAlerts(alerts, now)) >=
        rank(ageReactionForAlerts([alerts[1]], now)),
        `older alert (${older}d) must not lower the tier`
      )
    }
  ))
})

test('property: age reaction matches the tier thresholds exactly', async () => {
  await fc.assert(fc.asyncProperty(
    fc.integer({ min: 0, max: 400 }),
    days => {
      const alerts = [{
        created_at: new Date(now.getTime() - days * DAY_MS).toISOString()
      }]
      const expected =
        days > 42
          ? 'bangbang'
          : days > 21
            ? 'exclamation'
            : null
      assert.equal(ageReactionForAlerts(alerts, now), expected)
    }
  ))
})

test('property: alerts without created_at never produce a reaction', async () => {
  await fc.assert(fc.asyncProperty(
    fc.integer({ min: 1, max: 100 }),
    n => {
      const alerts = Array.from({ length: n }, () => ({}))
      assert.equal(ageReactionForAlerts(alerts, now), null)
    }
  ))
})

// Dev-scope invariance: a development-dependency alert must never
// change what a repo's runtime alerts earn, no matter its age,
// severity, EPSS score or KEV membership.
const alertArb = fc.record({
  ageDays: fc.option(fc.integer({ min: 0, max: 400 }), { nil: null }),
  severity: fc.constantFrom('low', 'medium', 'high', 'critical'),
  cveId: fc.option(
    fc.constantFrom('CVE-2026-0001', 'CVE-2026-0002'),
    { nil: null }
  ),
  epss: fc.option(
    fc.double({ min: 0, max: 1, noNaN: true }),
    { nil: null }
  )
}).map(({ ageDays, severity, cveId, epss }) => ({
  ...(ageDays == null
    ? {}
    : { created_at: new Date(now.getTime() - ageDays * DAY_MS).toISOString() }),
  severity,
  security_advisory: {
    severity,
    ...(cveId == null ? {} : { cve_id: cveId }),
    ...(epss == null ? {} : { epss: { percentage: epss, percentile: 0 } })
  }
}))

const kev = new Set(['CVE-2026-0001'])
const devVersion = alert => ({ ...alert, dependency: { scope: 'development' } })
const reactionsFor = alerts => [
  ageReactionForAlerts(alerts, now),
  criticalReactionForAlerts(alerts),
  exploitedReactionForAlerts(alerts, kev)
]

test('property: dev-scoped alerts never change any reaction', async () => {
  await fc.assert(fc.asyncProperty(
    fc.array(alertArb, { maxLength: 5 }),
    fc.array(alertArb, { maxLength: 5 }),
    (runtime, dev) => {
      const mixed = [...runtime, ...dev.map(devVersion)]
      assert.deepEqual(reactionsFor(mixed), reactionsFor(runtime))
    }
  ))
})

test('property: an all-dev repository earns no reaction at all', async () => {
  await fc.assert(fc.asyncProperty(
    fc.array(alertArb, { maxLength: 5 }),
    dev => {
      assert.deepEqual(reactionsFor(dev.map(devVersion)), [null, null, null])
    }
  ))
})
