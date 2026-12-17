#!/usr/bin/env node
/**
 * Triage filter: applies agentic FP-triage verdicts to a reviewdog log
 * before the findings are posted to the PR.
 *
 * Findings are parsed straight from the log lines (each finding carries
 * its CWE and rule id inside the Category comment the runner template
 * embeds), so no side-channel capture file is needed and every runner
 * flows through the same pipeline.
 *
 * Fail-open by design: any error (disabled config, model failure, budget
 * exhaustion) leaves the log untouched and exits 0 so the scan pipeline
 * is never broken by the triage stage.
 *
 * Usage:
 *   node scripts/triage-filter.mjs --runner opengrep \
 *     --log opengrep.log \
 *     --config "$RUNNER_TEMP/security-action/triage-config.json" \
 *     [--workspace /tmp/ws] [--mock-chat /tmp/ws/mock-chat.json] [--out opengrep.log]
 *
 * Config: { enabled, model, budgetUsd, maxFindings, allowCwes?, vanillaCwes? }
 *     vanillaCwes: findings whose CWE is listed run vanilla (single call);
 *     everything else runs agentic with tools. Absent/empty = all agentic.
 * Summary JSON on stdout: { triaged, suppressed, annotated, cost, model }
 */
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { logLinesToQueue } from '../src/triage/findingsQueue.js'
import { policyDecision, DEFAULT_SUPPRESS_CWES } from '../src/triage/policy.js'
import { applyTriageToLog } from '../src/triage/logFilter.js'
import { runBenchmark } from '../src/triage/runner.js'

function parseArgs (argv) {
  const args = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const key = a.slice(2)
      args[key] = argv[i + 1]
      i++
    }
  }
  return args
}

function passthrough ({ logPath, outPath, reason }) {
  if (outPath !== logPath && fs.existsSync(logPath)) fs.copyFileSync(logPath, outPath)
  process.stdout.write(JSON.stringify({ triaged: 0, suppressed: 0, annotated: 0, cost: 0, model: null, passthrough: reason }))
}

async function main () {
  const args = parseArgs(process.argv.slice(2))
  const workspace = args.workspace ?? process.cwd()
  const outPath = args.out ?? args.log
  const logPath = args.log

  let config
  try {
    config = JSON.parse(fs.readFileSync(args.config, 'utf8'))
  } catch {
    return passthrough({ logPath, outPath, reason: 'no config' })
  }
  if (!config?.enabled) return passthrough({ logPath, outPath, reason: 'disabled' })

  const logLines = fs.readFileSync(logPath, 'utf8').split('\n').filter((l) => l !== '')
  const { items } = logLinesToQueue(logLines, { repoRoot: workspace, runner: args.runner ?? 'opengrep' })
  const capped = items.slice(0, config.maxFindings ?? 300)
  if (capped.length === 0) return passthrough({ logPath, outPath, reason: 'no findings' })

  let chat
  if (args['mock-chat']) {
    const responses = JSON.parse(fs.readFileSync(args['mock-chat'], 'utf8'))
    let i = 0
    chat = async () => {
      const res = responses[i++ % responses.length]
      if (res.label) {
        // bare verdict fixture: wrap as a done tool call the agent loop accepts
        return {
          content: null,
          finishReason: 'tool_calls',
          usage: { prompt_tokens: 10, completion_tokens: 10, cost: 0 },
          toolCalls: [{ id: `mock${i}`, name: 'done', arguments: JSON.stringify(res) }]
        }
      }
      return res
    }
  } else {
    const { createOpenRouterClient } = await import('../src/openrouterClient.js')
    const apiKey = config.apiKey ?? process.env.OPENROUTER_API_KEY
    if (!apiKey) return passthrough({ logPath, outPath, reason: 'no api key' })
    const client = createOpenRouterClient({ apiKey, budgetUsd: config.budgetUsd ?? 1, baseUrl: process.env.OPENROUTER_BASE_URL || undefined })
    chat = ({ model, messages, tools, signal }) => client.chat({ model, messages, tools, signal, maxTokens: 8192, reasoning: { effort: 'low' } })
  }

  const makeFsi = (repoRoot) => ({
    readFileSync: (p) => fs.readFileSync(p, 'utf8'),
    readdirSync: (d) => fs.readdirSync(d),
    realpathSync: (p) => fs.realpathSync(p)
  })

  let exec = null
  let execCalls = 0
  let scratchDir = null
  if (args['mock-exec']) {
    const outputs = JSON.parse(fs.readFileSync(args['mock-exec'], 'utf8'))
    let j = 0
    exec = async () => outputs[j++ % outputs.length]
  } else {
    const { createExecTool } = await import('../src/triage/execTool.js')
    const actionPath = path.resolve(new URL('.', import.meta.url).pathname, '..')
    scratchDir = fs.mkdtempSync(path.join(tmpdir(), 'triage-exec-'))
    exec = createExecTool({
      repoRoot: workspace,
      actionPath,
      scratchDir,
      timeoutMs: 30000
    })
  }
  if (exec) {
    const realExec = exec
    exec = async (cmd) => {
      execCalls++
      return realExec(cmd)
    }
  }

  const vanillaCwes = new Set((config.vanillaCwes ?? []).map(String))
  const withTools = []
  const withoutTools = []
  for (const it of capped) {
    (it.cwe !== null && vanillaCwes.has(String(it.cwe)) ? withoutTools : withTools).push(it)
  }

  let { results, totalSpendUsd } = await runBenchmark({
    queue: { items: withTools },
    chat,
    model: config.model,
    mode: 'agentic',
    maxTurns: 16,
    budgetUsd: config.budgetUsd ?? 1,
    timeoutPerCaseMs: 5 * 60 * 1000,
    totalTimeoutMs: 20 * 60 * 1000,
    makeFsi,
    makeExec: () => exec,
    agent: 'swe-agent'
  })
  if (withoutTools.length > 0) {
    const plain = await runBenchmark({
      queue: { items: withoutTools },
      chat,
      model: config.model,
      mode: 'vanilla',
      budgetUsd: config.budgetUsd ?? 1,
      timeoutPerCaseMs: 5 * 60 * 1000,
      totalTimeoutMs: 20 * 60 * 1000,
      initialSpendUsd: totalSpendUsd,
      makeFsi,
      agent: 'llm'
    })
    results.push(...plain.results)
    totalSpendUsd = plain.totalSpendUsd
  }

  const byId = new Map(capped.map((i) => [i.caseId, i]))
  const rows = results.map((r) => {
    const item = byId.get(r.caseId)
    const rule = item?.caseJson?.tool?.[0]
    const message = item?.caseJson?.raw_output?.[rule]?.[0]?.message
    return { ...r, file: item?.file, line: item?.line, message, decision: policyDecision(r.verdict, { cwe: r.cwe, allowCwes: config.allowCwes ?? DEFAULT_SUPPRESS_CWES }) }
  })
  const filtered = applyTriageToLog(fs.readFileSync(logPath, 'utf8').split('\n').filter((l) => l !== ''), rows)
  // Atomic replace: a crash mid-write must not truncate the reviewdog log
  // (the filter is fail-open, so the unfiltered original must survive).
  const tmpPath = `${outPath}.tmp`
  fs.writeFileSync(tmpPath, `${filtered.lines.join('\n')}\n`)
  fs.renameSync(tmpPath, outPath)

  if (scratchDir) {
    try { fs.rmSync(scratchDir, { recursive: true, force: true }) } catch {}
  }

  const suppressed = filtered.suppressedCount
  process.stdout.write(JSON.stringify({
    triaged: rows.length,
    suppressed,
    annotated: filtered.annotatedCount,
    cost: totalSpendUsd,
    model: config.model,
    execCalls,
    suppressedFindings: filtered.suppressedLocations.slice(0, 20)
  }))
}

main().catch((err) => {
  process.stderr.write(`triage-filter: fail-open (${err.message})\n`)
  const args = parseArgs(process.argv.slice(2))
  try {
    passthrough({ logPath: args.log, outPath: args.out ?? args.log, reason: `error: ${err.message}` })
  } catch {
    // last resort: leave the log as-is
  }
  process.exit(0)
})
