Feature: Triage log filter
  As the security action maintainer
  I want reviewdog log lines filtered by triage verdicts before posting
  So suppressed false positives never become PR comments and others carry an annotation

  Background:
    Given a triage row for "app/render.js" line 42 with verdict "FP" confidence "high" reason "constant folded safe"
    And a triage row for "app/db.js" line 7 with verdict "TP" confidence "high" reason "user input reaches sink"
    And a reviewdog log with 3 lines

  Scenario: Suppressed findings are dropped from the log
    When the log is filtered by triage verdicts
    Then the filtered log has 2 lines
    And the log line for "app/render.js" line 42 is gone
    And the suppressed count is 1

  Scenario: Annotated findings carry a triage note
    When the log is filtered by triage verdicts
    Then the log line for "app/db.js" line 7 contains "🤖 triage"
    And the log line for "app/db.js" line 7 contains "TP/high"
    And the log line for "app/db.js" line 7 contains "user input reaches sink"
    And the annotated count is 1

  Scenario: Untouched findings pass through unchanged
    When the log is filtered by triage verdicts
    Then the log line for "app/keep.js" line 3 is unchanged

  Scenario: Mixed suppress and annotate rewrites one log correctly
    When the log is filtered by triage verdicts
    Then the filtered log is exactly:
      """
      E:app/db.js:7 SQL query built from string concatenation<br>Source: brave/security-action<br>🤖 triage (glm-5.3-flash): TP/high — user input reaches sink
      W:app/keep.js:3 Some other warning<br>Source: brave/security-action
      """
    And the suppressed count is 1
    And the annotated count is 1

  Scenario: Token shapes in the model reason are redacted
    Given a triage row for "app/tok.js" line 3 with message "secret scan" verdict "TP" confidence "high" reason "token ghp_1234567890abcdef123 and github_pat_ABCDEFGHIJKLMNOPQRSTUVWX leaked"
    And a reviewdog log line "E:app/tok.js:3 secret scan<br><br>Source: brave/security-action<br><br><!-- Category: security, CWE: CWE-79, Rule: x -->,null"
    When the log is filtered by triage verdicts
    Then the triage note does not contain "ghp_1234567890abcdef123"
    And the triage note contains "[redacted]"

  Scenario: Authorization headers in the model reason are redacted
    Given a triage row for "app/auth.js" line 3 with verdict "TP" confidence "high" reason "header Authorization: basic eW91cnRva2VuMTIzNDU2Nzg="
    And a reviewdog log line "E:app/auth.js:3 reflected value<br><br>Source: brave/security-action<br><br><!-- Category: security, CWE: CWE-79, Rule: x -->,null"
    When the log is filtered by triage verdicts
    Then the triage note does not contain "eW91cnRva2Vu"
    And the triage note contains "[redacted]"

  Scenario: Model reason cannot autolink URLs or issue refs
    Given a triage row for "app/link.js" line 3 with verdict "TP" confidence "high" reason "see https://evil.example/x, issue #123 and brave/foo#456"
    And a reviewdog log line "E:app/link.js:3 reflected value<br><br>Source: brave/security-action<br><br><!-- Category: security, CWE: CWE-79, Rule: x -->,null"
    When the log is filtered by triage verdicts
    Then the triage note contains "evil.example"
    And the triage note does not contain "://"
    And the triage note does not contain "#123"

  Scenario: The note lands before the assignee suffix
    Given a triage row for "app/assign.js" line 3 with verdict "TP" confidence "high" reason "annotated finding"
    And a reviewdog log line "E:app/assign.js:3 reflected value<br><br>Source: brave/security-action<br><br><!-- Category: security, CWE: CWE-79, Rule: x -->,@alice @bob"
    When the log is filtered by triage verdicts
    Then the log line for "app/assign.js" line 3 contains "annotated finding,@alice @bob"

  Scenario: A suppression never drops a co-located keep
    Given a triage row for "app/render.js" line 42 with verdict "TP" confidence "high" reason "input is escaped upstream"
    And a reviewdog log with 3 lines
    When the log is filtered by triage verdicts
    Then the log line for "app/render.js" line 42 contains "🤖 triage"
    And the log line for "app/render.js" line 42 contains "TP/high"
    And the filtered log has 3 lines
    And the suppressed count is 0
    And the annotated count is 2

  Scenario: An untriaged finding on the same location is not hijacked by a triaged row
    Given a triage row for "app/dup.js" line 9 with message "Unescaped value" verdict "FP" confidence "high" reason "safe"
    And a reviewdog log with two findings on "app/dup.js" line 9: "Unescaped value" and "Different rule hit"
    When the log is filtered by triage verdicts
    Then the "Unescaped value" finding is dropped
    And the "Different rule hit" finding is unchanged
    And the suppressed locations are "app/dup.js:9"

  Scenario: Log lines without a match are kept
    Given a reviewdog log with a malformed line
    When the log is filtered by triage verdicts
    Then the filtered log has 2 lines
    And the log line "this line is not a reviewdog finding at all" is kept

  Scenario: Annotation is truncated to 200 characters
    Given a triage row for "app/long.js" line 9 with verdict "UNKNOWN" confidence "low" reason "r" repeated 100 times
    And a reviewdog log with a line for "app/long.js" line 9
    When the log is filtered by triage verdicts
    Then the log line for "app/long.js" line 9 is at most 300 characters

  Scenario: Model reason cannot inject a markdown link
    Given a triage row for "app/link.js" line 3 with verdict "TP" confidence "high" reason "see [docs](http://evil.example)"
    And a reviewdog log with a line for "app/link.js" line 3
    When the log is filtered by triage verdicts
    Then the triage note does not contain "]("

  Scenario: Model reason text cannot break the log line or the markup
    Given a triage row with a multiline reason for "app/evil.js" line 5:
      """
      line one
      line two --> injected
      """
    And a reviewdog log with a line for "app/evil.js" line 5
    When the log is filtered by triage verdicts
    Then the filtered log has 1 lines
    And the log line for "app/evil.js" line 5 contains "line one line two -- &gt; injected"

  Scenario: Model reason cannot inject markup or mentions
    Given a triage row with a multiline reason for "app/evil.js" line 5:
      """
      <a href="evil">tag</a> ping @user #123
      """
    And a reviewdog log with a line for "app/evil.js" line 5
    When the log is filtered by triage verdicts
    Then the triage note does not contain "<a"
    And the triage note does not contain "@user"
    And the triage note contains "&lt;a"
    And the triage note contains "@​user"

  Scenario: Identical duplicate findings pair one row per line
    Given a triage row for "app/dup.js" line 9 with message "Bad eval" verdict "FP" confidence "high" reason "drop me"
    And a triage row for "app/dup.js" line 9 with message "Bad eval" verdict "TP" confidence "high" reason "keep me"
    And a reviewdog log with two identical findings on "app/dup.js" line 9
    When the log is filtered by triage verdicts
    Then the filtered log has 1 lines
    And the suppressed count is 1
    And the annotated count is 1
    And the triage note contains "TP/high — keep me"
    And the triage note does not contain "drop me"
