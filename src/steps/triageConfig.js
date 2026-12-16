import fs from 'node:fs'

/**
 * Write the triage filter config consumed by assets/reviewdog/triage-filter.sh.
 * The filter runs inside reviewdog.sh between the local scan and posting,
 * so options flow through a file rather than the action scope.
 *
 * enabled defaults to false — the triage stage is opt-in per repository.
 * The API key is intentionally NOT written to disk: the filter reads
 * process.env.OPENROUTER_API_KEY (scoped by action.cjs to the reviewdog
 * invocation env).
 */
export function writeTriageConfig ({ captureDir, options }) {
  fs.mkdirSync(captureDir, { recursive: true })
  const config = {
    enabled: options.triage_enabled === true,
    model: options.triage_model || 'z-ai/glm-5.3-flash',
    budgetUsd: Number(options.triage_budget_usd) || 1,
    maxFindings: Number(options.triage_max_findings) || 300,
    vanillaCwes: options.triage_vanilla_cwes
      ? String(options.triage_vanilla_cwes).split(',').map((c) => c.trim()).filter(Boolean)
      : []
  }
  fs.writeFileSync(`${captureDir}/triage-config.json`, JSON.stringify(config))
  return config
}

/**
 * Read the per-runner triage summaries written by triage-filter.sh and
 * aggregate them into a Slack-ready one-liner. Empty string when the
 * triage stage did not run or triaged nothing.
 */
export function readTriageSummaries ({ captureDir, runners }) {
  const summaries = []
  if (runners) {
    for (const runner of runners) {
      try {
        summaries.push(JSON.parse(fs.readFileSync(`${captureDir}/${runner}-triage-summary.json`, 'utf8')))
      } catch {
        // runner without a triage summary (not run, disabled, or fail-open)
      }
    }
  } else {
    for (const name of fs.readdirSync(captureDir).filter((n) => n.endsWith('-triage-summary.json')).sort()) {
      try {
        summaries.push(JSON.parse(fs.readFileSync(`${captureDir}/${name}`, 'utf8')))
      } catch {
        // unreadable summary — skip it, the runner fails open
      }
    }
  }
  const suppressed = summaries.reduce((acc, s) => acc + (s.suppressed ?? 0), 0)
  const annotated = summaries.reduce((acc, s) => acc + (s.annotated ?? 0), 0)
  const cost = summaries.reduce((acc, s) => acc + (s.cost ?? 0), 0)
  const suppressedFindings = summaries.flatMap((s) => s.suppressedFindings ?? [])
  if (suppressed + annotated === 0) return { line: '', suppressed: 0, annotated: 0, cost: 0, suppressedFindings: [] }
  const shown = suppressedFindings.slice(0, 5).map((f) => `${f} ← suppressed`)
  const extra = suppressedFindings.length > 5 ? ` (+${suppressedFindings.length - 5} more)` : ''
  return {
    line: `\n🤖 FP triage: ${suppressed} suppressed, ${annotated} annotated (LLM cost $${cost.toFixed(2)})${shown.length ? `\n${shown.join('\n')}${extra}` : ''}`,
    suppressed,
    annotated,
    cost,
    suppressedFindings
  }
}
