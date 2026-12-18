import { Given, When, Then } from '@cucumber/cucumber'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const SCRIPT = path.resolve('scripts/triage-filter.mjs')

const META = (cwe, rule) => `<!-- Category: security, CWE: ${cwe}, Rule: ${rule} -->`

function workspace (world) {
  if (!world.params.wsDir) {
    world.params.wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'triage-filter-'))
    world.params.securityDir = path.join(world.params.wsDir, 'security-action')
    fs.mkdirSync(world.params.securityDir, { recursive: true })
  }
  return world.params.wsDir
}

function writeConfig (world, config) {
  const dir = workspace(world)
  world.params.configPath = path.join(dir, 'security-action', 'triage-config.json')
  fs.writeFileSync(world.params.configPath, JSON.stringify(config))
  // Evidence-citation verification reads the cited file: fixtures cite
  // app/x.js so suppression scenarios exercise the verified path.
  fs.mkdirSync(path.join(dir, 'app'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'app', 'x.js'), 'const x = 1\n')
}

Given('a triage filter workspace with a disabled config', function () {
  writeConfig(this, { enabled: false, model: 'z-ai/glm-5.3-flash', budgetUsd: 1, maxFindings: 300 })
})

Given('a triage filter workspace with an enabled config', function () {
  writeConfig(this, { enabled: true, model: 'z-ai/glm-5.3-flash', budgetUsd: 1, maxFindings: 300 })
})

Given('the triage config max findings is {int}', function (n) {
  const cfgPath = path.join(workspace(this), 'security-action', 'triage-config.json')
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
  cfg.maxFindings = n
  fs.writeFileSync(cfgPath, JSON.stringify(cfg))
})

Given('a reviewdog log for runner {string}', function (runner) {
  const dir = workspace(this)
  this.params.logPath = path.join(dir, `${runner}.log`)
  this.params.inputLog = [
    `E:app/render.js:42 Unescaped value rendered into HTML<br><br>Source: brave/security-action<br><br>${META('CWE-79: Cross-site Scripting', 'javascript/xss/render')},null`,
    `E:app/db.js:7 SQL query built from string concatenation<br><br>Source: brave/security-action<br><br>${META('CWE-89: SQL Injection', 'javascript/sqli/query')},null`
  ]
  fs.writeFileSync(this.params.logPath, `${this.params.inputLog.join('\n')}\n`)
})

Given('a reviewdog log line for {string} line {int} with cwe {string} and rule {string}', function (file, lineNo, cwe, rule) {
  const dir = workspace(this)
  this.params.logPath = path.join(dir, 'opengrep.log')
  this.params.inputLog = [`E:${file}:${lineNo} Unescaped value rendered into HTML<br><br>Source: brave/security-action<br><br>${META(`CWE-${cwe}: Thing`, rule)},null`]
  fs.writeFileSync(this.params.logPath, `${this.params.inputLog.join('\n')}\n`)
})

Given('a reviewdog log line without metadata for {string} line {int}', function (file, lineNo) {
  const dir = workspace(this)
  this.params.logPath = path.join(dir, 'npm-audit.log')
  const line = `E:${file}:${lineNo} lodash 4.17.15 prototype pollution via crafted payload`
  this.params.inputLog = this.params.inputLog ?? []
  this.params.inputLog.push(line)
  fs.writeFileSync(this.params.logPath, `${this.params.inputLog.join('\n')}\n`)
})

Given('a reviewdog log with a finding line and a non-finding line', function () {
  const dir = workspace(this)
  this.params.logPath = path.join(dir, 'opengrep.log')
  this.params.inputLog = [
    `E:app/render.js:42 Unescaped value rendered into HTML<br><br>Source: brave/security-action<br><br>${META('CWE-79: Cross-site Scripting', 'javascript/xss/render')},null`,
    'reviewdog: 1 findings found'
  ]
  fs.writeFileSync(this.params.logPath, `${this.params.inputLog.join('\n')}\n`)
})

Given('the mock model answers verdict {string} confidence {string} reason {string}', function (label, confidence, reason) {
  const dir = workspace(this)
  const verdict = { label, confidence, confidence_score: confidence === 'high' ? 0.9 : 0.5, reason, evidence: [{ file: 'app/x.js', lines: '1', note: 'n' }] }
  worldMock(dir, [{ content: null, finishReason: 'tool_calls', usage: { cost: 0.0001 }, toolCalls: [{ id: 'd1', name: 'done', arguments: JSON.stringify(verdict) }] }])
})

Given('a mock model answering verdict {string} confidence {string} reason {string} with evidence file {string}', function (label, confidence, reason, evidenceFile) {
  const dir = workspace(this)
  const verdict = { label, confidence, confidence_score: confidence === 'high' ? 0.9 : 0.5, reason, evidence: [{ file: evidenceFile, lines: '1', note: 'n' }] }
  worldMock(dir, [{ content: null, finishReason: 'tool_calls', usage: { cost: 0.0001 }, toolCalls: [{ id: 'd1', name: 'done', arguments: JSON.stringify(verdict) }] }])
})

Given('a triage filter workspace with a config whose vanilla cwe list is {string}', function (cwes) {
  writeConfig(this, { enabled: true, model: 'z-ai/glm-5.3-flash', budgetUsd: 1, maxFindings: 300, vanillaCwes: cwes.split(',').map((c) => c.trim()) })
})

Given('a reviewdog log with a CWE-79 finding on {string} line {int} and a CWE-22 finding on {string} line {int}', function (fileA, lineA, fileB, lineB) {
  const dir = workspace(this)
  this.params.logPath = path.join(dir, 'opengrep.log')
  this.params.inputLog = [
    `E:${fileA}:${lineA} Unescaped value rendered into HTML<br><br>Source: brave/security-action<br><br>${META('CWE-79: Cross-site Scripting', 'javascript/xss/render')},null`,
    `E:${fileB}:${lineB} Path built from request input<br><br>Source: brave/security-action<br><br>${META('CWE-22: Path Traversal', 'javascript/path/traversal')},null`
  ]
  fs.writeFileSync(this.params.logPath, `${this.params.inputLog.join('\n')}\n`)
})

Given('a mock model whose first response is a done tool call verdict {string} confidence {string} reason {string} and second response is a plain verdict {string} confidence {string} reason {string}', function (labelA, confA, reasonA, labelB, confB, reasonB) {
  const dir = workspace(this)
  const verdict = (label, confidence, reason) => ({ label, confidence, confidence_score: confidence === 'high' ? 0.9 : 0.5, reason, evidence: [{ file: 'app/x.js', lines: '1', note: 'n' }] })
  worldMock(dir, [
    { content: null, finishReason: 'tool_calls', usage: { cost: 0.0001 }, toolCalls: [{ id: 'd1', name: 'done', arguments: JSON.stringify(verdict(labelA, confA, reasonA)) }] },
    { content: JSON.stringify(verdict(labelB, confB, reasonB)), finishReason: 'stop', usage: { cost: 0.0001 } }
  ])
})

Given('mock exec outputs {string}', function (output) {
  const dir = workspace(this)
  fs.writeFileSync(path.join(dir, 'mock-exec.json'), JSON.stringify([output]))
})

Given('a mock model answering verdict {string} confidence {string} reason {string} at cost {string} for the first item and verdict {string} confidence {string} reason {string} at cost {string} for the second', function (labelA, confA, reasonA, costA, labelB, confB, reasonB, costB) {
  const dir = workspace(this)
  const verdict = (label, confidence, reason) => ({ label, confidence, confidence_score: confidence === 'high' ? 0.9 : 0.5, reason, evidence: [{ file: 'app/x.js', lines: '1', note: 'n' }] })
  worldMock(dir, [
    { content: null, finishReason: 'tool_calls', usage: { cost: Number(costA) }, toolCalls: [{ id: 'd1', name: 'done', arguments: JSON.stringify(verdict(labelA, confA, reasonA)) }] },
    { content: null, finishReason: 'tool_calls', usage: { cost: Number(costB) }, toolCalls: [{ id: 'd2', name: 'done', arguments: JSON.stringify(verdict(labelB, confB, reasonB)) }] }
  ])
})

Given('a mock model whose first response calls exec and second response is a verdict {string} confidence {string} reason {string}', function (label, confidence, reason) {
  const dir = workspace(this)
  const verdict = { label, confidence, confidence_score: confidence === 'high' ? 0.9 : 0.5, reason, evidence: [{ file: 'app/x.js', lines: '1', note: 'n' }] }
  worldMock(dir, [
    { content: null, finishReason: 'tool_calls', usage: { cost: 0.0001 }, toolCalls: [{ id: 'e1', name: 'exec', arguments: JSON.stringify({ command: 'python3 -c "print(2+2)"' }) }] },
    { content: null, finishReason: 'tool_calls', usage: { cost: 0.0001 }, toolCalls: [{ id: 'd1', name: 'done', arguments: JSON.stringify(verdict) }] }
  ])
})

function worldMock (dir, responses) {
  fs.writeFileSync(path.join(dir, 'mock-chat.json'), JSON.stringify(responses))
}

Given('a mock chat fixture with an error response', function () {
  worldMock(workspace(this), [{ error: 'provider exploded' }])
})

Given('a workspace whose triage config is not valid JSON', function () {
  writeConfig(this, { enabled: true, model: 'z-ai/glm-5.3-flash', budgetUsd: 1, maxFindings: 300 })
  fs.writeFileSync(path.join(workspace(this), 'security-action', 'triage-config.json'), '{not json')
})

When('the triage filter runs for runner {string}', function (runner) {
  const dir = workspace(this)
  const args = [
    SCRIPT,
    '--runner', runner,
    '--log', this.params.logPath,
    '--config', path.join(dir, 'security-action', 'triage-config.json'),
    '--workspace', dir
  ]
  if (fs.existsSync(path.join(dir, 'mock-chat.json'))) args.push('--mock-chat', path.join(dir, 'mock-chat.json'))
  if (fs.existsSync(path.join(dir, 'mock-exec.json'))) args.push('--mock-exec', path.join(dir, 'mock-exec.json'))
  try {
    this.params.run = { stdout: execFileSync('node', args, { encoding: 'utf8', cwd: dir }), code: 0 }
  } catch (err) {
    this.params.run = { stdout: err.stdout ?? '', code: err.status ?? 1, stderr: err.stderr ?? '' }
  }
})

Then('the filter exit code is {int}', function (code) {
  assert.equal(this.params.run.code, code, `stderr: ${this.params.run.stderr}`)
})

Then('the filtered log equals the input log', function () {
  const after = fs.readFileSync(this.params.logPath, 'utf8')
  assert.deepEqual(after.split('\n').filter(Boolean), this.params.inputLog)
})

Then('the filtered log contains {string}', function (needle) {
  const after = fs.readFileSync(this.params.logPath, 'utf8')
  assert.ok(after.includes(needle), `expected ${needle} in log:\n${after}`)
})

Then('the filtered log does not contain {string}', function (needle) {
  const after = fs.readFileSync(this.params.logPath, 'utf8')
  assert.ok(!after.includes(needle), `expected ${needle} absent from log:\n${after}`)
})

Then('the filter summary reports {int} triaged', function (n) {
  const summary = JSON.parse(this.params.run.stdout)
  assert.equal(summary.triaged, n)
})

Then('the filter summary reports {int} untriaged', function (n) {
  const summary = JSON.parse(this.params.run.stdout)
  assert.equal(summary.untriaged, n)
})

Then('the filter summary reports {int} suppressed', function (n) {
  const summary = JSON.parse(this.params.run.stdout)
  assert.equal(summary.suppressed, n)
})

Then('the filter summary reports {int} annotated', function (n) {
  const summary = JSON.parse(this.params.run.stdout)
  assert.equal(summary.annotated, n)
})

Then('the filter summary reports {int} exec call(s)', function (n) {
  const summary = JSON.parse(this.params.run.stdout)
  assert.equal(summary.execCalls, n)
})

Then('the filter summary cost is {float} usd', function (expected) {
  const summary = JSON.parse(this.params.run.stdout)
  assert.ok(Math.abs(summary.cost - expected) < 1e-9, `expected cost ${expected}, got ${summary.cost}`)
})

Then('the filter summary cost is less than {float} usd', function (cap) {
  const summary = JSON.parse(this.params.run.stdout)
  assert.ok(summary.cost < cap, `expected cost below ${cap}, got ${summary.cost}`)
})

Then('the filter summary reports {int} agentic triaged and {int} vanilla triaged', function (agentic, vanilla) {
  const summary = JSON.parse(this.params.run.stdout)
  assert.equal(summary.agenticTriaged, agentic, `agenticTriaged: ${summary.agenticTriaged} !== ${agentic}`)
  assert.equal(summary.vanillaTriaged, vanilla, `vanillaTriaged: ${summary.vanillaTriaged} !== ${vanilla}`)
})

Given('the triage config budget is {float} usd', function (budget) {
  writeConfig(this, { enabled: true, model: 'z-ai/glm-5.3-flash', budgetUsd: budget, maxFindings: 300 })
})

Given('a triage spend file recording {float} usd already spent', function (spent) {
  const dir = workspace(this)
  fs.mkdirSync(path.join(dir, 'security-action'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'security-action', 'triage-spend.json'), JSON.stringify({ totalSpendUsd: spent }))
})

Then('the filter summary passthrough reason is {string}', function (reason) {
  const summary = JSON.parse(this.params.run.stdout)
  assert.equal(summary.passthrough, reason)
})

Then('the spend file still records {float} usd', function (expected) {
  const dir = workspace(this)
  const spend = JSON.parse(fs.readFileSync(path.join(dir, 'security-action', 'triage-spend.json'), 'utf8'))
  assert.ok(Math.abs(spend.totalSpendUsd - expected) < 1e-9, `expected spend ${expected}, got ${spend.totalSpendUsd}`)
})
