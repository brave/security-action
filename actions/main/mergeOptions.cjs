'use strict'
// Pure merge of action defaults with repo config, repo properties and
// workflow inputs. Kept requireable so BDD can pin the SECURITY BEHAVIOR:
// PR-authored repo config (.github/security-action.json) must never enable
// or re-price triage, nor redirect the LLM gateway — only maintainer-
// controlled repo properties and workflow inputs may.
const TRIAGE_KEYS = ['triage_enabled', 'triage_model', 'triage_budget_usd', 'triage_max_findings', 'triage_vanilla_cwes']
const GATEWAY_KEYS = ['openai_base_url', 'openai_api_key']

module.exports = function buildOptions ({ config, properties, inputs, assignees = [], hotwords = [] }) {
  // PR-authored repo config must never enable or re-price triage: a PR can
  // edit .github/security-action.json on its own head. Delete before the
  // merge so defaults/properties/inputs are unaffected. Copy first: the
  // caller's object must not be mutated, and getConfig can return null.
  config = { ...(config ?? {}) }
  for (const key of TRIAGE_KEYS) delete config[key]

  // GitHub passes unset workflow inputs as empty strings, which would clobber
  // the defaults below; empty means "not set".
  properties = { ...(properties ?? {}) }
  inputs = { ...(inputs ?? {}) }
  for (const src of [properties, inputs]) {
    for (const key of Object.keys(src)) {
      if (src[key] === '') delete src[key]
    }
  }

  const options = Object.assign({
    enabled: 'true',
    baseline_scan_only: 'true',
    assignees,
    hotwords,
    hotwords_enabled: 'false',
    codeowners_min_files: '50',
    codeowners_mode: 'groups',
    modelscan_enabled: 'all',
    triage_enabled: 'false',
    triage_model: 'z-ai/glm-5.3-flash',
    triage_budget_usd: '1.00',
    triage_max_findings: '300',
    triage_vanilla_cwes: '328,501'
  }, config, properties, inputs)

  // PR-authored repo config must never redirect the LLM gateway: only
  // workflow inputs and repo properties (maintainer-controlled) may set these.
  for (const key of GATEWAY_KEYS) {
    if (inputs[key] === undefined && properties[key] === undefined) delete options[key]
  }
  return options
}
