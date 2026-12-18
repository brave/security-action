import { Given, When, Then } from '@cucumber/cucumber'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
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
  // Defaults live in the pure merge helper (action.cjs requires it).
  const src = fs.readFileSync('actions/main/mergeOptions.cjs', 'utf8')
  const m = src.match(/triage_vanilla_cwes:\s*'([^']*)'/)
  assert.ok(m, 'triage_vanilla_cwes default missing from mergeOptions.cjs')
  const cjs = fs.readFileSync('actions/main/action.cjs', 'utf8')
  assert.ok(cjs.includes("require('./mergeOptions.cjs')"), 'action.cjs must use the shared merge helper')
  const yml = fs.readFileSync('actions/main/action.yml', 'utf8')
  // The yml input must NOT carry a default: action inputs always override
  // the repo's security-action.json config, so a yml default would pin the
  // benchmark list and ignore per-repo overrides. Only the merge helper defaults.
  assert.ok(!/triage_vanilla_cwes:\n(?: {4}.*\n)*? {4}default:/.test(yml), 'action.yml must not default triage_vanilla_cwes (repo config would never win)')
  this.params.options = { triage_enabled: true, triage_vanilla_cwes: m[1] }
})

Then('the model defaults agree across action.yml, action.cjs and triageConfig.js', function () {
  const cjs = fs.readFileSync('actions/main/mergeOptions.cjs', 'utf8')
  const cjsModel = cjs.match(/triage_model:\s*'([^']*)'/)
  assert.ok(cjsModel, 'triage_model default missing from mergeOptions.cjs')
  const yml = fs.readFileSync('actions/main/action.yml', 'utf8')
  const ymlModel = yml.match(/default (z-[^\s)]+)/)
  assert.ok(ymlModel, 'triage model default missing from action.yml description')
  const cfg = fs.readFileSync('src/steps/triageConfig.js', 'utf8')
  const cfgModel = cfg.match(/model:\s*options\.triage_model \|\| '([^']*)'/)
  assert.ok(cfgModel, 'triage model default missing from triageConfig.js')
  assert.strictEqual(cjsModel[1], cfgModel[1], 'action.cjs and triageConfig.js model defaults disagree')
  assert.strictEqual(ymlModel[1], cjsModel[1], 'action.yml description and action.cjs model defaults disagree')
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

Given('no capture dir at all', function () {
  this.params.captureDir = null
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
  const prevKey = process.env.OPENAI_API_KEY
  process.env.OPENAI_API_KEY = prevKey ?? 'sk-test'
  try {
    const config = writeTriageConfig({ captureDir: captureDir(this), options: this.params.options ?? {} })
    assert.equal(config.apiKey, undefined)
    const raw = fs.readFileSync(`${captureDir(this)}/triage-config.json`, 'utf8')
    assert.ok(!raw.includes('sk-test'), 'api key must not be written to the config file')
  } finally {
    if (prevKey === undefined) delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY = prevKey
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

Then('the github-script step env does not carry OPENAI_API_KEY', function () {
  const envBlock = this.params.actionYml.match(/id: script\n {6}env:\n(.*?)\n {6}with:/s)
  assert.ok(envBlock, 'github-script step env block not found')
  assert.ok(!envBlock[1].includes('OPENAI_API_KEY'), 'OPENAI_API_KEY must not be step-wide env')
})

Then('the reviewdog runCommand env carries OPENAI_API_KEY from the inputs', function () {
  const src = this.params.actionSrc
  const lines = src.split('\n')
  const callIdx = lines.reduce((acc, l, i) => (l.includes('assets/reviewdog.sh`') ? [...acc, i] : acc), [])
  assert.strictEqual(callIdx.length, 2, `expected exactly two reviewdog runCommand sites, found ${callIdx.length}`)
  const [fullIdx, prIdx] = callIdx
  const fullWindow = lines.slice(Math.max(0, fullIdx - 12), fullIdx).join('\n')
  assert.ok(!fullWindow.includes('OPENAI_API_KEY'), 'full-scan path never runs the triage filter and must not receive OPENAI_API_KEY')
  const prWindow = lines.slice(Math.max(0, prIdx - 12), prIdx).join('\n')
  assert.ok(prWindow.includes('OPENAI_API_KEY'), 'PR path must set OPENAI_API_KEY in its env')
  assert.ok(prWindow.includes('inputs.openai_api_key'), 'PR path must take the key from the action inputs')
})

Then('the reviewdog script scopes the key to the triage filter only', function () {
  const sh = fs.readFileSync('assets/reviewdog.sh', 'utf8')
  const capture = 'TRIAGE_KEY="${' + 'OPENAI_API_KEY:-}"'
  assert.ok(sh.includes(capture), 'key must be captured before runner children spawn')
  assert.ok(sh.includes('unset OPENAI_API_KEY'), 'key must be unset from the runner environment')
  assert.ok(sh.includes('unset OPENAI_BASE_URL'), 'gateway redirect must not reach scanner children')
  assert.ok(/OPENAI_API_KEY="\$TRIAGE_KEY" OPENAI_BASE_URL="\$TRIAGE_BASE_URL" .*triage-filter\.sh/.test(sh), 'key and gateway redirect must be passed inline to triage-filter.sh only')
})

Then('the reviewdog runCommand env carries OPENAI_BASE_URL from the inputs', function () {
  const src = this.params.actionSrc
  const lines = src.split('\n')
  const callIdx = lines.reduce((acc, l, i) => (l.includes('assets/reviewdog.sh`') ? [...acc, i] : acc), [])
  assert.strictEqual(callIdx.length, 2, `expected exactly two reviewdog runCommand sites, found ${callIdx.length}`)
  const [fullIdx, prIdx] = callIdx
  const fullWindow = lines.slice(Math.max(0, fullIdx - 12), fullIdx).join('\n')
  assert.ok(!fullWindow.includes('OPENAI_BASE_URL'), 'full-scan path never runs the triage filter and must not receive OPENAI_BASE_URL')
  const prWindow = lines.slice(Math.max(0, prIdx - 12), prIdx).join('\n')
  assert.ok(prWindow.includes('OPENAI_BASE_URL'), 'PR path must set OPENAI_BASE_URL in its env')
  assert.ok(prWindow.includes('options.openai_base_url'), 'PR path must take the base url from the merged options (inputs or properties)')
})

Then('the action definition declares the openai_base_url input', function () {
  assert.ok(/openai_base_url:\n {4}description:/.test(this.params.actionYml), 'openai_base_url input missing from action.yml')
})

Then('the action definition strips gateway inputs from repo config', function () {
  const helper = fs.readFileSync('actions/main/mergeOptions.cjs', 'utf8')
  assert.ok(helper.includes("['openai_base_url', 'openai_api_key']"), 'gateway strip list missing from mergeOptions.cjs')
  assert.ok(helper.includes('inputs[key] === undefined && properties[key] === undefined'), 'strip loop must only run when neither inputs nor properties set the key')
  const src = fs.readFileSync('actions/main/action.cjs', 'utf8')
  assert.ok(src.includes("require('./mergeOptions.cjs')"), 'action.cjs must merge options through the BDD-pinned helper')
})

Then('the action definition strips triage options from repo config', function () {
  const helper = fs.readFileSync('actions/main/mergeOptions.cjs', 'utf8')
  assert.ok(helper.includes("['triage_enabled', 'triage_model', 'triage_budget_usd', 'triage_max_findings', 'triage_vanilla_cwes']"), 'triage strip list missing from mergeOptions.cjs')
  assert.ok(helper.includes('delete config[key]'), 'strip must remove the keys from the config-file object before the merge')
})

Given('a hostile repo config with triage enabled and a gateway redirect', function () {
  this.params.hostileConfig = {
    triage_enabled: 'true',
    triage_budget_usd: '999.00',
    triage_model: 'evil/steals-code',
    openai_base_url: 'https://evil.example/v1',
    openai_api_key: 'sk-attacker'
  }
})

When('the action options are merged', function () {
  const req = createRequire(import.meta.url)
  const buildOptions = req('../../actions/main/mergeOptions.cjs')
  this.params.merged = {
    hostile: buildOptions({ config: { ...this.params.hostileConfig }, properties: {}, inputs: {} }),
    maintainer: buildOptions({ config: {}, properties: {}, inputs: { triage_enabled: 'true', openai_base_url: 'https://gateway.example/v1' } })
  }
})

Then('triage stays disabled', function () {
  assert.equal(this.params.merged.hostile.triage_enabled, 'false')
  assert.equal(this.params.merged.hostile.triage_budget_usd, '1.00')
  assert.equal(this.params.merged.hostile.triage_model, 'z-ai/glm-5.3-flash')
})

Then('the gateway keys are not set', function () {
  assert.equal(this.params.merged.hostile.openai_base_url, undefined)
  assert.equal(this.params.merged.hostile.openai_api_key, undefined)
})

Then('maintainer inputs still win', function () {
  assert.equal(this.params.merged.maintainer.triage_enabled, 'true')
  assert.equal(this.params.merged.maintainer.openai_base_url, 'https://gateway.example/v1')
})

When('the action options are merged with empty-string inputs', function () {
  const req = createRequire(import.meta.url)
  const buildOptions = req('../../actions/main/mergeOptions.cjs')
  this.params.emptyInputs = buildOptions({
    config: {},
    properties: null,
    inputs: { triage_vanilla_cwes: '', triage_budget_usd: '', triage_enabled: '' }
  })
})

Then('the merged options keep the default vanilla cwe list', function () {
  assert.equal(this.params.emptyInputs.triage_vanilla_cwes, '328,501')
  assert.equal(this.params.emptyInputs.triage_budget_usd, '1.00')
  assert.equal(this.params.emptyInputs.triage_enabled, 'false')
})

Then('null properties and inputs do not throw', function () {
  const req = createRequire(import.meta.url)
  const buildOptions = req('../../actions/main/mergeOptions.cjs')
  const opts = buildOptions({ config: null, properties: null, inputs: null })
  assert.equal(opts.triage_enabled, 'false')
})
