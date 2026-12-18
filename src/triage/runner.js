import fs from 'node:fs'
import { formatTask } from './task.js'
import { runAgent } from './harness/agent.js'
import { createToolRegistry } from './harness/tools.js'
import { createPathGuard } from './contain.js'
import { parseVerdict, unknownVerdict } from './verdict.js'

/**
 * Execute a benchmark queue against one model, either agentic (multi-turn
 * tool-calling) or vanilla (single direct call), and collect labeled result
 * rows. Results are appended to outPath as JSONL (one per queue item, in
 * queue order) so partial progress survives interruption.
 *
 * makeFsi(repoRoot) -> { readFileSync, readdirSync } for the tool registry.
 * In production this wraps node:fs; tests inject fakes.
 * makeReach(item) -> reach tool run fn, bound per queue item (repo roots
 * differ per case); when omitted the reach tool is fail-closed.
 */
export async function runBenchmark ({
  queue,
  chat,
  model,
  mode = 'agentic',
  maxTurns = 16,
  budgetUsd = Infinity,
  initialSpendUsd = 0,
  makeFsi = null,
  makeReach = null,
  makeExec = null,
  websearch = null,
  agent = 'swe-agent',
  outPath = null,
  onResult = null,
  timeoutPerCaseMs = 0,
  totalTimeoutMs = 0
}) {
  let spend = initialSpendUsd
  const results = []
  const deadlineAt = totalTimeoutMs > 0 ? Date.now() + totalTimeoutMs : null

  for (const item of queue.items) {
    const fsi = makeFsi ? makeFsi(item.repoRoot) : null
    const remainingMs = deadlineAt ? Math.max(0, deadlineAt - Date.now()) : Infinity
    const caseCapMs = timeoutPerCaseMs > 0
      ? Math.min(timeoutPerCaseMs, remainingMs)
      : (Number.isFinite(remainingMs) ? remainingMs : 0)

    let outcome
    if (deadlineAt && caseCapMs < 1) {
      outcome = {
        verdict: unknownVerdict({ caseId: item.caseId, agent, reason: 'wall-clock budget reached before this item' }),
        stopped: 'wall-clock',
        turns: 0,
        toolCalls: 0,
        usage: { promptTokens: 0, completionTokens: 0, cost: 0 }
      }
    } else if (spend >= budgetUsd) {
      outcome = {
        verdict: unknownVerdict({ caseId: item.caseId, agent, reason: 'budget exhausted: session budget reached before this item' }),
        stopped: 'budget',
        turns: 0,
        toolCalls: 0,
        usage: { promptTokens: 0, completionTokens: 0, cost: 0 }
      }
    } else {
      const signal = caseCapMs > 0 ? AbortSignal.timeout(caseCapMs) : null
      if (mode === 'vanilla') {
        outcome = await runVanilla({ chat, model, item, agent, caseId: item.caseId, fsi, signal })
      } else {
        const reach = makeReach ? makeReach(item) : null
        const exec = makeExec ? makeExec(item) : null
        const tools = createToolRegistry({ root: item.repoRoot, fsi, reach, exec, search: websearch })
        // caseJson.file comes from the scan log (untrusted): keep the task's
        // primary file read inside the same path guard as the tools.
        const guard = createPathGuard({ root: item.repoRoot, fsi })
        const task = formatTask({
          caseJson: item.caseJson,
          repoRoot: item.repoRoot,
          readFile: (p) => {
            const rel = p.startsWith(`${item.repoRoot}/`) ? p.slice(item.repoRoot.length + 1) : p
            return fsi.readFileSync(guard.join(guard.assertContained(rel)))
          },
          agent,
          tools
        })
        outcome = await runAgent({
          chat, model, task, caseId: item.caseId, agent, tools, maxTurns, signal
        })
      }
    }

    spend += outcome.usage?.cost ?? 0
    const row = {
      caseId: item.caseId,
      dataset: item.dataset,
      label: item.label,
      route: mode,
      cwe: item.cwe,
      verdict: outcome.verdict,
      stopped: outcome.stopped,
      turns: outcome.turns,
      toolCalls: outcome.toolCalls,
      usage: outcome.usage
    }
    results.push(row)
    if (onResult) onResult(row)
    if (outPath) fs.appendFileSync(outPath, `${JSON.stringify(row)}\n`)
  }

  return { results, totalSpendUsd: spend }
}

async function runVanilla ({ chat, model, item, agent, caseId, fsi, signal }) {
  // Vanilla still goes through the path guard: a committed symlink could
  // otherwise point outside the repo (env vars, credentials).
  const guard = createPathGuard({ root: item.repoRoot, fsi })
  const task = formatTask({
    caseJson: item.caseJson,
    repoRoot: item.repoRoot,
    readFile: (p) => {
      const rel = p.startsWith(`${item.repoRoot}/`) ? p.slice(item.repoRoot.length + 1) : p
      return fsi.readFileSync(guard.join(guard.assertContained(rel)))
    },
    agent: 'llm'
  })
  const usage = { promptTokens: 0, completionTokens: 0, cost: 0 }
  try {
    const res = await chat({ model, messages: [{ role: 'user', content: task }], signal })
    usage.promptTokens = res.usage?.prompt_tokens ?? res.usage?.promptTokens ?? 0
    usage.completionTokens = res.usage?.completion_tokens ?? res.usage?.completionTokens ?? 0
    usage.cost = res.usage?.cost ?? res.usage?.costUsd ?? 0
    const parsed = parseVerdict(res.content, { caseId, agent })
    if (parsed.ok) return { verdict: parsed.verdict, stopped: 'done', turns: 1, toolCalls: 0, usage }
    return {
      verdict: unknownVerdict({ caseId, agent, reason: `invalid verdict: ${parsed.error}` }),
      stopped: 'error',
      turns: 1,
      toolCalls: 0,
      usage
    }
  } catch (err) {
    return {
      verdict: unknownVerdict({ caseId, agent, reason: `agent error: ${err.message}` }),
      stopped: 'error',
      turns: 0,
      toolCalls: 0,
      usage
    }
  }
}
