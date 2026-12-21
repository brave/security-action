/**
 * Tests for the shared nudge thread helpers
 */
import { strict as assert } from 'assert'
import {
  findRepoParent,
  postAlertReply,
  postCcReply,
  postMessageReactions,
  removeMessageReactions,
  resetMissingScopeWarning,
  PARENT_EVENT_TYPE,
  ALERTS_EVENT_TYPE,
  CC_EVENT_TYPE
} from './nudgeThread.js'

const parentMsg = {
  ts: '100.0',
  metadata: {
    event_type: PARENT_EVENT_TYPE,
    event_payload: { org: 'brave', repo: 'brave/foo', weekId: '2026-W34' }
  }
}

// ---- findRepoParent ----

console.log('Testing findRepoParent...')

{
  const messages = [
    parentMsg,
    {
      ts: '200.0',
      metadata: {
        event_type: PARENT_EVENT_TYPE,
        event_payload: { repo: 'brave/bar' }
      }
    }
  ]
  assert.equal(
    findRepoParent(messages, 'brave/foo')?.ts, '100.0',
    'Should find the parent for the requested repo'
  )
  assert.equal(
    findRepoParent(messages, 'brave/nope'), undefined,
    'Should return undefined when the repo has no thread'
  )
}
console.log('  findRepoParent: matches on repo metadata')

{
  const messages = [
    parentMsg,
    {
      ts: '300.0',
      metadata: {
        event_type: PARENT_EVENT_TYPE,
        event_payload: { repo: 'brave/foo' }
      }
    }
  ]
  assert.equal(
    findRepoParent(messages, 'brave/foo').ts, '300.0',
    'Should prefer the newest parent'
  )
}
console.log('  findRepoParent: prefers the newest thread')

{
  const messages = [
    parentMsg,
    {
      ts: '50.0',
      metadata: {
        event_type: PARENT_EVENT_TYPE,
        event_payload: { repo: 'brave/foo', weekId: '2026-W33' }
      }
    }
  ]
  assert.equal(
    findRepoParent(messages, 'brave/foo', '2026-W33')?.ts, '50.0',
    'Should match the requested week'
  )
  assert.equal(
    findRepoParent(messages, 'brave/foo', '2026-W99'), undefined,
    'Should not match another week'
  )
  assert.equal(
    findRepoParent(messages, 'brave/foo')?.ts, '100.0',
    'Without a weekId the newest parent still matches'
  )
}
console.log('  findRepoParent: filters by weekId when given')

// ---- postAlertReply ----

console.log('\nTesting postAlertReply...')

{
  const calls = []
  const web = {
    chat: {
      postMessage: async (p) => {
        calls.push(p)
        return { ok: true, ts: '101.0' }
      }
    }
  }
  const chunk = '`pkg-1` by `CVE-2026-0001` with a `high` severity *Vulnerability 1*'

  const result = await postAlertReply(
    web, 'C001', '100.0', chunk, 'brave/foo'
  )

  assert.equal(result.ts, '101.0', 'Should return the posted reply')
  assert.equal(calls.length, 1, 'Should post exactly one reply')
  assert.equal(calls[0].channel, 'C001', 'Should target the channel')
  assert.equal(
    calls[0].thread_ts, '100.0',
    'The reply belongs to the parent thread'
  )
  assert.equal(
    calls[0].username, 'dependabot',
    'The reply is posted as the dependabot user'
  )
  assert.equal(
    calls[0].metadata.event_type, ALERTS_EVENT_TYPE,
    'The reply is tagged with the alerts event type'
  )
  assert.equal(
    calls[0].metadata.event_payload.kind, 'alerts',
    'The reply payload is tagged as findings'
  )
  assert.equal(
    calls[0].metadata.event_payload.repo, 'brave/foo',
    'The reply payload carries the repo'
  )
  assert.ok(
    JSON.stringify(calls[0].blocks).includes('pkg-1'),
    'The chunk is rendered as blocks'
  )
}
console.log('  postAlertReply: posts one chunk as an alerts-tagged thread reply')

// ---- postCcReply ----

console.log('\nTesting postCcReply...')

{
  const calls = []
  const web = {
    chat: {
      postMessage: async (p) => {
        calls.push(p)
        return { ok: true, ts: '103.0' }
      }
    }
  }
  const cc = 'cc <@U1> <@U2>'

  const result = await postCcReply(
    web, 'C001', '100.0', cc, 'brave/foo'
  )

  assert.equal(result.ts, '103.0', 'Should return the posted reply')
  assert.equal(calls.length, 1, 'Should post exactly one reply')
  assert.equal(calls[0].channel, 'C001', 'Should target the channel')
  assert.equal(
    calls[0].thread_ts, '100.0',
    'The cc belongs to the parent thread'
  )
  assert.equal(
    calls[0].username, 'dependabot',
    'The cc is posted as the dependabot user'
  )
  assert.equal(
    calls[0].text, cc,
    'The cc is sent as raw mrkdwn text so mentions notify'
  )
  assert.equal(
    JSON.stringify(calls[0].blocks),
    JSON.stringify([{
      type: 'section',
      text: { type: 'mrkdwn', text: cc }
    }]),
    'The cc renders as a single mrkdwn section, unescaped'
  )
  assert.equal(
    calls[0].metadata.event_type, CC_EVENT_TYPE,
    'The reply is tagged with the cc event type'
  )
  assert.equal(
    calls[0].metadata.event_payload.kind, 'cc',
    'The reply payload is tagged as the completion marker'
  )
  assert.equal(
    calls[0].metadata.event_payload.repo, 'brave/foo',
    'The reply payload carries the repo'
  )
}
console.log('  postCcReply: posts raw-text cc as the completing thread reply')

// ---- postMessageReactions / removeMessageReactions ----

console.log('\nTesting postMessageReactions...')

const NOW = new Date('2026-12-15T12:00:00.000Z')
const DAY_MS = 24 * 60 * 60 * 1000
const alertOpenedDaysAgo = (days, severity = 'high') => ({
  created_at: new Date(NOW.getTime() - days * DAY_MS).toISOString(),
  severity,
  security_advisory: { severity }
})

function reactionMockWeb ({ addFailFor = null, removeFailFor = null, raw = false } = {}) {
  // The once-per-run scope warning is module state; failing a
  // write here must not suppress reactions in later blocks.
  resetMissingScopeWarning()
  const calls = []
  const web = {
    reactions: {
      add: async p => {
        calls.push({ kind: 'add', ...p })
        if (raw && addFailFor === p.name) {
          return { ok: false, error: 'missing_scope' }
        }
        if (addFailFor === p.name) {
          const err = new Error('An API error occurred: missing_scope')
          err.data = { ok: false, error: 'missing_scope' }
          throw err
        }
        return { ok: true }
      },
      remove: async p => {
        calls.push({ kind: 'remove', ...p })
        if (raw && removeFailFor === p.name) {
          return { ok: false, error: 'no_reaction' }
        }
        if (removeFailFor === p.name) {
          const err = new Error('An API error occurred: missing_scope')
          err.data = { ok: false, error: 'missing_scope' }
          throw err
        }
        return { ok: true }
      }
    }
  }
  return { web, calls }
}

// Test: a tier applies -> reactions.add with channel/timestamp/name
{
  const { web, calls } = reactionMockWeb()
  const applied = await postMessageReactions(
    web, 'C001', '100.0', [alertOpenedDaysAgo(25)], { now: NOW }
  )
  assert.deepEqual(applied, ['exclamation'])
  assert.deepEqual(calls, [{
    kind: 'add', channel: 'C001', timestamp: '100.0', name: 'exclamation'
  }])
}
console.log('  postMessageReactions: reacts exclamation with exact args')

// Test: bangbang tier replaces exclamation (single call)
{
  const { web, calls } = reactionMockWeb()
  const applied = await postMessageReactions(
    web, 'C001', '100.0', [alertOpenedDaysAgo(50)], { now: NOW }
  )
  assert.deepEqual(applied, ['bangbang'])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].name, 'bangbang')
}
console.log('  postMessageReactions: bangbang past 6 weeks')

// Test: no tier -> no call
{
  const { web, calls } = reactionMockWeb()
  const applied = await postMessageReactions(
    web, 'C001', '100.0', [alertOpenedDaysAgo(5)], { now: NOW }
  )
  assert.deepEqual(applied, [])
  assert.equal(calls.length, 0)
}
console.log('  postMessageReactions: fresh alerts never react')

// Test: a critical alert reacts with fire (advisory severity read)
{
  const { web, calls } = reactionMockWeb()
  const applied = await postMessageReactions(
    web, 'C001', '100.0', [alertOpenedDaysAgo(5, 'critical')], { now: NOW }
  )
  assert.deepEqual(applied, ['fire'])
  assert.equal(calls[0].name, 'fire')
}
console.log('  postMessageReactions: critical alert reacts fire')

// Test: critical + old alert -> two reactions, age tier first
{
  const { web, calls } = reactionMockWeb()
  const applied = await postMessageReactions(
    web, 'C001', '100.0',
    [alertOpenedDaysAgo(50, 'critical')], { now: NOW }
  )
  assert.deepEqual(applied, ['bangbang', 'fire'])
  assert.deepEqual(calls.map(c => c.name), ['bangbang', 'fire'])
}
console.log('  postMessageReactions: age tier and fire are independent')

// Test: a KEV-listed or high-EPSS alert adds boom to the mix
{
  const { web, calls } = reactionMockWeb()
  const exploited = {
    created_at: new Date(NOW.getTime() - 50 * DAY_MS).toISOString(),
    severity: 'critical',
    security_advisory: {
      severity: 'critical',
      cve_id: 'CVE-2026-0001',
      epss: { percentage: 0.1, percentile: 0 }
    }
  }
  const kev = new Set(['CVE-2026-0001'])
  const applied = await postMessageReactions(
    web, 'C001', '100.0', [exploited], { now: NOW, kevCves: kev }
  )
  assert.deepEqual(applied, ['bangbang', 'fire', 'boom'])
  assert.deepEqual(calls.map(c => c.name),
    ['bangbang', 'fire', 'boom'])
}
console.log('  postMessageReactions: boom joins the tier and fire')

// Test: without a KEV set only EPSS drives boom
{
  const { web, calls } = reactionMockWeb()
  const epssOnly = {
    security_advisory: {
      cve_id: 'CVE-2026-0009',
      epss: { percentage: 0.62, percentile: 0.9 }
    }
  }
  const applied = await postMessageReactions(
    web, 'C001', '100.0', [epssOnly], { now: NOW }
  )
  assert.deepEqual(applied, ['boom'])
  assert.equal(calls.length, 1)
}
console.log('  postMessageReactions: EPSS alone reacts boom')

// Test: one failing reaction does not stop the other
{
  const { web, calls } = reactionMockWeb({ addFailFor: 'fire' })
  const applied = await postMessageReactions(
    web, 'C001', '100.0',
    [alertOpenedDaysAgo(50, 'critical')], { now: NOW }
  )
  assert.deepEqual(applied, ['bangbang'],
    'the failed write is not reported as applied')
  assert.equal(calls.length, 2, 'both reactions were attempted')
}
console.log('  postMessageReactions: thrown failure logged, not raised')

// Test: raw ok:false failure is swallowed too
{
  const { web, calls } = reactionMockWeb({ addFailFor: 'fire', raw: true })
  const applied = await postMessageReactions(
    web, 'C001', '100.0',
    [alertOpenedDaysAgo(50, 'critical')], { now: NOW }
  )
  assert.deepEqual(applied, ['bangbang'])
  assert.equal(calls.length, 2)
}
console.log('  postMessageReactions: ok:false failure logged, not raised')

// Test: already_reacted counts as success (both shapes)
{
  resetMissingScopeWarning()
  const calls = []
  const rawWeb = {
    reactions: {
      add: async () => ({ ok: false, error: 'already_reacted' })
    }
  }
  const applied = await postMessageReactions(
    rawWeb, 'C001', '100.0', [alertOpenedDaysAgo(25)], { now: NOW }
  )
  assert.deepEqual(applied, ['exclamation'])

  const throwingWeb = {
    reactions: {
      add: async () => {
        calls.push(1)
        const err = new Error('An API error occurred: already_reacted')
        err.data = { ok: false, error: 'already_reacted' }
        throw err
      }
    }
  }
  const again = await postMessageReactions(
    throwingWeb, 'C001', '100.0', [alertOpenedDaysAgo(25)], { now: NOW }
  )
  assert.deepEqual(again, ['exclamation'])
}
console.log('  postMessageReactions: already_reacted counts as success')

// ---- removeMessageReactions ----

console.log('\nTesting removeMessageReactions...')

// Test: exact args, removed names returned
{
  const { web, calls } = reactionMockWeb()
  const removed = await removeMessageReactions(
    web, 'C001', '100.0', ['exclamation', 'fire']
  )
  assert.deepEqual(removed, ['exclamation', 'fire'])
  assert.deepEqual(calls, [
    { kind: 'remove', channel: 'C001', timestamp: '100.0', name: 'exclamation' },
    { kind: 'remove', channel: 'C001', timestamp: '100.0', name: 'fire' }
  ])
}
console.log('  removeMessageReactions: removes with exact args')

// Test: empty list -> no calls
{
  const { web, calls } = reactionMockWeb()
  const removed = await removeMessageReactions(web, 'C001', '100.0', [])
  assert.deepEqual(removed, [])
  assert.equal(calls.length, 0)
}
console.log('  removeMessageReactions: nothing to remove, no calls')

// Test: no_reaction counts as success (both shapes)
{
  const { web } = reactionMockWeb({ removeFailFor: 'exclamation', raw: true })
  const removed = await removeMessageReactions(
    web, 'C001', '100.0', ['exclamation']
  )
  assert.deepEqual(removed, ['exclamation'],
    'no_reaction means the reaction was already absent')

  const throwingWeb = {
    reactions: {
      remove: async () => {
        const err = new Error('An API error occurred: no_reaction')
        err.data = { ok: false, error: 'no_reaction' }
        throw err
      }
    }
  }
  const again = await removeMessageReactions(
    throwingWeb, 'C001', '100.0', ['exclamation']
  )
  assert.deepEqual(again, ['exclamation'])
}
console.log('  removeMessageReactions: no_reaction counts as success')

// Test: other failures are logged, not raised
{
  const { web, calls } = reactionMockWeb({ removeFailFor: 'fire' })
  const removed = await removeMessageReactions(
    web, 'C001', '100.0', ['exclamation', 'fire']
  )
  assert.deepEqual(removed, ['exclamation'])
  assert.equal(calls.length, 2, 'the failed removal was attempted')
}
console.log('  removeMessageReactions: failure logged, not raised')

console.log('\n✅ All nudgeThread tests passed!')
