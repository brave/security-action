import { Given, When, Then } from '@cucumber/cucumber'
import assert from 'assert'
import reconcileNudgeMessages from '../../src/reconcileNudgeMessages.js'
import refreshNudgeThread from '../../src/refreshNudgeThread.js'
import { buildRepoMessage, buildParentBlocks } from '../../src/dependabotNudge.js'
import { PARENT_EVENT_TYPE, ALERTS_EVENT_TYPE, CC_EVENT_TYPE } from '../../src/nudgeThread.js'
import { messageToBlocks } from '../../src/sendSlackMessage.js'
import { chunkNudgeMessage } from '../../src/slackUtils.js'
import { replyTsFor, withCappedTimers } from '../support/world.js'

const REPO = 'brave/app'

const makeAlert = (world, n, overrides = {}) =>
  world.makeDependabotAlert(n, { repo: REPO, ...overrides })

function nextTs (ts) {
  return (parseFloat(ts) + 0.000001).toFixed(6)
}

// The ts of the thread reply that renders `pkg`: the fixture
// map first (reconcile threads), else the recorded postMessage
// (appended replies in the notify path).
const replyTs = (world, pkg) =>
  world.threadReplyTsByPkg?.[pkg] || replyTsFor(world, pkg)

// Build a realistic nudge thread: parent + one reply per chunk
// (+ the cc completion reply), rendered through the same
// builders the posting path uses.
async function buildThreadFixture (world, { threadAlerts, chunks, withCc, weekId = '2026-W36' }) {
  let built
  if (chunks) {
    const total = chunks.length
    built = { chunks, total, critical: 0 }
  } else {
    const { message, total, critical } = buildRepoMessage({ alerts: threadAlerts })
    built = { chunks: chunkNudgeMessage(message), total, critical }
  }
  const { chunks: rendered, total, critical } = built
  const parentTs = '1700000000.000001'

  const parent = {
    ts: parentTs,
    bot_id: 'BNUDGE',
    text: 'dependabot alert',
    // The nudge edits the cc into the parent before posting the
    // cc reply, so even an incomplete thread carries it inline.
    blocks: await buildParentBlocks({
      repo: REPO, total, critical, cc: withCc ? '' : 'cc <@U123>'
    }),
    metadata: {
      event_type: PARENT_EVENT_TYPE,
      event_payload: { org: 'brave', repo: REPO, weekId }
    }
  }

  // One reply per chunk = one package group: record which ts
  // renders which package so reply-reaction assertions can find
  // them. The first backticked token of a chunk is its package.
  const pkgs = threadAlerts
    ? threadAlerts.map(a => a.dependency.package.name)
    : rendered.map(chunk => chunk.match(/`([^`]+)`/)?.[1])
  const replyReactionNames = world.replyReactionNames || []
  const replyReactionsByPkg = world.replyReactionsByPkg || {}

  const replies = [parent]
  let ts = parentTs
  const replyTsByPkg = {}
  for (let i = 0; i < rendered.length; i++) {
    ts = nextTs(ts)
    replyTsByPkg[pkgs[i]] = ts
    replies.push({
      ts,
      bot_id: 'BNUDGE',
      text: 'dependabot alert',
      blocks: await messageToBlocks(rendered[i]),
      metadata: {
        event_type: ALERTS_EVENT_TYPE,
        event_payload: { repo: REPO, kind: 'alerts' }
      }
    })
  }
  if (withCc) {
    ts = nextTs(ts)
    replies.push({
      ts,
      bot_id: 'BNUDGE',
      text: 'cc <@U123>',
      metadata: {
        event_type: CC_EVENT_TYPE,
        event_payload: { repo: REPO, kind: 'cc' }
      }
    })
  }

  world.threadParentTs = parentTs
  world.threadHistory = [parent]
  world.threadReplyTsByPkg = replyTsByPkg
  // A posted parent carries the reactions the posting path
  // would have set; reconcile clearing removes only what is
  // actually there (reactions.get prefilter). Alert replies
  // carry the reactions the seeding step asks for.
  const reactionsByTs = { [parentTs]: world.threadReactions || [] }
  for (const [pkgOfReply, replyTsValue] of Object.entries(replyTsByPkg)) {
    reactionsByTs[replyTsValue] =
      replyReactionsByPkg[pkgOfReply] || replyReactionNames
  }
  world.slackWeb = world.makeMockSlackWeb({
    messages: [parent],
    repliesByTs: { [parentTs]: replies },
    reactionsByTs,
    // The ts an appended reply (notify-mode refresh) gets.
    postMessageTs: ['1700000000.000099']
  })
}

Given('the reconcile runs on {iso-date}', function (date) {
  this.reconcileNow = date
})

const givenOpenAlerts = function (repo, count) {
  assert.equal(repo, REPO)
  this.reconcileRepo = repo
  this.reconcileAlerts = Array.from({ length: count }, (_, i) => makeAlert(this, i + 1))
}

Given('the repo {string} has {int} open alerts', givenOpenAlerts)

Given('the repo {string} has {int} open alert', givenOpenAlerts)

Given('the repo {string} has a critical alert open for {int} days', function (repo, days) {
  assert.equal(repo, REPO)
  // One shared clock with the reconcile run: the alert's age
  // measures exactly `days` regardless of step timing.
  this.reconcileNow = this.reconcileNow || new Date()
  const createdAt = new Date(
    new Date(this.reconcileNow).getTime() - days * 24 * 60 * 60 * 1000
  ).toISOString()
  this.reconcileRepo = repo
  this.reconcileAlerts = [makeAlert(this, 1, { severity: 'critical', createdAt })]
})

// Append one development-scope alert to the reconcile alert list,
// mirroring the dev-dependency Givens of the nudge steps: the next
// alert number and the append semantics are shared, only the alert
// options differ.
const addDevAlert = (world, opts = {}) => {
  const n = (world.reconcileAlerts?.length || 0) + 1
  world.reconcileAlerts = [
    ...(world.reconcileAlerts || []),
    makeAlert(world, n, { ...opts, scope: 'development' })
  ]
}

Given('the repo {string} has a dev-dependency alert with severity {string}', function (repo, severity) {
  assert.equal(repo, REPO)
  this.reconcileRepo = repo
  addDevAlert(this, { severity })
})

Given('the repo {string} has a dev-dependency alert with EPSS {float}', function (repo, epss) {
  assert.equal(repo, REPO)
  this.reconcileRepo = repo
  addDevAlert(this, { severity: 'critical', epss })
})

Given('the repo {string} has a dev-dependency alert open for {int} days', function (repo, days) {
  assert.equal(repo, REPO)
  // One shared clock with the reconcile run, matching the
  // runtime 'critical alert open for N days' step above.
  this.reconcileNow = this.reconcileNow || new Date()
  const createdAt = new Date(
    new Date(this.reconcileNow).getTime() - days * 24 * 60 * 60 * 1000
  ).toISOString()
  this.reconcileRepo = repo
  addDevAlert(this, { createdAt })
})

Then('the {string} reaction is cleared from the parent', function (name) {
  const removes = this.slackWeb.__recorder.find('reactions.remove')
    .filter(call => call.params.name === name)
  assert.equal(removes.length, 1,
    `expected exactly one ${name} reactions.remove, got ${removes.length}`)
  const call = removes[0].params
  assert.equal(call.channel, 'C001', 'the removal targets the channel')
  assert.equal(call.timestamp, this.threadParentTs,
    'the removal targets the parent post timestamp')
})

Then('the {string} reaction is not removed from the parent', function (name) {
  const removes = this.slackWeb.__recorder.find('reactions.remove')
    .filter(call => call.params.name === name)
  assert.equal(removes.length, 0,
    `expected no ${name} reactions.remove, got ${removes.length}`)
})

Given('each alert reply carries the {string} reaction', function (name) {
  // Consumed by the thread fixture Givens: every alert reply is
  // seeded with this reaction before the reconcile runs.
  this.replyReactionNames = [name]
})

Given('the reply for {string} carries the {string} reaction', function (pkg, name) {
  // Consumed by the thread fixture Givens: only this package's
  // reply is seeded with the reaction.
  this.replyReactionsByPkg = this.replyReactionsByPkg || {}
  this.replyReactionsByPkg[pkg] = [name]
})

Given('the repo {string} has an additional critical alert open for {int} days', function (repo, days) {
  assert.equal(repo, REPO)
  this.reconcileNow = this.reconcileNow || new Date()
  const createdAt = new Date(
    new Date(this.reconcileNow).getTime() - days * 24 * 60 * 60 * 1000
  ).toISOString()
  const n = (this.reconcileAlerts?.length || 0) + 1
  this.reconcileAlerts = [
    ...(this.reconcileAlerts || []),
    makeAlert(this, n, { severity: 'critical', createdAt })
  ]
})

Then('the {string} reaction is cleared from the reply for {string}', function (name, pkg) {
  const ts = replyTs(this, pkg)
  assert.ok(ts, `expected a thread reply for \`${pkg}\``)
  const removes = this.slackWeb.__recorder.find('reactions.remove')
    .filter(call => call.params.name === name)
    .filter(call => call.params.timestamp === ts)
  assert.equal(removes.length, 1,
    `expected exactly one ${name} reactions.remove on the ${pkg} reply, got ${removes.length}`)
})

Then('the {string} reaction is not removed from the reply for {string}', function (name, pkg) {
  const ts = replyTs(this, pkg)
  assert.ok(ts, `expected a thread reply for \`${pkg}\``)
  const removes = this.slackWeb.__recorder.find('reactions.remove')
    .filter(call => call.params.name === name)
    .filter(call => call.params.timestamp === ts)
  assert.equal(removes.length, 0,
    `expected no ${name} reactions.remove on the ${pkg} reply, got ${removes.length}`)
})

Then('the reply for {string} is reacted with {string}', function (pkg, name) {
  const ts = replyTs(this, pkg)
  assert.ok(ts, `expected a posted alert reply for \`${pkg}\``)
  const adds = this.slackWeb.__recorder.find('reactions.add')
    .filter(call => call.params.name === name)
    .filter(call => call.params.timestamp === ts)
  assert.equal(adds.length, 1,
    `expected exactly one ${name} reactions.add on the ${pkg} reply, got ${adds.length}`)
})

Then('no reactions are added to the parent', function () {
  const adds = this.slackWeb.__recorder.find('reactions.add')
    .filter(call => call.params.timestamp === this.threadParentTs)
  assert.equal(adds.length, 0,
    `expected no reactions.add calls on the parent, got ${adds.length}`)
})

Then('no reactions are added to the replies', function () {
  const adds = this.slackWeb.__recorder.find('reactions.add')
  assert.equal(adds.length, 0,
    `expected no reactions.add calls, got ${adds.length}`)
})

Given('a completed nudge thread for {string} built from {int} alerts', async function (repo, count) {
  assert.equal(repo, REPO)
  // Posted parents carry the reactions the posting path set;
  // the reconcile may only clear the ones no longer justified.
  this.threadReactions = ['exclamation', 'bangbang', 'fire', 'boom']
  await buildThreadFixture(this, {
    threadAlerts: Array.from({ length: count }, (_, i) => makeAlert(this, i + 1)),
    withCc: true
  })
})

Given('a completed nudge thread for {string} from week {string} built from {int} alerts', async function (repo, weekId, count) {
  assert.equal(repo, REPO)
  await buildThreadFixture(this, {
    threadAlerts: Array.from({ length: count }, (_, i) => makeAlert(this, i + 1)),
    withCc: true,
    weekId
  })
})

Given('the repo {string} has 2 duplicate-advisory alerts', function (repo) {
  assert.equal(repo, REPO)
  this.reconcileRepo = repo
  this.reconcileAlerts = [1, 2].map(n => makeAlert(this, n, {
    pkg: 'bn.js',
    summary: 'bn.js affected by an infinite loop',
    cveId: 'CVE-2026-2739',
    ghsaId: 'GHSA-abcd-1234'
  }))
})

Given('a legacy nudge thread for {string} with one reply per alert', async function (repo) {
  assert.equal(repo, REPO)
  // Pre-grouping format: one reply per alert, even when two
  // alerts are the same advisory on the same package.
  const chunks = this.reconcileAlerts.map(a =>
    chunkNudgeMessage(buildRepoMessage({ alerts: [a] }).message)[0])
  await buildThreadFixture(this, { chunks, withCc: true })
})

Given('an incomplete nudge thread for {string} built from {int} alerts', async function (repo, count) {
  assert.equal(repo, REPO)
  await buildThreadFixture(this, {
    threadAlerts: Array.from({ length: count }, (_, i) => makeAlert(this, i + 1)),
    withCc: false
  })
})

When('reconciling nudge messages', async function () {
  const refreshCalls = []
  const repo = this.reconcileRepo || REPO
  const listSlackMessageRepos = async () => [repo]
  this.deletedStale = []
  const deleteSlackMessages = async (args) => { this.deletedStale.push(args.repos) }
  this.github = this.github || this.makeMockGithub({
    alertsByRepo: { [repo]: this.reconcileAlerts || [] }
  })
  await this.attempt(() => reconcileNudgeMessages({
    github: this.github,
    slackToken: 'xoxb-test',
    channel: 'C001',
    now: this.reconcileNow,
    kevCves: this.kevCves || new Set(),
    listSlackMessageRepos,
    deleteSlackMessages,
    refreshNudgeThread: async (args) => {
      refreshCalls.push(args)
      if (!this.slackWeb) return undefined
      return withCappedTimers(() => refreshNudgeThread({
        web: this.slackWeb,
        channelId: 'C001',
        messages: this.threadHistory,
        ...args
      }))
    }
  }))
  this.refreshCalls = refreshCalls
})

When('refreshing the nudge thread in notify mode', async function () {
  await this.attempt(() => withCappedTimers(() => refreshNudgeThread({
    web: this.slackWeb,
    channelId: 'C001',
    messages: this.threadHistory,
    repoFullName: REPO,
    alerts: this.reconcileAlerts
  })))
})

Then('the reconcile alert severity filter is {string}', function (expected) {
  const paginate = this.github.__recorder.find('paginate')
    .find(call => call.params.url.includes('dependabot/alerts'))
  assert.ok(paginate, 'expected a dependabot alerts paginate call')
  assert.deepEqual(paginate.params.opts.severity, expected.split(','))
})

Then('no replies are posted to the thread', function () {
  const posts = this.slackWeb.__recorder.find('chat.postMessage')
  assert.equal(posts.length, 0,
    `expected no posts, got ${JSON.stringify(posts.map(p => p.params.metadata?.event_payload))}`)
})

Then('the thread is left untouched', function () {
  const updated = this.slackWeb.__recorder.find('chat.update')
    .filter(u => u.params.ts === this.threadParentTs)
  assert.equal(updated.length, 0,
    `expected no updates, got ${updated.length}`)
  const deleted = this.slackWeb.__recorder.find('chat.delete')
  assert.equal(deleted.length, 0,
    `expected no deletions, got ${deleted.length}`)
})

Then('the stale nudge messages are not deleted', function () {
  assert.deepEqual(this.deletedStale, [])
})

Then('the thread has {int} new alert replies', function (count) {
  const posts = this.slackWeb.__recorder.find('chat.postMessage')
    .filter(p => p.params.metadata?.event_payload?.kind === 'alerts')
  assert.equal(posts.length, count)
})

Then('the thread is completed with exactly one cc reply', function () {
  const posts = this.slackWeb.__recorder.find('chat.postMessage')
  assert.equal(posts.length, 1,
    `expected only the cc reply, got ${posts.length} posts`)
  assert.equal(posts[0].params.metadata?.event_payload?.kind, 'cc')
})

Then('the parent shows {int} open Dependabot issues', function (count) {
  assertParentCount(this, count)
})

Then('the parent still shows {int} open Dependabot issues', function (count) {
  assertParentCount(this, count)
})

function assertParentCount (world, count) {
  const updates = world.slackWeb.__recorder.find('chat.update')
    .filter(u => u.params.ts === world.threadParentTs)
  const blocks = updates.length > 0
    ? updates[updates.length - 1].params.blocks
    : world.threadHistory[0].blocks
  const text = blocks.map(b => b.text?.text || '').join('\n')
  assert.match(text, new RegExp(`has \`${count}\` open Dependabot issues`))
}

Then('the stale nudge messages are deleted', function () {
  assert.deepEqual(this.deletedStale, [[REPO]])
})
