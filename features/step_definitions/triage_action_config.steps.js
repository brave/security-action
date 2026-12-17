import { Given, When, Then } from '@cucumber/cucumber'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { writeTriageConfig, readTriageSummaries } from '../../src/steps/triageConfig.js'

function captureDir (world, fresh = false) {
  if (fresh || !world.params.captureDir) {
    world.params.captureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'triage-config-'))
  }
  return world.params.captureDir
}

Given('default action options', function () {
  this.params.options = {}
})

Given('action options with triage enabled model {string} budget {string} max findings {string}', function (model, budget, maxFindings) {
  this.params.options = {
    triage_enabled: true,
    triage_model: model,
    triage_budget_usd: budget,
    triage_max_findings: maxFindings
  }
})

Given('the triage defaults from the action definition', function () {
  const src = fs.readFileSync('actions/main/action.cjs', 'utf8')
  const m = src.match(/triage_vanilla_cwes:\s*'([^']*)'/)
  assert.ok(m, 'triage_vanilla_cwes default missing from action.cjs')
  const yml = fs.readFileSync('actions/main/action.yml', 'utf8')
  const ymlBlock = yml.match(/triage_vanilla_cwes:\n(?: {4}.*\n)*? {4}default: '([^']*)'/)
  assert.ok(ymlBlock, 'triage_vanilla_cwes default missing from action.yml')
  assert.strictEqual(ymlBlock[1], m[1], 'action.yml and action.cjs vanilla cwe defaults disagree')
  this.params.options = { triage_enabled: true, triage_vanilla_cwes: m[1] }
})

Given('action options with triage enabled and vanilla cwe list {string}', function (cwes) {
  this.params.options = {
    triage_enabled: true,
    triage_vanilla_cwes: cwes
  }
})

Given('a capture dir with triage summaries for several runners', function () {
  const dir = captureDir(this)
  fs.writeFileSync(path.join(dir, 'opengrep-triage-summary.json'), JSON.stringify({ triaged: 2, suppressed: 1, annotated: 1, cost: 0.0003, model: 'm', suppressedFindings: ['a.js:7'] }))
  fs.writeFileSync(path.join(dir, 'safesvg-triage-summary.json'), JSON.stringify({ triaged: 1, suppressed: 1, annotated: 0, cost: 0.0002, model: 'm', suppressedFindings: ['b.js:12'] }))
  fs.writeFileSync(path.join(dir, 'npm-audit-triage-summary.json'), JSON.stringify({ triaged: 4, suppressed: 0, annotated: 2, cost: 0.0, model: 'm', suppressedFindings: [] }))
})

Given('an empty capture dir', function () {
  captureDir(this)
})

When('the triage config is written to a capture dir', function () {
  this.params.config = writeTriageConfig({ captureDir: captureDir(this), options: this.params.options ?? {} })
})

When('the triage summaries are read', function () {
  this.params.summaries = readTriageSummaries({ captureDir: captureDir(this) })
})

Then('the triage config is disabled', function () {
  assert.equal(this.params.config.enabled, false)
})

Then('the triage config has no tool cwe list', function () {
  assert.deepEqual(this.params.config.vanillaCwes, [])
})

Then('the triage config vanilla cwe list is {string}', function (cwes) {
  assert.deepEqual(this.params.config.vanillaCwes, cwes.split(',').map((c) => c.trim()))
})

Then('the triage config is enabled', function () {
  assert.equal(this.params.config.enabled, true)
})

Then('the triage model is {string}', function (model) {
  assert.equal(this.params.config.model, model)
})

Then('the triage budget is {float} usd', function (budget) {
  assert.equal(this.params.config.budgetUsd, budget)
})

Then('the triage max findings is {int}', function (max) {
  assert.equal(this.params.config.maxFindings, max)
})

Then('the triage config has no api key on disk', function () {
  const prevKey = process.env.OPENROUTER_API_KEY
  process.env.OPENROUTER_API_KEY = prevKey ?? 'sk-test'
  try {
    const config = writeTriageConfig({ captureDir: captureDir(this), options: this.params.options ?? {} })
    assert.equal(config.apiKey, undefined)
    const raw = fs.readFileSync(`${captureDir(this)}/triage-config.json`, 'utf8')
    assert.ok(!raw.includes('sk-test'), 'api key must not be written to the config file')
  } finally {
    if (prevKey === undefined) delete process.env.OPENROUTER_API_KEY
    else process.env.OPENROUTER_API_KEY = prevKey
  }
})

Then('the summary line contains {string}', function (needle) {
  assert.ok(this.params.summaries.line.includes(needle), `expected ${needle} in ${this.params.summaries.line}`)
})

Then('the summary cost is {float} usd', function (cost) {
  assert.equal(Math.round(this.params.summaries.cost * 10000) / 10000, cost)
})

Then('the summary line lists suppressed findings {string} and {string}', function (first, second) {
  assert.ok(this.params.summaries.line.includes(first), `expected ${first} in ${this.params.summaries.line}`)
  assert.ok(this.params.summaries.line.includes(second), `expected ${second} in ${this.params.summaries.line}`)
})

Then('the summary line is empty', function () {
  assert.equal(this.params.summaries.line, '')
})

Given('the action definition files', function () {
  this.params.actionSrc = fs.readFileSync('actions/main/action.cjs', 'utf8')
  this.params.actionYml = fs.readFileSync('actions/main/action.yml', 'utf8')
})

Then('the github-script step env does not carry OPENROUTER_API_KEY', function () {
  const envBlock = this.params.actionYml.match(/id: script\n {6}env:\n(.*?)\n {6}with:/s)
  assert.ok(envBlock, 'github-script step env block not found')
  assert.ok(!envBlock[1].includes('OPENROUTER_API_KEY'), 'OPENROUTER_API_KEY must not be step-wide env')
})

Then('the reviewdog runCommand env carries OPENROUTER_API_KEY from the inputs', function () {
  const src = this.params.actionSrc
  const lines = src.split('\n')
  const callIdx = lines.reduce((acc, l, i) => (l.includes('assets/reviewdog.sh`') ? [...acc, i] : acc), [])
  assert.ok(callIdx.length >= 2, `expected both reviewdog runCommand sites, found ${callIdx.length}`)
  for (const i of callIdx) {
    const window = lines.slice(Math.max(0, i - 12), i).join('\n')
    assert.ok(window.includes('OPENROUTER_API_KEY'), `reviewdog site at line ${i + 1} must set OPENROUTER_API_KEY in its env`)
    assert.ok(window.includes('inputs.openrouter_api_key'), `reviewdog site at line ${i + 1} must take the key from the action inputs`)
  }
})

Then('the reviewdog script scopes the key to the triage filter only', function () {
  const sh = fs.readFileSync('assets/reviewdog.sh', 'utf8')
  const capture = 'TRIAGE_KEY="${' + 'OPENROUTER_API_KEY:-}"'
  assert.ok(sh.includes(capture), 'key must be captured before runner children spawn')
  assert.ok(sh.includes('unset OPENROUTER_API_KEY'), 'key must be unset from the runner environment')
  assert.ok(/OPENROUTER_API_KEY="\$TRIAGE_KEY" .*triage-filter\.sh/.test(sh), 'key must be passed inline to triage-filter.sh only')
})
