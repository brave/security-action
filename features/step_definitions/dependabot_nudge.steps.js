import { Given, When, Then } from '@cucumber/cucumber'
import { strict as assert } from 'assert'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'url'
import dependabotNudge, {
  buildRepoMessage,
  buildParentText,
  buildCcLine,
  buildParentBlocks,
  parentCcLine
} from '../../src/dependabotNudge.js'
import postNudgeThreads from '../../src/postNudgeThreads.js'
import { PARENT_EVENT_TYPE, resetMissingScopeWarning } from '../../src/nudgeThread.js'
import {
  MOCK_PARENT_TS,
  parentTsOf,
  replyTsFor,
  withCappedTimers
} from '../support/world.js'

const ACTION_PATH = fileURLToPath(new URL('../..', import.meta.url))

Given('the org {string}', function (org) {
  this.org = org
  this.alertsByRepo = {}
  this.propertiesByRepo = {}
  this.contentByPath = {}
  this.githubToSlack = {}
})

Given('the repository {string}', function (repoFullName) {
  this.repos = [...(this.repos || []), {
    name: repoFullName.split('/')[1],
    archived: false,
    disabled: false
  }]
})

Given('the archived repository {string}', function (repoFullName) {
  this.repos = [...(this.repos || []), {
    name: repoFullName.split('/')[1],
    archived: true,
    disabled: false
  }]
})

Given('the disabled repository {string}', function (repoFullName) {
  this.repos = [...(this.repos || []), {
    name: repoFullName.split('/')[1],
    archived: false,
    disabled: true
  }]
})

Given('repo {string} has {int} alerts', addAlerts)
Given('repo {string} has {int} alert', addAlerts)

function addAlerts (name, count) {
  const key = `${this.org}/${name}`
  const start = this.alertsByRepo[key]?.length || 0
  this.alertsByRepo[key] = [
    ...(this.alertsByRepo[key] || []),
    ...Array.from({ length: count }, (_, i) => this.makeDependabotAlert(start + i + 1))
  ]
}

Given('repo {string} has an alert with severity {string}', function (name, severity) {
  const key = `${this.org}/${name}`
  const n = (this.alertsByRepo[key]?.length || 0) + 1
  this.alertsByRepo[key] = [...(this.alertsByRepo[key] || []), this.makeDependabotAlert(n, { severity })]
})

Given('repo {string} has an alert with EPSS {float}', function (name, epss) {
  const key = `${this.org}/${name}`
  const n = (this.alertsByRepo[key]?.length || 0) + 1
  this.alertsByRepo[key] = [...(this.alertsByRepo[key] || []), this.makeDependabotAlert(n, { epss })]
})

Given('repo {string} has an alert with CVE {string}', function (name, cveId) {
  const key = `${this.org}/${name}`
  const n = (this.alertsByRepo[key]?.length || 0) + 1
  this.alertsByRepo[key] = [...(this.alertsByRepo[key] || []), this.makeDependabotAlert(n, { cveId })]
})

Given('the KEV catalog contains {string}', function (cveId) {
  this.kevCves = new Set([...(this.kevCves || []), cveId])
})

Given('repo {string} has an alert with summary {string}', function (name, summary) {
  const key = `${this.org}/${name}`
  const n = (this.alertsByRepo[key]?.length || 0) + 1
  this.alertsByRepo[key] = [...(this.alertsByRepo[key] || []), this.makeDependabotAlert(n, { summary })]
})

Given('repo {string} has an alert without a patched version', function (name) {
  const key = `${this.org}/${name}`
  const n = (this.alertsByRepo[key]?.length || 0) + 1
  this.alertsByRepo[key] = [
    ...(this.alertsByRepo[key] || []),
    { ...this.makeDependabotAlert(n), security_vulnerability: {} }
  ]
})

Given('repo {string} has an alert on manifest {string}', function (name, manifestPath) {
  const key = `${this.org}/${name}`
  const n = (this.alertsByRepo[key]?.length || 0) + 1
  this.alertsByRepo[key] = [...(this.alertsByRepo[key] || []),
    this.makeDependabotAlert(n, { manifestPath })]
})

Given('the dependabot nudge uses the blocklist:', function (docstring) {
  this.dependabotBlocklist = path.join(os.tmpdir(), `nudge-blocklist-${Date.now()}-${Math.random().toString(16).slice(2)}.txt`)
  fs.writeFileSync(this.dependabotBlocklist, `${docstring}\n`)
})

function dupAdvisoryAlert (world, n, pkg, advisory, severity) {
  const isCve = advisory.startsWith('CVE-')
  return world.makeDependabotAlert(n, {
    pkg,
    severity,
    summary: `${pkg} affected by an open issue`,
    cveId: isCve ? advisory : `CVE-2026-999${n}`,
    ghsaId: isCve ? `GHSA-999${n}` : advisory
  })
}

function addDupAlerts (name, pkg, advisory, severities) {
  const key = `${this.org}/${name}`
  const start = this.alertsByRepo[key]?.length || 0
  this.alertsByRepo[key] = [
    ...(this.alertsByRepo[key] || []),
    ...severities.map((severity, i) =>
      dupAdvisoryAlert(this, start + i + 1, pkg, advisory, severity))
  ]
}

Given('repo {string} has an alert for package {string} advisory {string} with severity {string}', function (name, pkg, advisory, severity) {
  addDupAlerts.call(this, name, pkg, advisory, [severity])
})

Given('repo {string} has {int} alerts for package {string} advisory {string} with severity {string}', function (name, count, pkg, advisory, severity) {
  addDupAlerts.call(this, name, pkg, advisory, Array(count).fill(severity))
})

Given('repo {string} has 2 alerts for package {string} advisory {string} with severities {string} and {string}', function (name, pkg, advisory, sevA, sevB) {
  addDupAlerts.call(this, name, pkg, advisory, [sevA, sevB])
})

Given('repo {string} has maintainers {string}', function (name, maintainers) {
  const key = `${this.org}/${name}`
  this.propertiesByRepo[key] = [
    ...(this.propertiesByRepo[key] || []),
    { property_name: 'security_action_maintainers', value: maintainers }
  ]
})

Given('repo {string} has the security-action config', function (name, docstring) {
  const key = `${this.org}/${name}`
  this.contentByPath[`${key}/.github/security-action.json`] = JSON.parse(docstring)
})

Given('the GitHub-to-Slack user map', function (rows) {
  for (const [github, slack] of rows.raw()) {
    this.githubToSlack[github] = slack
  }
})

Given('the skipped repositories {string}', function (skipRepositories) {
  this.skipRepositories = skipRepositories
})

Given('assigning maintainers is disabled', function () {
  this.assignMaintainers = false
})

Given('alert assignment fails', function () {
  this.assignmentFails = true
})

Given('the user {string} is not permitted to be assigned', function (user) {
  this.unpermittedUsers = new Set([...(this.unpermittedUsers || []), user])
})

Given('repo {string} fails to list alerts', function (name) {
  this.alertFailures = new Set([...(this.alertFailures || []), name])
})

Given('the single output message mode', function () {
  this.singleOutputMessage = true
})

When('running the dependabot nudge', async function () {
  const requestHandler = (route, params) => {
    if (route.includes('properties/values')) {
      const key = `${params.owner}/${params.repo}`
      return { data: this.propertiesByRepo[key] || [] }
    }
    if (route.includes('dependabot/alerts')) {
      if (this.assignmentFails) throw new Error('assignment failed')
      const unpermitted = (params.assignees || [])
        .find(a => this.unpermittedUsers?.has(a))
      if (unpermitted) {
        throw new Error(
          `User ${unpermitted} is not permitted to be assigned to this alert`
        )
      }
      return { status: 204, data: {} }
    }
    return { status: 204, data: {} }
  }
  const github = this.makeMockGithub({
    reposList: this.repos || [],
    alertsByRepo: this.alertsByRepo || {},
    contentByPath: this.contentByPath || {},
    requestHandler,
    extend: (gh) => {
      const origPaginate = gh.paginate
      gh.paginate = async (url, opts = {}) => {
        if (this.alertFailures?.has(opts.repo)) {
          throw new Error('failed to list alerts')
        }
        return origPaginate(url, opts)
      }
    }
  })
  this.github = github
  const logs = []
  const origLog = console.log
  const origError = console.error
  console.log = (...a) => logs.push(a.join(' '))
  console.error = (...a) => logs.push(a.join(' '))
  try {
    await this.attempt(() => withCappedTimers(() => dependabotNudge({
      org: this.org,
      github,
      skipRepositories: this.skipRepositories,
      githubToSlack: this.githubToSlack,
      singleOutputMessage: this.singleOutputMessage === true,
      assignMaintainers: this.assignMaintainers !== false,
      // Injected so the entrypoint never hits the real CISA
      // feed during tests; the Set flows through to the
      // returned messages.
      kevCves: this.kevCves || new Set(),
      dependabotBlocklist: this.dependabotBlocklist,
      actionPath: ACTION_PATH
    })))
  } finally {
    console.log = origLog
    console.error = origError
  }
  this.nudgeLogs = logs
})

When('building the parent text for repo {string} with {int} total and {int} critical', function (repo, total, critical) {
  this.parentText = buildParentText({ repo, total, critical })
})

When('building the repo message for {int} alerts', function (count) {
  const alerts = Array.from({ length: count }, (_, i) => this.makeDependabotAlert(i + 1))
  alerts[alerts.length - 1] = this.makeDependabotAlert(count, { severity: 'critical' })
  this.repoMessage = buildRepoMessage({ alerts })
})

When('building the repo message for an alert with a missing top-level severity', function () {
  this.repoMessage = buildRepoMessage({
    alerts: [{ ...this.makeDependabotAlert(1, { severity: 'critical' }), severity: undefined }]
  })
})

When('building the cc line for maintainers', function (rows) {
  this.ccLine = buildCcLine(rows.raw().map(r => r[0]))
})

When('building the cc line with no maintainers and default contact', function (rows) {
  this.ccLine = buildCcLine([], rows.raw().map(r => r[0]))
})

When('building the parent blocks for repo {string} with {int} total and {int} critical and cc {string}', async function (repo, total, critical, cc) {
  this.parentBlocks = await buildParentBlocks({ repo, total, critical, cc })
})

When('reading the parent cc line from blocks', function (rows) {
  const blocks = rows.raw().map(([text]) => ({
    type: 'section',
    text: { type: 'mrkdwn', text }
  }))
  this.ccLine = parentCcLine(blocks)
})

Then('the result is an empty message list', function () {
  assert.ok(Array.isArray(this.result), 'result must be an array')
  assert.equal(this.result.length, 0)
})

Then('the result has {int} message', function (count) {
  assert.ok(Array.isArray(this.result), 'result must be an array')
  assert.equal(this.result.length, count)
})

Then('the message for {string} totals {int} alerts with {int} critical', function (name, total, critical) {
  const message = this.result.find(m => m.repo === `${this.org}/${name}`)
  assert.ok(message, `no message for ${this.org}/${name}`)
  assert.equal(message.total, total)
  assert.equal(message.critical, critical)
})

Then('the message for {string} contains {string}', function (name, text) {
  const message = this.result.find(m => m.repo === `${this.org}/${name}`)
  assert.ok(message, `no message for ${this.org}/${name}`)
  assert.ok(message.message.includes(text), `expected message to contain ${text}`)
})

Then('the message for {string} contains {string} exactly {int} time', function (name, text, count) {
  const message = this.result.find(m => m.repo === `${this.org}/${name}`)
  assert.ok(message, `no message for ${this.org}/${name}`)
  const occurrences = message.message.split(text).length - 1
  assert.equal(occurrences, count,
    `expected ${text} ${count} time(s), found ${occurrences}`)
})

Then('the message for {string} has cc line {string}', function (name, cc) {
  const message = this.result.find(m => m.repo === `${this.org}/${name}`)
  assert.ok(message, `no message for ${this.org}/${name}`)
  assert.equal(message.cc, cc)
})

Then('each alert is assigned to {string}', function (assignees) {
  const patches = this.github.__recorder.find('request')
    .filter(call => call.params.route.includes('dependabot/alerts'))
  assert.equal(patches.length, Object.values(this.alertsByRepo).flat().length)
  for (const call of patches) {
    assert.deepEqual(call.params.params.assignees, assignees.split(','))
  }
})

Then('no alert assignment is requested', function () {
  const patches = this.github.__recorder.find('request')
    .filter(call => call.params.route.includes('dependabot/alerts'))
  assert.equal(patches.length, 0)
})

Then('each alert is finally assigned to {string}', function (assignees) {
  const patches = this.github.__recorder.find('request')
    .filter(call => call.params.route.includes('dependabot/alerts'))
  const expected = assignees.split(',')
  const finalByAlert = new Map()
  for (const call of patches) {
    finalByAlert.set(call.params.params.alert_number, call.params.params.assignees)
  }
  assert.equal(finalByAlert.size, Object.values(this.alertsByRepo).flat().length)
  for (const got of finalByAlert.values()) {
    assert.deepEqual(got, expected)
  }
})

Then('no assignment is retried without assignees', function () {
  const patches = this.github.__recorder.find('request')
    .filter(call => call.params.route.includes('dependabot/alerts'))
  assert.equal(patches.length, Object.values(this.alertsByRepo).flat().length)
  for (const call of patches) {
    assert.ok(call.params.params.assignees.length > 0)
  }
})

Then('the unpermitted user {string} is logged as dropped', function (user) {
  const logs = this.nudgeLogs.join('\n')
  assert.ok(
    logs.includes(`Dropping unpermitted assignee ${user}`),
    `expected logs to mention dropping ${user}: ${logs}`
  )
})

Then('the result is a single message string', function () {
  assert.equal(typeof this.result, 'string')
})

Then('the single message contains {string}', function (text) {
  assert.ok(
    this.result.includes(text),
    `expected single message to contain ${JSON.stringify(text)}`
  )
})

Then('the parent text is {string}', function (text) {
  assert.equal(this.parentText, text)
})

Then('the repo message totals {int} alerts with {int} critical', function (total, critical) {
  assert.equal(this.repoMessage.total, total)
  assert.equal(this.repoMessage.critical, critical)
})

Then('the repo message contains {string}', function (text) {
  assert.ok(this.repoMessage.message.includes(text))
})

Then('the repo message does not contain {string}', function (text) {
  assert.ok(!this.repoMessage.message.includes(text))
})

Then('the cc line is {string}', function (text) {
  assert.equal(this.ccLine, text)
})

Then('the cc line starts with {string}', function (text) {
  assert.ok(this.ccLine.startsWith(text), `cc line: ${this.ccLine}`)
})

Then('the parent blocks have {int} section', function (count) {
  const sections = this.parentBlocks.filter(b => b.type === 'section')
  assert.equal(sections.length, count)
})

Then('the parent blocks section contains {string}', function (text) {
  const sections = this.parentBlocks.filter(b => b.type === 'section')
  assert.ok(sections[0].text.text.includes(text), `section: ${sections[0].text.text}`)
})

Then('the parent blocks section ends with {string}', function (text) {
  const sections = this.parentBlocks.filter(b => b.type === 'section')
  assert.ok(sections[0].text.text.endsWith(text), `section: ${sections[0].text.text}`)
})

Then('the parent blocks do not contain {string}', function (text) {
  assert.ok(!JSON.stringify(this.parentBlocks).includes(text))
})

Then('the parent cc line is {string}', function (text) {
  const cc = this.parentBlocks ? parentCcLine(this.parentBlocks) : this.ccLine
  assert.equal(cc, text)
})

async function postThreadFor (world, name, mockOpts = {}) {
  // The once-per-run scope warning is module state; scenarios
  // embedding many runs in one process reset it between posts.
  resetMissingScopeWarning()
  const repo = `${world.org}/${name}`
  const alerts = world.alertsByRepo[repo] || []
  const { message, total, critical } = buildRepoMessage({ alerts })
  // Distinct reply ts values: per-reply reaction assertions tell
  // the parent post from the alert replies.
  world.slackWeb = world.makeMockSlackWeb({
    postMessageTs: [MOCK_PARENT_TS, '1234.5679', '1234.5680', '1234.5681', '1234.5682'],
    ...mockOpts
  })
  await world.attempt(() => withCappedTimers(() => postNudgeThreads({
    web: world.slackWeb,
    channelId: 'C001',
    org: world.org,
    messages: [],
    nudges: [{ repo, message, cc: 'cc <@U123>', total, critical, alerts }],
    weekId: '2026-W37',
    // Alert fixtures stamp created_at against this same
    // instant, so tier boundaries are drift-free.
    now: world.clockNow || null,
    kevCves: world.kevCves || new Set()
  })))
}

When('posting the nudge thread for {string}', async function (name) {
  await postThreadFor(this, name)
})

When('posting the nudge thread for {string} with failing reactions', async function (name) {
  await postThreadFor(this, name, {
    reactionsAddFailFor: ['exclamation', 'bangbang', 'fire']
  })
})

Then('the parent is reacted with {string}', function (name) {
  const adds = this.slackWeb.__recorder.find('reactions.add')
    .filter(call => call.params.name === name)
    .filter(call => call.params.timestamp === parentTsOf(this))
  assert.equal(adds.length, 1,
    `expected exactly one ${name} reactions.add on the parent, got ${adds.length}`)
  const call = adds[0].params
  assert.equal(call.channel, 'C001', 'the reaction targets the channel')
})

Then('the parent carries no alert-age reaction', function () {
  const adds = this.slackWeb.__recorder.find('reactions.add')
    .filter(call => call.params.timestamp === parentTsOf(this))
  assert.equal(adds.length, 0,
    `expected no reactions.add calls on the parent, got ${adds.length}`)
})

Then('the reply for {string} carries no reaction', function (pkg) {
  const ts = replyTsFor(this, pkg)
  assert.ok(ts, `expected a posted alert reply mentioning \`${pkg}\``)
  const adds = this.slackWeb.__recorder.find('reactions.add')
    .filter(call => call.params.timestamp === ts)
  assert.equal(adds.length, 0,
    `expected no reactions.add calls on the ${pkg} reply, got ${adds.length}`)
})

Then('the parent was posted without any mentions', function () {
  const posts = this.slackWeb.__recorder.find('chat.postMessage')
  const parent = posts.find(p =>
    p.params.metadata?.event_type === PARENT_EVENT_TYPE)
  assert.ok(parent, 'expected a parent postMessage')
  const text = (parent.params.blocks || [])
    .map(b => b.text?.text || '').join('\n')
  assert.ok(!text.includes('<@'),
    `the parent must not mention anyone at creation: ${text}`)
})

Then('the parent was edited to carry the cc', function () {
  const updates = this.slackWeb.__recorder.find('chat.update')
  assert.ok(updates.length > 0, 'expected the parent to be edited')
  const text = updates[updates.length - 1].params.blocks
    .map(b => b.text?.text || '').join('\n')
  assert.ok(text.includes('<@U123>'),
    `the parent edit must carry the cc mention: ${text}`)
})

Then('the cc reply was posted after the parent edit', function () {
  const calls = this.slackWeb.__recorder.calls
  const updateIdx = calls.findIndex(c => c.method === 'chat.update')
  const ccIdx = calls.findIndex(c =>
    c.method === 'chat.postMessage' &&
    c.params.metadata?.event_payload?.kind === 'cc')
  assert.ok(updateIdx !== -1, 'expected a parent edit')
  assert.ok(ccIdx !== -1, 'expected a cc reply')
  assert.ok(updateIdx < ccIdx,
    'the cc reply must be posted after the parent edit')
})

Then('posting the nudge thread for {string} after the failed reaction completes', async function (name) {
  await postThreadFor(this, name)
  const ccPosts = this.slackWeb.__recorder.find('chat.postMessage')
    .filter(p => p.params.metadata?.event_payload?.kind === 'cc')
  assert.equal(ccPosts.length, 1,
    'the next repo still posts its cc completion marker')
})

// Append one development-scope alert to a repo's alert list. All
// dev-dependency Givens share this: the next alert number and the
// append semantics are the same, only the alert options differ.
const addDevAlert = (world, name, opts = {}) => {
  const key = `${world.org}/${name}`
  const n = (world.alertsByRepo[key]?.length || 0) + 1
  world.alertsByRepo[key] = [
    ...(world.alertsByRepo[key] || []),
    world.makeDependabotAlert(n, { ...opts, scope: 'development' })
  ]
}

Given('repo {string} has a dev-dependency alert with severity {string}', function (name, severity) {
  addDevAlert(this, name, { severity })
})

Given('repo {string} has a dev-dependency alert with EPSS {float}', function (name, epss) {
  addDevAlert(this, name, { severity: 'critical', epss })
})

Given('repo {string} has a dev-dependency alert with CVE {string}', function (name, cveId) {
  addDevAlert(this, name, { cveId })
})

Given('repo {string} has a dev-dependency alert open for {int} days', function (name, days) {
  // One shared clock for the whole scenario, matching the
  // runtime 'open for N days' step above.
  this.clockNow = this.clockNow || new Date()
  const createdAt = new Date(
    this.clockNow.getTime() - days * 24 * 60 * 60 * 1000
  ).toISOString()
  addDevAlert(this, name, { createdAt })
})

Given('repo {string} has an alert open for {int} days', function (name, days) {
  const key = `${this.org}/${name}`
  const n = (this.alertsByRepo[key]?.length || 0) + 1
  // One shared clock for the whole scenario: the posting step
  // injects it as `now`, so an alert open for exactly N days
  // measures exactly N days regardless of step timing.
  this.clockNow = this.clockNow || new Date()
  const createdAt = new Date(
    this.clockNow.getTime() - days * 24 * 60 * 60 * 1000
  ).toISOString()
  this.alertsByRepo[key] = [
    ...(this.alertsByRepo[key] || []),
    this.makeDependabotAlert(n, { createdAt })
  ]
})

Then('the dev alert reply is rendered in a lighter style', function () {
  const replies = this.slackWeb.__recorder.find('chat.postMessage')
    .filter(p => p.params.metadata?.event_payload?.kind === 'alerts')
  assert.ok(replies.length > 0, 'expected an alert reply')
  const blocks = replies[0].params.blocks || []
  assert.ok(blocks.length > 0, 'expected blocks on the alert reply')
  for (const block of blocks) {
    assert.equal(block.type, 'context',
      `dev alerts render as context blocks, got ${block.type}`)
  }
  const text = blocks.map(b => b.elements.map(e => e.text).join('')).join('')
  assert.ok(text.includes('(dev)'), `dev reply keeps the dev marker: ${text}`)
})

Then('the nudge run reports {int} repos scanned, {int} nudged with {int} alerts and {int} error', function (scanned, nudged, alerts, errored) {
  const summary = (this.nudgeLogs || []).find(l => l.includes('nudge summary:'))
  assert.ok(summary, `expected a nudge summary line, got:\n${(this.nudgeLogs || []).join('\n')}`)
  if (!new RegExp(
    `nudge summary: scanned=${scanned} repos, ` +
    `nudged=${nudged} \\(${alerts} alerts\\), ` +
    `errored=${errored}`).test(summary)) {
    assert.fail(`summary mismatch. all logs:\n${(this.nudgeLogs || []).join('\n')}`)
  }
})
