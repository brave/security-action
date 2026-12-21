/**
 * Tests for refreshNudgeThread module
 */
import { strict as assert } from 'assert'
import refreshNudgeThread from './refreshNudgeThread.js'
import { PARENT_EVENT_TYPE } from './nudgeThread.js'
import {
  buildRepoMessage,
  buildParentBlocks
} from './dependabotNudge.js'
import { messageToBlocks } from './sendSlackMessage.js'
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

const parentMsg = {
  ts: '100.0',
  username: 'dependabot',
  // Reactions the posting path set on the parent, as Slack's
  // reactions.get reports them.
  reactions: ['exclamation', 'bangbang', 'fire', 'boom']
    .map(name => ({ name, count: 1 })),
  metadata: {
    event_type: PARENT_EVENT_TYPE,
    event_payload: { org: 'brave', repo: 'brave/foo', weekId: '2026-W34' }
  }
}

// Parent, two detail replies, and the cc reply last: the
// shape threads had before the parent carried the cc inline.
function threadReplies () {
  return [
    parentMsg,
    {
      ts: '101.0',
      metadata: { event_payload: { repo: 'brave/foo', kind: 'alerts' } }
    },
    {
      ts: '102.0',
      metadata: { event_payload: { repo: 'brave/foo', kind: 'alerts' } }
    },
    {
      ts: '103.0',
      text: ccText,
      metadata: { event_payload: { repo: 'brave/foo', kind: 'cc' } }
    }
  ]
}

function buildMockWeb (replies = threadReplies(), { failGet = false } = {}) {
  const calls = { updated: [], deleted: [], posted: [], reacted: [], removed: [] }
  let postSeq = 0
  const web = {
    chat: {
      update: async (p) => { calls.updated.push(p); return { ok: true } },
      delete: async (p) => { calls.deleted.push(p.ts); return { ok: true } },
      postMessage: async (p) => {
        calls.posted.push(p)
        // Each appended reply gets its own ts so per-reply
        // reaction assertions can tell the replies apart.
        return { ok: true, ts: `999.${++postSeq}` }
      }
    },
    reactions: {
      get: async (p) => {
        // A failed read must defer the whole sync, not look
        // like "no reactions".
        if (failGet) return { ok: false, error: 'ratelimited' }
        // reactions.get reads the message at p.timestamp: the
        // fixture messages carry their own reaction lists.
        const msg = replies.find(m => m.ts === p.timestamp)
        const names = msg?.reactions || []
        return { ok: true, message: { reactions: names } }
      },
      add: async (p) => { calls.reacted.push(p); return { ok: true } },
      remove: async (p) => { calls.removed.push(p); return { ok: true } }
    },
    conversations: {
      replies: async () => ({ messages: replies })
    }
  }
  return { web, calls }
}

function parentSummary (update) {
  return JSON.stringify(update.blocks)
}

// ---- refreshNudgeThread ----

console.log('\nTesting refreshNudgeThread...')

// Test: resolved alerts disappear, new ones are appended,
// and the count is corrected
{
  const { web, calls } = buildMockWeb()
  // Two multi-alert replies become one reply per alert, and
  // the cc reply survives: it carries the notification.
  await refreshNudgeThread({
    web,
    channelId: 'C001',
    messages: [parentMsg],
    repoFullName: 'brave/foo',
    alerts: [makeAlert(1), makeAlert(2), makeAlert(3)]
  })

  const parentUpdate = calls.updated.find(u => u.ts === '100.0')
  assert.ok(parentUpdate, 'Should update the thread parent')
  const summary = parentSummary(parentUpdate)
  assert.ok(
    summary.includes('`3` open Dependabot issues'),
    'Should correct the alert count on the parent'
  )
  assert.ok(
    !summary.includes('pkg-'),
    'The parent is a summary only, findings live in the replies'
  )
  assert.ok(
    summary.includes(ccText),
    'Should copy maintainers onto the parent for channel overview'
  )

  const firstUpdate = calls.updated.find(u => u.ts === '101.0')
  assert.ok(firstUpdate, 'Should rewrite the first detail reply')
  const firstBody = JSON.stringify(firstUpdate.blocks)
  assert.ok(firstBody.includes('pkg-1'), 'Should carry the first alert alone')
  assert.ok(!firstBody.includes('pkg-2'), 'Only one alert per reply')
  assert.ok(
    !firstBody.includes('pkg-9'),
    'Should not mention resolved alerts'
  )
  assert.ok(
    calls.updated.some(u => u.ts === '102.0'),
    'Should rewrite the second detail reply too'
  )
  assert.equal(
    calls.posted.filter(p => p.metadata?.event_payload?.kind === 'alerts').length, 1,
    'The third alert needs a new reply'
  )
  assert.deepEqual(
    calls.deleted, [],
    'The cc reply is kept: it is the thread\'s notification'
  )
  assert.ok(
    !calls.posted.some(p => p.metadata?.event_payload?.kind === 'cc'),
    'The cc reply already exists, none is posted'
  )
  assert.ok(
    !calls.updated.some(u => u.ts === '103.0'),
    'Should never rewrite the cc reply (it holds the mentions)'
  )
}
console.log('  refreshNudgeThread: drops resolved alerts and fixes the count')

// Test: critical count is reflected on the parent
{
  const { web, calls } = buildMockWeb()
  await refreshNudgeThread({
    web,
    channelId: 'C001',
    messages: [parentMsg],
    repoFullName: 'brave/foo',
    alerts: [makeAlert(1, 'critical'), makeAlert(2)]
  })
  const parentUpdate = calls.updated.find(u => u.ts === '100.0')
  assert.ok(
    parentSummary(parentUpdate).includes('(*1 critical*)'),
    'Should report the remaining critical count'
  )
}
console.log('  refreshNudgeThread: reports remaining criticals')

// Test: no critical count when none are left
{
  const { web, calls } = buildMockWeb()
  await refreshNudgeThread({
    web,
    channelId: 'C001',
    messages: [parentMsg],
    repoFullName: 'brave/foo',
    alerts: [makeAlert(1)]
  })
  const parentUpdate = calls.updated.find(u => u.ts === '100.0')
  const summary = parentSummary(parentUpdate)
  assert.ok(
    summary.includes('`1` open Dependabot issues'),
    'Should report the remaining alert count'
  )
  assert.ok(
    !summary.includes('critical'),
    'Should omit the critical count when none remain'
  )
}
console.log('  refreshNudgeThread: omits criticals when none are left')

// Test: new alerts are appended rather than hidden
{
  const { web, calls } = buildMockWeb([
    parentMsg,
    {
      ts: '101.0',
      metadata: { event_payload: { repo: 'brave/foo', kind: 'alerts' } }
    },
    {
      ts: '103.0',
      text: ccText,
      metadata: { event_payload: { repo: 'brave/foo', kind: 'cc' } }
    }
  ])
  const alerts = [...Array(25)].map((_, i) => makeAlert(i + 1))
  await refreshNudgeThread({
    web,
    channelId: 'C001',
    messages: [parentMsg],
    repoFullName: 'brave/foo',
    alerts
  })
  assert.ok(
    calls.posted.length > 0,
    'Should append replies when there are more chunks than replies'
  )
  assert.equal(
    calls.posted[0].thread_ts, '100.0',
    'Appended replies must stay in the thread'
  )
  assert.equal(
    calls.posted[0].metadata.event_payload.kind, 'alerts',
    'Appended replies must be tagged as findings, not a parent'
  )
  assert.ok(
    !calls.deleted.includes('103.0'),
    'The cc reply survives the refresh'
  )
}
console.log('  refreshNudgeThread: appends when alerts grew')

// Test: no thread for the repo is a no-op
{
  const { web, calls } = buildMockWeb()
  const { touched, ok } = await refreshNudgeThread({
    web,
    channelId: 'C001',
    messages: [],
    repoFullName: 'brave/foo',
    alerts: [makeAlert(1)]
  })
  assert.equal(touched, 0, 'Should do nothing without a thread')
  assert.equal(ok, true, 'A no-op is not a failure')
  assert.equal(calls.updated.length, 0)
  assert.equal(calls.deleted.length, 0)
}
console.log('  refreshNudgeThread: no-op without a thread')

// Test: debug mode reports without touching Slack
{
  const { web, calls } = buildMockWeb()
  await refreshNudgeThread({
    web,
    channelId: 'C001',
    messages: [parentMsg],
    repoFullName: 'brave/foo',
    alerts: [makeAlert(1)],
    debug: true
  })
  assert.equal(calls.updated.length, 0, 'Debug should not update')
  assert.equal(calls.deleted.length, 0, 'Debug should not delete')
}
console.log('  refreshNudgeThread: debug mode is read-only')

// Test: an already-accurate thread (inline-cc parent, one
// reply per alert, cc reply present) is left untouched, so
// routine runs don't rewrite every message
{
  const alerts = [makeAlert(1)]
  const { message, total, critical } = buildRepoMessage({ alerts })
  const chunks = chunkNudgeMessage(message)

  const accurateParent = {
    ...parentMsg,
    blocks: await buildParentBlocks({
      repo: 'brave/foo', total, critical, cc: ccText
    })
  }

  const { web, calls } = buildMockWeb([
    accurateParent,
    {
      ts: '101.0',
      blocks: await messageToBlocks(chunks[0]),
      metadata: { event_payload: { repo: 'brave/foo', kind: 'alerts' } }
    },
    {
      ts: '103.0',
      text: ccText,
      metadata: { event_payload: { repo: 'brave/foo', kind: 'cc' } }
    }
  ])

  const touched = (await refreshNudgeThread({
    web,
    channelId: 'C001',
    messages: [accurateParent],
    repoFullName: 'brave/foo',
    alerts
  })).touched

  assert.equal(touched, 0, 'An up-to-date thread is untouched')
  assert.equal(calls.updated.length, 0, 'Should issue no updates')
  assert.equal(calls.deleted.length, 0, 'Should issue no deletes')
  assert.equal(calls.posted.length, 0, 'Should issue no posts')
}
console.log('  refreshNudgeThread: skips an up-to-date thread')

// Test: a missing cc reply (earlier partial failure) is
// completed by the refresh, and the parent keeps its
// mentions until the reply lands.
{
  const parent = {
    ...parentMsg,
    blocks: await buildParentBlocks({
      repo: 'brave/foo', total: 2, critical: 0, cc: ccText
    })
  }
  const { web, calls } = buildMockWeb([
    parent,
    {
      ts: '101.0',
      metadata: { event_payload: { repo: 'brave/foo', kind: 'alerts' } }
    }
  ])
  await refreshNudgeThread({
    web,
    channelId: 'C001',
    messages: [parent],
    repoFullName: 'brave/foo',
    alerts: [makeAlert(1)]
  })
  const parentUpdate = calls.updated.find(u => u.ts === parent.ts)
  assert.ok(
    parentSummary(parentUpdate).includes(ccText),
    'Should preserve parent mentions when the cc reply is missing'
  )
  const ccPost = calls.posted.find(
    p => p.metadata?.event_payload?.kind === 'cc'
  )
  assert.ok(ccPost, 'Should complete the thread with the missing cc reply')
  assert.equal(ccPost.thread_ts, parent.ts, 'The cc lands in the thread')
  assert.equal(ccPost.text, ccText, 'The cc is sent as raw text')
}
console.log('  refreshNudgeThread: completes a missing cc reply')

// Test: threads written before the inline-cc format carry the
// mentions in a standalone section block; refresh must still
// extract, preserve, and complete them with a cc reply.
{
  const legacyParent = {
    ...parentMsg,
    blocks: [
      { type: 'section', text: { type: 'mrkdwn', text: '[brave/foo](https://github.com/brave/foo) has `2` open Dependabot issues' } },
      { type: 'section', text: { type: 'mrkdwn', text: ccText } }
    ]
  }
  const { web, calls } = buildMockWeb([
    legacyParent,
    {
      ts: '101.0',
      metadata: { event_payload: { repo: 'brave/foo', kind: 'alerts' } }
    }
  ])
  await refreshNudgeThread({
    web,
    channelId: 'C001',
    messages: [legacyParent],
    repoFullName: 'brave/foo',
    alerts: [makeAlert(1)]
  })
  const parentUpdate = calls.updated.find(u => u.ts === legacyParent.ts)
  assert.ok(
    parentSummary(parentUpdate).includes(ccText),
    'Should preserve legacy-format parent mentions'
  )
  assert.ok(
    calls.posted.some(p => p.metadata?.event_payload?.kind === 'cc'),
    'Should complete a legacy thread missing its cc reply'
  )
}
console.log('  refreshNudgeThread: preserves legacy parent cc')

// Test: when the parent update fails, the cc reply
// must survive: it is the only place the mentions notify
// from until the parent write succeeds.
{
  const { web, calls } = buildMockWeb()
  web.chat.update = async (p) => {
    if (p.ts === '100.0') throw new Error('rate_limited')
    calls.updated.push(p)
    return { ok: true }
  }
  await refreshNudgeThread({
    web,
    channelId: 'C001',
    messages: [parentMsg],
    repoFullName: 'brave/foo',
    alerts: [makeAlert(1)]
  })
  assert.ok(
    !calls.deleted.includes('103.0'),
    'The cc reply must stay while the parent update fails'
  )
  assert.ok(
    !calls.posted.some(p => p.metadata?.event_payload?.kind === 'cc'),
    'The cc reply exists already, none is posted'
  )
}
console.log('  refreshNudgeThread: keeps the cc reply when the parent write fails')

// Test: a missing cc reply is still delivered when the
// parent update fails: the reply carries the mentions and
// the notification on its own.
{
  const parent = {
    ...parentMsg,
    blocks: await buildParentBlocks({
      repo: 'brave/foo', total: 1, critical: 0, cc: ccText
    })
  }
  const { web, calls } = buildMockWeb([
    parent,
    {
      ts: '101.0',
      metadata: { event_payload: { repo: 'brave/foo', kind: 'alerts' } }
    }
  ])
  web.chat.update = async (p) => {
    if (p.ts === '100.0') throw new Error('rate_limited')
    calls.updated.push(p)
    return { ok: true }
  }
  await refreshNudgeThread({
    web,
    channelId: 'C001',
    messages: [parent],
    repoFullName: 'brave/foo',
    alerts: [makeAlert(1)]
  })
  const ccPost = calls.posted.find(
    p => p.metadata?.event_payload?.kind === 'cc'
  )
  assert.ok(
    ccPost,
    'The missing cc reply is posted even when the parent write fails'
  )
  assert.equal(ccPost.text, ccText, 'The cc is sent as raw text')
}
console.log('  refreshNudgeThread: completes a missing cc despite a failed parent write')

// Test: zero remaining alerts deletes the thread, replies
// first so Slack does not leave placeholders
{
  const { web, calls } = buildMockWeb()
  const { touched, ok } = await refreshNudgeThread({
    web,
    channelId: 'C001',
    messages: [parentMsg],
    repoFullName: 'brave/foo',
    alerts: []
  })
  assert.ok(touched >= 4, 'Should delete parent, findings, and cc')
  assert.equal(ok, true, 'A fully deleted thread is a success')
  assert.deepEqual(
    calls.deleted,
    ['101.0', '102.0', '103.0', '100.0'],
    'Should delete replies first, parent last'
  )
  assert.equal(calls.updated.length, 0, 'Should not rewrite a doomed thread')
}
console.log('  refreshNudgeThread: deletes the thread when no alerts remain')

// Test: human replies in the thread are not rewritten or
// deleted just because they sit next to findings
{
  const { web, calls } = buildMockWeb([
    parentMsg,
    {
      ts: '101.0',
      metadata: { event_payload: { repo: 'brave/foo', kind: 'alerts' } }
    },
    {
      ts: '150.0',
      text: 'looking at this',
      user: 'UHUMAN'
    },
    {
      ts: '103.0',
      text: ccText,
      metadata: { event_payload: { repo: 'brave/foo', kind: 'cc' } }
    }
  ])
  await refreshNudgeThread({
    web,
    channelId: 'C001',
    messages: [parentMsg],
    repoFullName: 'brave/foo',
    alerts: [makeAlert(1)]
  })
  assert.ok(
    !calls.deleted.includes('150.0'),
    'Should not delete a human reply'
  )
  assert.ok(
    !calls.updated.some(u => u.ts === '150.0'),
    'Should not rewrite a human reply'
  )
}
console.log('  refreshNudgeThread: leaves human replies alone')

// Test: zero remaining alerts with a human reply keeps the
// parent (and the discussion) instead of orphaning it
{
  const { web, calls } = buildMockWeb([
    parentMsg,
    {
      ts: '101.0',
      metadata: { event_payload: { repo: 'brave/foo', kind: 'alerts' } }
    },
    {
      ts: '150.0',
      text: 'looking at this',
      user: 'UHUMAN'
    },
    {
      ts: '103.0',
      text: ccText,
      metadata: { event_payload: { repo: 'brave/foo', kind: 'cc' } }
    }
  ])
  const { touched, ok } = await refreshNudgeThread({
    web,
    channelId: 'C001',
    messages: [parentMsg],
    repoFullName: 'brave/foo',
    alerts: []
  })
  assert.ok(touched >= 3, 'Should clear bot findings and update the parent')
  assert.equal(ok, true, 'Clearing findings is a success when writes pass')
  assert.deepEqual(
    calls.deleted.sort(),
    ['101.0', '103.0'],
    'Should delete bot replies only'
  )
  assert.ok(
    !calls.deleted.includes('150.0'),
    'Should not attempt to delete a human reply'
  )
  assert.ok(
    !calls.deleted.includes('100.0'),
    'Should preserve the parent while discussion remains'
  )
  const parentUpdate = calls.updated.find(u => u.ts === '100.0')
  assert.ok(parentUpdate, 'Should mark the parent as resolved')
  assert.ok(
    parentSummary(parentUpdate).includes('`0` open Dependabot issues'),
    'Should correct the parent count to zero'
  )
}
console.log('  refreshNudgeThread: preserves parent when a human replied')

// Test: a failed reply deletion aborts the thread teardown,
// so the reply is not orphaned behind a deleted parent
{
  const deleted = []
  const web = {
    chat: {
      delete: async ({ ts }) => {
        if (ts === '102.0') throw new Error('rate_limited')
        deleted.push(ts)
        return { ok: true }
      },
      update: async () => ({ ok: true })
    },
    conversations: {
      replies: async () => ({ messages: threadReplies() })
    }
  }
  const { touched, ok } = await refreshNudgeThread({
    web,
    channelId: 'C001',
    messages: [parentMsg],
    repoFullName: 'brave/foo',
    alerts: []
  })
  assert.equal(ok, false, 'Failed reply delete must be reported')
  assert.deepEqual(
    deleted, ['101.0'],
    'Should stop deleting at the failure'
  )
  assert.ok(
    !deleted.includes('100.0'),
    'Parent must stay so the thread can be retried'
  )
  assert.equal(touched, 1)
}
console.log('  refreshNudgeThread: aborts teardown when a reply delete fails')

// Test: a failed write is reported so the caller does not
// mark the thread complete on top of stale content
{
  const { web, calls } = buildMockWeb()
  web.chat.update = async (p) => {
    if (p.ts === '101.0') throw new Error('rate_limited')
    calls.updated.push(p)
    return { ok: true }
  }
  const { ok } = await refreshNudgeThread({
    web,
    channelId: 'C001',
    messages: [parentMsg],
    repoFullName: 'brave/foo',
    alerts: [makeAlert(1)]
  })
  assert.equal(ok, false, 'Failed detail update must be reported')
}
console.log('  refreshNudgeThread: reports failed writes')

// Test: a reply from another integration is preserved like
// a human reply when the thread is torn down
{
  const parent = { ...parentMsg, bot_id: 'BNUDGE' }
  const replies = [
    parent,
    {
      ts: '101.0',
      bot_id: 'BNUDGE',
      metadata: { event_payload: { repo: 'brave/foo', kind: 'alerts' } }
    },
    {
      ts: '150.0',
      bot_id: 'BOTHER',
      subtype: 'bot_message',
      text: 'zapier did this'
    },
    {
      ts: '103.0',
      bot_id: 'BNUDGE',
      text: ccText,
      metadata: { event_payload: { repo: 'brave/foo', kind: 'cc' } }
    }
  ]
  const { web, calls } = buildMockWeb(replies)
  const { ok } = await refreshNudgeThread({
    web,
    channelId: 'C001',
    messages: [parent],
    repoFullName: 'brave/foo',
    alerts: []
  })
  assert.deepEqual(
    calls.deleted.sort(), ['101.0', '103.0'],
    'Should delete only this bot\'s replies'
  )
  assert.ok(
    !calls.deleted.includes('150.0'),
    'Should not attempt to delete another integration\'s reply'
  )
  assert.ok(
    !calls.deleted.includes('100.0'),
    'Should preserve the parent while another app replied'
  )
  assert.equal(ok, true)
}
console.log('  refreshNudgeThread: preserves parents with other-bot replies')

// Test: without a parent bot_id, only tagged nudge replies
// are safe to manage; another app's untagged reply must stay.
{
  const replies = [
    parentMsg,
    {
      ts: '101.0',
      metadata: { event_payload: { repo: 'brave/foo', kind: 'alerts' } }
    },
    {
      ts: '150.0',
      bot_id: 'BOTHER',
      subtype: 'bot_message',
      text: 'zapier did this'
    }
  ]
  const { web, calls } = buildMockWeb(replies)
  await refreshNudgeThread({
    web,
    channelId: 'C001',
    messages: [parentMsg],
    repoFullName: 'brave/foo',
    alerts: []
  })
  assert.deepEqual(
    calls.deleted, ['101.0'],
    'Should delete only the tagged nudge reply'
  )
  assert.ok(
    !calls.deleted.includes('150.0'),
    'Should preserve an untagged reply from another integration'
  )
  assert.ok(
    !calls.deleted.includes(parentMsg.ts),
    'Should preserve the parent while another app replied'
  )
}
console.log('  refreshNudgeThread: preserves other bots without parent bot_id')

// ---- silent reconcile reaction clearing ----

console.log('\nTesting silent reaction clearing...')

const CLEAR_NOW = new Date('2026-12-15T12:00:00.000Z')
const CLEAR_DAY_MS = 24 * 60 * 60 * 1000
const agedAlert = (days, severity = 'high') => ({
  severity,
  created_at: new Date(CLEAR_NOW.getTime() - days * CLEAR_DAY_MS).toISOString(),
  dependency: { package: { name: `pkg-${days}-${severity}` } },
  security_advisory: { severity }
})

// Test: silent mode clears stale reactions, keeps qualifying ones
{
  const { web, calls } = buildMockWeb()
  await refreshNudgeThread({
    web,
    channelId: 'C001',
    messages: [parentMsg],
    repoFullName: 'brave/foo',
    // Oldest alert 50d -> bangbang still qualifies; critical
    // still present -> fire qualifies. Exclamation stays until
    // the weekly post upgrades the tier (downgrade-only clears).
    alerts: [agedAlert(50, 'critical')],
    silent: true,
    now: CLEAR_NOW
  })

  assert.deepEqual(
    calls.removed.map(r => r.name), ['boom'],
    'only reactions the remaining alerts no longer justify go; ' +
    'exclamation stays until the weekly post upgrades the tier'
  )
  assert.ok(calls.removed.every(r => r.timestamp === '100.0'),
    'the removal targets the parent ts')
  assert.equal(calls.reacted.length, 0,
    'silent mode never adds reactions')
}
console.log('  refreshNudgeThread: silent clears stale, keeps qualifying')

// Test: silent mode clears everything when alerts all went young
{
  const { web, calls } = buildMockWeb()
  await refreshNudgeThread({
    web,
    channelId: 'C001',
    messages: [parentMsg],
    repoFullName: 'brave/foo',
    alerts: [agedAlert(5)],
    silent: true,
    now: CLEAR_NOW
  })

  assert.deepEqual(
    calls.removed.map(r => r.name),
    ['exclamation', 'bangbang', 'fire', 'boom']
  )
}
console.log('  refreshNudgeThread: silent clears all tiers when alerts age out')

// Test: notify mode never touches reactions
{
  const { web, calls } = buildMockWeb()
  await refreshNudgeThread({
    web,
    channelId: 'C001',
    messages: [parentMsg],
    repoFullName: 'brave/foo',
    alerts: [agedAlert(5)],
    now: CLEAR_NOW
  })

  assert.equal(calls.removed.length, 0,
    'reactions are set at posting time only')
  assert.equal(calls.reacted.length, 0)
}
console.log('  refreshNudgeThread: notify mode never touches reactions')

// Test: silent mode clears a stale boom, keeps a qualifying one
{
  const kev = new Set(['CVE-2026-0001'])
  const kevAlert = {
    severity: 'high',
    created_at: new Date(CLEAR_NOW.getTime() - 5 * CLEAR_DAY_MS).toISOString(),
    dependency: { package: { name: 'pkg-kev' } },
    security_advisory: { severity: 'high', cve_id: 'CVE-2026-0001' }
  }

  // Alert fixed -> boom (and everything else) goes stale.
  {
    const { web, calls } = buildMockWeb()
    await refreshNudgeThread({
      web,
      channelId: 'C001',
      messages: [parentMsg],
      repoFullName: 'brave/foo',
      alerts: [agedAlert(5)],
      silent: true,
      now: CLEAR_NOW,
      kevCves: kev
    })
    assert.ok(calls.removed.some(r => r.name === 'boom'),
      'a boom with no exploited alert left must be cleared')
  }

  // Alert still KEV-listed -> boom survives, only age tiers go.
  {
    const { web, calls } = buildMockWeb()
    await refreshNudgeThread({
      web,
      channelId: 'C001',
      messages: [parentMsg],
      repoFullName: 'brave/foo',
      alerts: [kevAlert],
      silent: true,
      now: CLEAR_NOW,
      kevCves: kev
    })
    assert.deepEqual(calls.removed.map(r => r.name),
      ['exclamation', 'bangbang', 'fire'],
      'a still-exploited alert keeps its boom')
  }
}
console.log('  refreshNudgeThread: silent boom follows the KEV set')

// Test: EPSS alone keeps boom alive in silent mode
{
  const { web, calls } = buildMockWeb()
  await refreshNudgeThread({
    web,
    channelId: 'C001',
    messages: [parentMsg],
    repoFullName: 'brave/foo',
    alerts: [{
      ...agedAlert(5),
      security_advisory: { severity: 'high', epss: { percentage: 0.7, percentile: 0.9 } }
    }],
    silent: true,
    now: CLEAR_NOW,
    kevCves: new Set()
  })
  assert.ok(!calls.removed.some(r => r.name === 'boom'),
    'a high-EPSS alert keeps its boom without any KEV set')
}
console.log('  refreshNudgeThread: silent boom follows EPSS')

// Test: an unknown KEV state is not an empty catalog — without
// a fetched catalog the boom stays until the next daily run.
{
  const outageAlert = {
    severity: 'high',
    created_at: new Date(CLEAR_NOW.getTime() - 5 * CLEAR_DAY_MS).toISOString(),
    dependency: { package: { name: 'pkg-outage' } },
    security_advisory: { severity: 'high', cve_id: 'CVE-2026-0002' }
  }
  const { web, calls } = buildMockWeb()
  await refreshNudgeThread({
    web,
    channelId: 'C001',
    messages: [parentMsg],
    repoFullName: 'brave/foo',
    alerts: [outageAlert],
    silent: true,
    now: CLEAR_NOW
    // No kevCves: fetchKevCves returned null (feed outage).
  })
  assert.ok(!calls.removed.some(r => r.name === 'boom'),
    'an unknown KEV catalog must not clear boom')
}
console.log('  refreshNudgeThread: unknown KEV catalog keeps boom')

// ---- per-reply reaction sync ----

console.log('\nTesting per-reply reaction sync...')

const devAgedAlert = (days, severity = 'critical') => ({
  severity,
  created_at: new Date(CLEAR_NOW.getTime() - days * CLEAR_DAY_MS).toISOString(),
  dependency: { package: { name: `pkg-dev-${days}` }, scope: 'development' },
  security_advisory: { severity }
})

// Replies carrying their own reaction lists, mirroring what the
// posting path set on them.
const repliesWithReactions = names => {
  const replies = threadReplies()
  replies[1].reactions = names.map(name => ({ name, count: 1 }))
  replies[2].reactions = names.map(name => ({ name, count: 1 }))
  return replies
}

// Test: silent mode clears a reply reaction its alerts no
// longer justify (dev-only alerts earn nothing)
{
  const { web, calls } = buildMockWeb(repliesWithReactions(['fire']))
  await refreshNudgeThread({
    web,
    channelId: 'C001',
    messages: [parentMsg],
    repoFullName: 'brave/foo',
    alerts: [devAgedAlert(50), devAgedAlert(5)],
    silent: true,
    now: CLEAR_NOW,
    kevCves: new Set()
  })
  const replyRemovals = calls.removed.filter(r => r.timestamp === '101.0')
  assert.deepEqual(replyRemovals.map(r => r.name), ['fire'],
    'a dev-only group must not keep fire on its reply')
  assert.equal(calls.reacted.length, 0,
    'silent mode never adds reactions')
}
console.log('  refreshNudgeThread: silent clears dev-earned reply reactions')

// Test: silent mode keeps a reply reaction its runtime alerts
// still justify
{
  const { web, calls } = buildMockWeb(repliesWithReactions(['fire']))
  await refreshNudgeThread({
    web,
    channelId: 'C001',
    messages: [parentMsg],
    repoFullName: 'brave/foo',
    alerts: [agedAlert(50, 'critical'), devAgedAlert(5)],
    silent: true,
    now: CLEAR_NOW,
    kevCves: new Set()
  })
  assert.ok(!calls.removed.some(r => r.timestamp === '101.0' && r.name === 'fire'),
    'the runtime critical reply keeps its fire')
}
console.log('  refreshNudgeThread: justified reply reactions survive')

// Test: notify mode adds the missing reactions to a rewritten
// reply
{
  const { web, calls } = buildMockWeb()
  await refreshNudgeThread({
    web,
    channelId: 'C001',
    messages: [parentMsg],
    repoFullName: 'brave/foo',
    alerts: [agedAlert(50, 'critical')],
    now: CLEAR_NOW,
    kevCves: new Set()
  })
  const replyAdds = calls.reacted.filter(r => r.timestamp === '101.0')
  assert.deepEqual(replyAdds.map(r => r.name).sort(), ['bangbang', 'fire'],
    'the rewritten reply earns its own reactions in notify mode')
}
console.log('  refreshNudgeThread: notify sync adds reply reactions')

// Test: appended replies carry their group's reactions
{
  const { web, calls } = buildMockWeb([parentMsg])
  await refreshNudgeThread({
    web,
    channelId: 'C001',
    messages: [parentMsg],
    repoFullName: 'brave/foo',
    alerts: [agedAlert(50, 'critical'), agedAlert(5, 'high')],
    now: CLEAR_NOW,
    kevCves: new Set()
  })
  const appended = calls.reacted.filter(r => r.timestamp.startsWith('999.'))
  assert.deepEqual(appended.map(r => `${r.timestamp}:${r.name}`),
    ['999.1:bangbang', '999.1:fire'],
    'the appended reply reacts from its own group; the fresh high alert earns nothing')
}
console.log('  refreshNudgeThread: appended replies react')

// Test: notify mode upgrades a reply's age tier — the lower
// tier goes when the group now earns a higher one, so the
// reply ends on exactly the expected tier
{
  const { web, calls } = buildMockWeb(repliesWithReactions(['exclamation']))
  await refreshNudgeThread({
    web,
    channelId: 'C001',
    messages: [parentMsg],
    repoFullName: 'brave/foo',
    alerts: [agedAlert(50, 'critical')],
    now: CLEAR_NOW,
    kevCves: new Set()
  })
  assert.ok(calls.removed.some(r => r.timestamp === '101.0' && r.name === 'exclamation'),
    'notify mode removes the superseded lower tier')
  const adds = calls.reacted.filter(r => r.timestamp === '101.0')
    .map(r => r.name)
  assert.deepEqual(adds.sort(), ['bangbang', 'fire'],
    'notify mode adds the tier the group now earns')
}

// Test: a reply that already carries everything expected is
// left untouched — no redundant add, no removal
{
  const { web, calls } = buildMockWeb(repliesWithReactions(['bangbang', 'fire']))
  await refreshNudgeThread({
    web,
    channelId: 'C001',
    messages: [parentMsg],
    repoFullName: 'brave/foo',
    alerts: [agedAlert(50, 'critical')],
    now: CLEAR_NOW,
    kevCves: new Set()
  })
  assert.equal(calls.reacted.filter(r => r.timestamp === '101.0').length, 0,
    'no redundant adds on an already-correct reply')
  assert.equal(calls.removed.filter(r => r.timestamp === '101.0').length, 0,
    'nothing to remove on an already-correct reply')
}

// Test: silent mode keeps a reply's lower age tier (the
// downgrade-only rule — the weekly post re-sets the tier)
{
  const { web, calls } = buildMockWeb(repliesWithReactions(['exclamation']))
  await refreshNudgeThread({
    web,
    channelId: 'C001',
    messages: [parentMsg],
    repoFullName: 'brave/foo',
    alerts: [agedAlert(50, 'critical')],
    silent: true,
    now: CLEAR_NOW,
    kevCves: new Set()
  })
  assert.ok(!calls.removed.some(r => r.timestamp === '101.0'),
    'silent mode keeps the lower tier until the weekly upgrade')
  assert.equal(calls.reacted.length, 0,
    'silent mode never adds the higher tier')
}

// Test: a failed reactions.get defers the whole sync — no
// removals and no adds
{
  const { web, calls } = buildMockWeb(repliesWithReactions(['fire']), { failGet: true })
  await refreshNudgeThread({
    web,
    channelId: 'C001',
    messages: [parentMsg],
    repoFullName: 'brave/foo',
    alerts: [devAgedAlert(50)],
    silent: true,
    now: CLEAR_NOW,
    kevCves: new Set()
  })
  assert.equal(calls.removed.length, 0,
    'a failed read removes nothing')
  assert.equal(calls.reacted.length, 0,
    'a failed read adds nothing')
}
console.log('  refreshNudgeThread: reply sync writes are minimal and deferred')

console.log('\n✅ All refreshNudgeThread tests passed!')
