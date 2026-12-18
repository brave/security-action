/**
 * Suppression policy gate.
 *
 * The paper's TP-retention analysis shows flash-tier agents almost never
 * misclassify injection-family findings as false positives (TP-retention:
 * CWE-78 2.4%, CWE-89 1.1%, CWE-79 0.4%), while policy/crypto families
 * suffer catastrophic suppression (CWE-327 77%, CWE-328 84.5%, CWE-501
 * 77%). Suppression is therefore gated to the injection allowlist AND
 * high-confidence verdicts AND non-empty evidence. Findings without CWE
 * metadata never qualify for suppression (unknown risk class → annotate
 * for human review; e.g. npm-audit lines often carry an empty CWE, and a
 * dependency advisory must never be hidden by an LLM verdict).
 */
export const DEFAULT_SUPPRESS_CWES = ['78', '79', '89']

// Dependency advisories are suppressed by upgrading packages, not by code
// inspection; an LLM "FP" on a CVE entry would hide real risk, so these
// runners only ever annotate.
export const NO_SUPPRESS_RUNNERS = new Set(['npm-audit', 'pip-audit'])

export function policyDecision (verdict, { cwe = null, allowCwes, runner } = {}) {
  const allow = Array.isArray(allowCwes) ? allowCwes : DEFAULT_SUPPRESS_CWES
  if (
    verdict?.label === 'FP' &&
    verdict.confidence === 'high' &&
    Array.isArray(verdict.evidence) &&
    verdict.evidence.length > 0 &&
    !NO_SUPPRESS_RUNNERS.has(runner) &&
    (cwe !== null && allow.includes(String(cwe)))
  ) return 'suppress'
  if (verdict?.label === 'TP') return 'keep'
  return 'annotate'
}
