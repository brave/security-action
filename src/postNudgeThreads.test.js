/**
 * Tests for postNudgeThreads module
 */
import { strict as assert } from 'assert'
import postNudgeThreads from './postNudgeThreads.js'
import { PARENT_EVENT_TYPE, resetMissingScopeWarning } from './nudgeThread.js'
import { buildRepoMessage, groupAlerts } from './dependabotNudge.js'
import { chunkNudgeMessage } from './slackUtils.js'

// Cap pace() sleeps for the whole suite: reaction writes pace
// 1.2s each, which turns reaction tests into real-time waits.
const __origSetTimeout = globalThis.setTimeout
globalThis.setTimeout = (cb, ms) => __origSetTimeout(cb, Math.min(Number(ms) || 0, 1))

function makeAlert (n, severity = 'high') {
  return {
    number: n,
    html_url: `https://github.com/brave/foo/security/dependabot/${n}`,
    severity,
    dependency: { package: { name: `pkg-${n}` }, scope: 'runtime' },
    security_advisory: {
      summary: `Vulnerability ${n}`,
      description: `# Title\n\nBad things in pkg-${n}.\n`,
      severity,
      cve_id: `CVE-2026-000${n}`,
      ghsa_id: `GHSA-000${n}`
    },
    security_vulnerability: {
      first_patched_version: { identifier: '1.2.3' }
    }
  }
}

const ccText = 'cc <@U1> <@U2>'

const alerts = [makeAlert(1), makeAlert(2), makeAlert(3)]
const { message, total, critical } = buildRepoMessage({ alerts })
const nudges = [{
  repo: 'brave/foo',
  message,
  cc: ccText,
  total,
  critical,
  alerts
}]

const PARENT_TS = '201.0'

function parentMessage (weekId = '2026-W34') {
  return {
    ts: PARENT_TS,
    reply_count: 0,
    username: 'dependabot',
    metadata: {
      event_type: PARENT_EVENT_TYPE,
      event_payload: { org: 'brave', repo: 'brave/foo', weekId }
    }
  }
}

function buildMockWeb ({
  channelMessages = [],
  thread = [],
  updateFail = [],
  reactFailFor = []
} = {}) {
  // The once-per-run scope warning is module state; failing a
  // reaction here must not suppress reactions in later tests.
  resetMissingScopeWarning()
  const calls = { posted: [], updated: [], reacted: [], unreacted: [], sequence: [] }
  let replySeq = 0
  const web = {
    chat: {
      postMessage: async (p) => {
        calls.posted.push(p)
        calls.sequence.push(
          `post:${p.metadata?.event_payload?.kind || 'parent'}`
        )
        // Each thread reply gets its own ts so per-reply
        // reaction assertions can tell the replies apart.
        return { ok: true, ts: p.thread_ts ? `201.${++replySeq}` : PARENT_TS }
      },
      update: async (p) => {
        if (updateFail.includes(p.ts)) throw new Error('update failed')
        calls.updated.push(p)
        calls.sequence.push(`update:${p.ts}`)
        return { ok: true }
      },
      delete: async (p) => ({ ok: true })
    },
    reactions: {
      add: async (p) => {
        calls.reacted.push(p)
        calls.sequence.push(`react:${p.name}`)
        if (reactFailFor.includes(p.name)) {
          const err = new Error('An API error occurred: missing_scope')
          err.data = { ok: false, error: 'missing_scope' }
          throw err
        }
        return { ok: true }
      },
      remove: async (p) => {
        calls.unreacted.push(p)
        calls.sequence.push(`unreact:${p.name}`)
        return { ok: true }
      }
    },
    conversations: {
      list: async () => ({
        channels: [{ name: 'secops-hotspots', id: 'C001' }],
        response_metadata: {}
      }),
      history: async () => ({
        messages: channelMessages,
        has_more: false,
        response_metadata: {}
      }),
      replies: async () => ({ messages: thread })
    }
  }
  return { web, calls }
}

function run (web, messages, opts = {}) {
  return postNudgeThreads({
    web,
    channelId: 'C001',
    messages,
    nudges,
    weekId: '2026-W34',
    debug: false,
    ...opts
  })
}

console.log('Testing postNudgeThreads...')

// Test: a fresh repo gets a parent without the cc (no
// notification), then one reply per alert, then the parent
// is edited to show the cc (edits never notify), and the
// raw-text cc reply lands last as the single notification
{
  const { web, calls } = buildMockWeb()
  await run(web, [])

  const parentPost = calls.posted.find(
    p => p.metadata?.event_type === PARENT_EVENT_TYPE
  )
  assert.ok(parentPost, 'Should post a thread parent')
  assert.ok(
    !parentPost.thread_ts,
    'The parent is a top-level message'
  )
  assert.equal(
    parentPost.metadata.event_payload.weekId, '2026-W34',
    'The parent should be tagged with the week'
  )
  const parentText = parentPost.blocks[0].text.text
  assert.ok(
    parentText.includes('open Dependabot issues'),
    'The parent carries the summary'
  )
  assert.ok(
    !parentText.includes('cc <@'),
    'The parent is posted without the cc: its post must not notify'
  )

  const chunkPosts = calls.posted.filter(
    p => p.metadata?.event_payload?.kind === 'alerts'
  )
  assert.equal(
    chunkPosts.length, alerts.length,
    'One reply per alert, not one aggregated message'
  )
  for (const post of chunkPosts) {
    assert.equal(
      post.thread_ts, PARENT_TS,
      'Findings belong in the thread'
    )
  }

  const parentEdit = calls.updated.find(u => u.ts === PARENT_TS)
  assert.ok(parentEdit, 'Should edit the parent to show the cc inline')
  assert.ok(
    JSON.stringify(parentEdit.blocks).includes(ccText),
    'The parent edit carries the mentions for the channel overview'
  )

  const ccPost = calls.posted.find(
    p => p.metadata?.event_payload?.kind === 'cc'
  )
  assert.ok(ccPost, 'Should post the cc reply')
  assert.equal(ccPost.thread_ts, PARENT_TS, 'The cc is a thread reply')
  assert.equal(ccPost.text, ccText, 'The cc is sent as raw text')
  assert.equal(
    calls.sequence[calls.sequence.length - 1], 'post:cc',
    'The cc completion marker is the last write'
  )
  assert.ok(
    calls.sequence.indexOf(`update:${PARENT_TS}`) <
      calls.sequence.indexOf('post:cc'),
    'The parent must be finalized before the cc marker'
  )
}
console.log('  postNudgeThreads: parent, per-alert replies, parent edit, cc last')

// Test: a failed parent edit keeps the cc marker away so the
// thread stays incomplete for the next run
{
  const { web, calls } = buildMockWeb({ updateFail: [PARENT_TS] })
  await run(web, [])

  assert.ok(
    calls.posted.some(p => p.metadata?.event_payload?.kind === 'alerts'),
    'Findings are posted before the parent edit'
  )
  assert.ok(
    !calls.posted.some(p => p.metadata?.event_payload?.kind === 'cc'),
    'A failed parent edit must not be marked complete'
  )
}
console.log('  postNudgeThreads: no cc after a failed parent edit')

// Test: an existing thread is refreshed in place, never
// re-posted, and completed with its cc reply
{
  const parent = { ...parentMessage(), reply_count: 1 }
  const { web, calls } = buildMockWeb({
    channelMessages: [parent],
    thread: [
      parent,
      {
        ts: '201.1',
        metadata: { event_payload: { repo: 'brave/foo', kind: 'alerts' } }
      }
    ]
  })
  await run(web, [parent])
  assert.equal(
    calls.posted.filter(p => p.metadata?.event_type === PARENT_EVENT_TYPE).length, 0,
    'Should not post a second parent'
  )
  const ccPost = calls.posted.find(
    p => p.metadata?.event_payload?.kind === 'cc'
  )
  assert.equal(
    calls.posted.filter(p => p.metadata?.event_payload?.kind === 'cc').length, 1,
    'The refreshed thread is completed with exactly one cc reply'
  )
  assert.equal(ccPost.thread_ts, PARENT_TS, 'The cc lands in the thread')
}
console.log('  postNudgeThreads: refreshes an existing thread in place')

// Test: when the refresh reports a failure the thread is
// left as-is so the next run retries it
{
  const parent = { ...parentMessage(), reply_count: 1 }
  const { web, calls } = buildMockWeb({
    channelMessages: [parent],
    thread: [
      parent,
      {
        ts: '201.1',
        metadata: { event_payload: { repo: 'brave/foo', kind: 'alerts' } }
      }
    ],
    updateFail: ['201.1']
  })
  await run(web, [parent])
  assert.equal(
    calls.posted.filter(p => p.metadata?.event_type === PARENT_EVENT_TYPE).length, 0,
    'A failed refresh must not fall back to posting a new thread'
  )
}
console.log('  postNudgeThreads: leaves a failed refresh for the next run')

// Test: a parent from an earlier week does not satisfy the
// current week's nudge
{
  const oldParent = {
    ...parentMessage('2026-W33'),
    ts: '101.0',
    reply_count: 1
  }
  const { web, calls } = buildMockWeb({
    channelMessages: [oldParent],
    thread: [
      oldParent,
      {
        ts: '101.1',
        metadata: { event_payload: { repo: 'brave/foo', kind: 'alerts' } }
      }
    ]
  })
  await run(web, [oldParent])

  assert.ok(
    calls.posted.some(p => p.metadata?.event_type === PARENT_EVENT_TYPE),
    'A new week needs a new thread'
  )
}
console.log('  postNudgeThreads: posts a new thread for a new week')

// Test: a parent created after our history snapshot (a
// concurrent run) is adopted instead of posting a duplicate
// thread and double-pinging the maintainers
{
  const parent = parentMessage()
  const { web, calls } = buildMockWeb({ channelMessages: [parent] })
  // Stale snapshot: the run started before the parent existed.
  await run(web, [])

  assert.ok(
    !calls.posted.some(p => p.metadata?.event_type === PARENT_EVENT_TYPE),
    'Should not post a second parent for the same week'
  )
  const chunkPosts = calls.posted.filter(
    p => p.metadata?.event_payload?.kind === 'alerts'
  )
  assert.ok(chunkPosts.length > 0, 'Should still fill in the findings')
  assert.equal(
    chunkPosts[0].thread_ts, PARENT_TS,
    'Findings belong to the adopted thread'
  )
}
console.log('  postNudgeThreads: adopts a parent from a concurrent run')

// Test: a new thread whose oldest alert is open past 3 weeks
// gets the exclamation reaction on the parent, after the cc
// reply so the completion marker keeps its meaning
{
  const { web, calls } = buildMockWeb()
  const oldAlerts = alerts.map(a => ({
    ...a,
    created_at: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()
  }))
  const { message: m, total: t, critical: c } =
    buildRepoMessage({ alerts: oldAlerts })
  await postNudgeThreads({
    web,
    channelId: 'C001',
    messages: [],
    nudges: [{ repo: 'brave/foo', message: m, cc: ccText, total: t, critical: c, alerts: oldAlerts }],
    weekId: '2026-W34'
  })

  // Parent plus one per reply: every runtime alert is 30 days.
  assert.equal(calls.reacted.length, alerts.length + 1)
  const parentAdd = calls.reacted.find(r => r.timestamp === PARENT_TS)
  assert.ok(parentAdd, 'the parent reaction is present')
  assert.equal(parentAdd.name, 'exclamation')
  assert.equal(parentAdd.channel, 'C001')
  assert.ok(
    calls.reacted.filter(r => r.timestamp !== PARENT_TS)
      .every(r => r.name === 'exclamation'),
    'each reply reacts exclamation from its own group'
  )
  assert.ok(
    calls.sequence.indexOf('post:cc') <
      calls.sequence.lastIndexOf('react:exclamation'),
    'The parent reaction follows the cc completion marker'
  )
  assert.equal(
    calls.sequence[calls.sequence.length - 1], 'react:exclamation'
  )
}
console.log('  postNudgeThreads: old alert reacts exclamation on the parent')

// Test: past 6 weeks the reaction is bangbang alone
{
  const { web, calls } = buildMockWeb()
  const oldAlerts = alerts.map(a => ({
    ...a,
    created_at: new Date(Date.now() - 50 * 24 * 60 * 60 * 1000).toISOString()
  }))
  const { message: m, total: t, critical: c } =
    buildRepoMessage({ alerts: oldAlerts })
  await postNudgeThreads({
    web,
    channelId: 'C001',
    messages: [],
    nudges: [{ repo: 'brave/foo', message: m, cc: ccText, total: t, critical: c, alerts: oldAlerts }],
    weekId: '2026-W34'
  })

  assert.equal(calls.reacted.length, alerts.length + 1)
  assert.ok(
    calls.reacted.every(r => r.name === 'bangbang'),
    'parent and replies all react bangbang'
  )
}
console.log('  postNudgeThreads: bangbang past 6 weeks')

// Test: fresh alerts carry no reaction
{
  const { web, calls } = buildMockWeb()
  await run(web, [])
  assert.equal(
    calls.reacted.length, 0,
    'Alerts without an age past 3 weeks must not react'
  )
}
console.log('  postNudgeThreads: no reaction for fresh alerts')

// Test: the refresh path appends alerts added since the thread
// was created, and the appended replies carry their own
// group's reactions (notify mode)
{
  const parent = { ...parentMessage(), reply_count: 1 }
  const { web, calls } = buildMockWeb({
    channelMessages: [parent],
    thread: [parent]
  })
  const oldAlerts = alerts.map(a => ({
    ...a,
    created_at: new Date(Date.now() - 50 * 24 * 60 * 60 * 1000).toISOString()
  }))
  const { message: m, total: t, critical: c } =
    buildRepoMessage({ alerts: oldAlerts })
  await postNudgeThreads({
    web,
    channelId: 'C001',
    messages: [parent],
    nudges: [{ repo: 'brave/foo', message: m, cc: ccText, total: t, critical: c, alerts: oldAlerts }],
    weekId: '2026-W34'
  })

  // The parent keeps its reactions (only posting sets them);
  // each appended reply reacts from its own group.
  assert.equal(
    calls.reacted.filter(r => r.timestamp === PARENT_TS).length, 0,
    'Reactions on the parent are set at posting time only'
  )
  assert.deepEqual(
    calls.reacted.map(r => r.name),
    ['bangbang', 'bangbang', 'bangbang'],
    'each appended reply carries its group age reaction'
  )
  assert.ok(
    calls.reacted.every(r => r.timestamp.startsWith('201.') && r.timestamp !== PARENT_TS),
    'the reactions land on the appended replies'
  )
}
console.log('  postNudgeThreads: refresh appends replies that react')

// Test: a failed reaction write does not block the thread; the
// cc completion marker still landed
{
  const { web, calls } = buildMockWeb({ reactFailFor: ['exclamation'] })
  const oldAlerts = alerts.map(a => ({
    ...a,
    created_at: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()
  }))
  const { message: m, total: t, critical: c } =
    buildRepoMessage({ alerts: oldAlerts })
  await postNudgeThreads({
    web,
    channelId: 'C001',
    messages: [],
    nudges: [{ repo: 'brave/foo', message: m, cc: ccText, total: t, critical: c, alerts: oldAlerts }],
    weekId: '2026-W34'
  })

  assert.equal(calls.reacted.length, 1, 'the reaction was attempted')
  assert.ok(
    calls.posted.some(p => p.metadata?.event_payload?.kind === 'cc'),
    'The cc reply was still posted'
  )
  assert.ok(
    calls.sequence.indexOf('post:cc') >= 0 &&
      calls.sequence.indexOf('react:exclamation') >= 0,
    'Both the cc marker and the reaction attempt happened'
  )
  // The failing reaction belongs to the first alert reply: the
  // reply reactions run before the cc completion marker.
  assert.equal(
    calls.reacted[0].timestamp.startsWith('201.') &&
      calls.reacted[0].timestamp !== PARENT_TS,
    true,
    'the failed reaction was a reply reaction'
  )
}
console.log('  postNudgeThreads: failed reaction does not break the thread')

// Test: a critical alert adds the fire reaction after the cc
{
  const { web, calls } = buildMockWeb()
  const criticalAlerts = alerts.map(a => ({
    ...a,
    severity: 'critical',
    security_advisory: { ...(a.security_advisory || {}), severity: 'critical' }
  }))
  const { message: m, total: t, critical: c } =
    buildRepoMessage({ alerts: criticalAlerts })
  await postNudgeThreads({
    web,
    channelId: 'C001',
    messages: [],
    nudges: [{ repo: 'brave/foo', message: m, cc: ccText, total: t, critical: c, alerts: criticalAlerts }],
    weekId: '2026-W34'
  })

  // The parent reacts fire after the cc marker; each alert
  // reply reacts fire from its own critical group.
  assert.equal(calls.reacted.length, alerts.length + 1)
  const parentFire = calls.reacted.find(r => r.timestamp === PARENT_TS)
  assert.ok(parentFire, 'the parent reacts fire')
  assert.equal(parentFire.name, 'fire')
  assert.ok(
    calls.sequence.indexOf('post:cc') <
      calls.sequence.lastIndexOf('react:fire'),
    'The parent fire reaction follows the cc completion marker'
  )
  assert.deepEqual(
    calls.reacted.filter(r => r.timestamp !== PARENT_TS).map(r => r.name),
    ['fire', 'fire', 'fire'],
    'each reply reacts fire from its own group'
  )
}
console.log('  postNudgeThreads: critical alert reacts fire')

// Test: an old critical alert gets both the tier and fire
{
  const { web, calls } = buildMockWeb()
  const oldCritical = alerts.map(a => ({
    ...a,
    severity: 'critical',
    created_at: new Date(Date.now() - 50 * 24 * 60 * 60 * 1000).toISOString(),
    security_advisory: { ...(a.security_advisory || {}), severity: 'critical' }
  }))
  const { message: m, total: t, critical: c } =
    buildRepoMessage({ alerts: oldCritical })
  await postNudgeThreads({
    web,
    channelId: 'C001',
    messages: [],
    nudges: [{ repo: 'brave/foo', message: m, cc: ccText, total: t, critical: c, alerts: oldCritical }],
    weekId: '2026-W34'
  })

  // Parent plus every reply: all runtime criticals aged 50d.
  assert.deepEqual(
    calls.reacted.map(r => r.name).sort(),
    ['bangbang', 'bangbang', 'bangbang', 'bangbang', 'fire', 'fire', 'fire', 'fire']
  )
  // The posting path only adds; it never removes.
  assert.equal(calls.unreacted.length, 0)
}
console.log('  postNudgeThreads: old critical alert reacts bangbang and fire')
// Test: a KEV set passed to the run drives the boom reaction
{
  const { web, calls } = buildMockWeb()
  const exploited = alerts.map(a => ({
    ...a,
    security_advisory: {
      ...(a.security_advisory || {}),
      cve_id: 'CVE-2026-0001',
      epss: { percentage: 0.1, percentile: 0 }
    }
  }))
  const { message: m, total: t, critical: c } =
    buildRepoMessage({ alerts: exploited })
  await postNudgeThreads({
    web,
    channelId: 'C001',
    messages: [],
    nudges: [{ repo: 'brave/foo', message: m, cc: ccText, total: t, critical: c, alerts: exploited }],
    weekId: '2026-W34',
    kevCves: new Set(['CVE-2026-0001'])
  })

  // Parent plus every reply: one KEV-listed advisory each.
  assert.deepEqual(
    calls.reacted.map(r => r.name).sort(), ['boom', 'boom', 'boom', 'boom']
  )
  assert.ok(
    calls.sequence.indexOf('post:cc') <
      calls.sequence.lastIndexOf('react:boom'),
    'The parent boom reaction follows the cc completion marker'
  )
}
console.log('  postNudgeThreads: KEV set drives the boom reaction')

// Test: each reply's reactions come from its own package
// group, not from the repo's whole alert list
{
  const { web, calls } = buildMockWeb()
  const mixed = [
    { ...alerts[0], created_at: new Date(Date.now() - 50 * 24 * 60 * 60 * 1000).toISOString() },
    { ...alerts[1], severity: 'critical', security_advisory: { ...(alerts[1].security_advisory || {}), severity: 'critical' } },
    alerts[2]
  ]
  const { message: m, total: t, critical: c } =
    buildRepoMessage({ alerts: mixed })
  await postNudgeThreads({
    web,
    channelId: 'C001',
    messages: [],
    nudges: [{ repo: 'brave/foo', message: m, cc: ccText, total: t, critical: c, alerts: mixed }],
    weekId: '2026-W34'
  })

  const replyAdds = calls.reacted.filter(r => r.timestamp !== PARENT_TS)
  // Reply 1 (pkg-1, 50 days): bangbang only — the critical
  // alert lives in another reply. Reply 2 (pkg-2): fire only.
  // Reply 3 (pkg-3): nothing — fresh high-severity runtime.
  assert.deepEqual(
    replyAdds.map(r => `${r.timestamp}:${r.name}`),
    ['201.1:bangbang', '201.2:fire']
  )
  // The parent sees all alerts: bangbang + fire.
  assert.deepEqual(
    calls.reacted.filter(r => r.timestamp === PARENT_TS).map(r => r.name).sort(),
    ['bangbang', 'fire']
  )
}
console.log('  postNudgeThreads: per-reply reactions use the reply group')

// Test: the chunk↔group pairing is structural — one package
// group per chunk, same order, so reply i renders groups[i]
{
  const sample = [alerts[0], { ...alerts[1], severity: 'critical' }, alerts[2]]
  const { message: m } = buildRepoMessage({ alerts: sample })
  assert.equal(
    chunkNudgeMessage(m).length,
    groupAlerts(sample).length,
    'one chunk per package group'
  )
}
console.log('  postNudgeThreads: chunks pair one-to-one with groups')

console.log('\n✅ All postNudgeThreads tests passed!')
