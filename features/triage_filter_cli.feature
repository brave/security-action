Feature: Triage filter CLI
  As the security action maintainer
  I want a fail-open command that applies triage verdicts to a reviewdog log
  So reviewdog never posts suppressed findings and the pipeline never breaks

  Scenario: Disabled config passes the log through untouched
    Given a triage filter workspace with a disabled config
    And a reviewdog log for runner "opengrep"
    When the triage filter runs for runner "opengrep"
    Then the filter exit code is 0
    And the filtered log equals the input log
    And the filter summary reports 0 triaged

  Scenario: A budget spent by prior runners skips the LLM runs
    Given a triage filter workspace with an enabled config
    And the triage config budget is 0.1 usd
    And a triage spend file recording 0.5 usd already spent
    And a reviewdog log for runner "opengrep"
    When the triage filter runs for runner "opengrep"
    Then the filter exit code is 0
    And the filter summary reports 0 triaged
    And the filter summary passthrough reason is "budget exhausted by prior runners"
    And the spend file still records 0.5 usd
    And the filtered log equals the input log

  Scenario: The summary cost reports only this runner's spend
    Given a triage filter workspace with an enabled config
    And the triage config budget is 1 usd
    And a triage spend file recording 0.5 usd already spent
    And a reviewdog log for runner "opengrep"
    And a mock model answering verdict "FP" confidence "high" reason "constant" at cost "0.0001" for the first item and verdict "TP" confidence "high" reason "real" at cost "0.0001" for the second
    When the triage filter runs for runner "opengrep"
    Then the filter exit code is 0
    And the filter summary cost is less than 0.01 usd

  Scenario: High-confidence injection false positive is suppressed
    Given a triage filter workspace with an enabled config
    And a reviewdog log line for "app/render.js" line 42 with cwe "79" and rule "javascript/xss/render"
    And the mock model answers verdict "FP" confidence "high" reason "constant folded safe"
    When the triage filter runs for runner "opengrep"
    Then the filter exit code is 0
    And the filtered log does not contain "app/render.js:42"
    And the filter summary reports 1 suppressed

  Scenario: Other findings carry a triage note
    Given a triage filter workspace with an enabled config
    And a reviewdog log line for "app/db.js" line 7 with cwe "89" and rule "javascript/sqli/query"
    And the mock model answers verdict "TP" confidence "high" reason "user input reaches sink"
    When the triage filter runs for runner "opengrep"
    Then the filter exit code is 0
    And the filtered log contains "app/db.js:7"
    And the filtered log contains "🤖 triage"

  Scenario: Finding without cwe metadata is annotated, never suppressed
    Given a triage filter workspace with an enabled config
    And a reviewdog log line without metadata for "app/render.js" line 42
    And the mock model answers verdict "FP" confidence "high" reason "output is escaped"
    When the triage filter runs for runner "npm-audit"
    Then the filter exit code is 0
    And the filtered log contains "app/render.js:42"
    And the filtered log contains "🤖 triage"
    And the filtered log contains "(z-ai/glm-5.3-flash)"
    And the filter summary reports 0 suppressed

  Scenario: Dependency-advisory runners never suppress findings
    Given a triage filter workspace with an enabled config
    And a reviewdog log line for "package-lock.json" line 5 with cwe "79" and rule "npm-audit/prototype-pollution"
    And the mock model answers verdict "FP" confidence "high" reason "safe usage"
    When the triage filter runs for runner "npm-audit"
    Then the filter exit code is 0
    And the filtered log contains "package-lock.json:5"
    And the filtered log contains "🤖 triage"
    And the filter summary reports 0 suppressed

  Scenario: Evidence pointing at a missing file is never suppressed
    Given a triage filter workspace with an enabled config
    And a reviewdog log line for "app/render.js" line 42 with cwe "79" and rule "javascript/xss/render"
    And a mock model answering verdict "FP" confidence "high" reason "made up" with evidence file "app/ghost.js"
    When the triage filter runs for runner "opengrep"
    Then the filter exit code is 0
    And the filtered log contains "app/render.js:42"
    And the filter summary reports 0 suppressed
    And the filter summary reports 1 annotated

  Scenario: Findings on vanilla-cwe list run vanilla, others use tools
    Given a triage filter workspace with a config whose vanilla cwe list is "22"
    And a reviewdog log with a CWE-79 finding on "app/render.js" line 42 and a CWE-22 finding on "app/legacy.js" line 7
    And a mock model whose first response is a done tool call verdict "FP" confidence "high" reason "escaped" and second response is a plain verdict "TP" confidence "high" reason "reachable sink"
    When the triage filter runs for runner "opengrep"
    Then the filter exit code is 0
    And the filter summary reports 2 triaged
    And the filtered log does not contain "app/render.js:42"
    And the filtered log contains "app/legacy.js:7"
    And the filter summary cost is 0.0002 usd
    And the filter summary reports 1 agentic triaged and 1 vanilla triaged

  Scenario: Non-finding lines are never triaged
    Given a triage filter workspace with an enabled config
    And a reviewdog log with a finding line and a non-finding line
    And the mock model answers verdict "FP" confidence "high" reason "constant folded safe"
    When the triage filter runs for runner "opengrep"
    Then the filter exit code is 0
    And the filter summary reports 1 triaged
    And the filtered log contains "reviewdog: 1 findings found"
    And the filtered log does not contain "app/render.js:42"

  Scenario: Findings beyond the cap are reported as untriaged
    Given a triage filter workspace with an enabled config
    And the triage config max findings is 1
    And a reviewdog log line without metadata for "app/render.js" line 42
    And a reviewdog log line without metadata for "app/other.js" line 7
    And the mock model answers verdict "FP" confidence "high" reason "clearly safe"
    When the triage filter runs for runner "opengrep"
    Then the filter exit code is 0
    And the filter summary reports 1 untriaged
    And the filtered log contains "app/other.js:7"

  Scenario: A provider failure never suppresses findings
    Given a triage filter workspace with an enabled config
    And a reviewdog log for runner "opengrep"
    And a mock chat fixture with an error response
    When the triage filter runs for runner "opengrep"
    Then the filter exit code is 0
    And the filter summary reports 0 suppressed
    And the filtered log contains "app/render.js:42"

  Scenario: A malformed config file fails open and leaves the log untouched
    Given a workspace whose triage config is not valid JSON
    And a reviewdog log for runner "opengrep"
    When the triage filter runs for runner "opengrep"
    Then the filter exit code is 0
    And the filtered log equals the input log

  Scenario: Findings outside the repo are passed through untriaged
    Given a triage filter workspace with an enabled config
    And a reviewdog log line without metadata for "app/render.js" line 42
    And a reviewdog log line without metadata for "/runners/sveltegrep-scan.W1/inline.extractedscript.js" line 3
    And the mock model answers verdict "FP" confidence "high" reason "clearly safe"
    When the triage filter runs for runner "opengrep"
    Then the filter exit code is 0
    And the filter summary reports 1 triaged
    And the filter summary reports 1 untriaged

  Scenario: Findings only outside the repo are passed through untriaged
    Given a triage filter workspace with an enabled config
    And a reviewdog log line without metadata for "/runners/sveltegrep-scan.W1/inline.extractedscript.js" line 3
    When the triage filter runs for runner "sveltegrep"
    Then the filter exit code is 0
    And the filter summary reports 0 triaged
    And the filter summary reports 1 untriaged
    And the filter summary passthrough reason is "findings outside the repo"

  Scenario: The spend ledger accumulates across items as they complete
    Given a triage filter workspace with an enabled config
    And a reviewdog log line without metadata for "app/render.js" line 42
    And a reviewdog log line without metadata for "app/other.js" line 7
    And a mock model answering verdict "FP" confidence "high" reason "a" at cost "0.0001" for the first item and verdict "TP" confidence "high" reason "b" at cost "0.0002" for the second
    When the triage filter runs for runner "opengrep"
    Then the filter exit code is 0
    And the spend file still records 0.0003 usd

  Scenario: The exec tool output feeds the agent verdict
    Given a triage filter workspace with an enabled config
    And a reviewdog log line without metadata for "app/render.js" line 42
    And mock exec outputs "constant folded: 2+2 = 4"
    And a mock model whose first response calls exec and second response is a verdict "FP" confidence "high" reason "constant folded: 2+2 = 4"
    When the triage filter runs for runner "opengrep"
    Then the filter exit code is 0
    And the filter summary reports 1 exec call
    And the filtered log contains "constant folded: 2+2 = 4"
    And the filter summary reports 0 suppressed
