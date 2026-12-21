Feature: Dependabot nudge
  The nudge tool scans org repositories for open Dependabot alerts,
  builds per-repo messages for the Slack threads and optionally
  assigns the repo maintainers to each alert.

  Background:
    Given the org "brave"

  Scenario: Repositories without alerts produce no messages
    Given the repository "brave/foo"
    When running the dependabot nudge
    Then the result is an empty message list

  Scenario: A repository with alerts produces one message
    Given the repository "brave/foo"
    And repo "foo" has 2 alerts
    When running the dependabot nudge
    Then the result has 1 message
    And the message for "foo" totals 2 alerts with 0 critical
    And the message for "foo" contains "pkg-1"
    And the message for "foo" contains "Handle this alert at"
    And the message for "foo" has cc line "cc @yan - *No maintainers listed for the given vulnerabilities, consider migrating and archiving this repository*"

  Scenario: Critical alerts are counted
    Given the repository "brave/foo"
    And repo "foo" has an alert with severity "critical"
    And repo "foo" has an alert with severity "high"
    When running the dependabot nudge
    Then the message for "foo" totals 2 alerts with 1 critical

  Scenario: Archived and disabled repositories are skipped
    Given the repository "brave/foo"
    And the archived repository "brave/bar"
    And the disabled repository "brave/baz"
    And repo "bar" has 1 alert
    And repo "baz" has 1 alert
    When running the dependabot nudge
    Then the result is an empty message list

  Scenario: Skipped repositories are not scanned
    Given the repository "brave/chromium"
    And repo "chromium" has 2 alerts
    And the skipped repositories "chromium"
    When running the dependabot nudge
    Then the result is an empty message list

  Scenario: Alerts matching a skip hotword are excluded
    Given the repository "brave/foo"
    And repo "foo" has an alert with summary "Denial of service in lodash"
    And repo "foo" has an alert with summary "RCE in express"
    When running the dependabot nudge
    Then the result has 1 message
    And the message for "foo" totals 1 alerts with 0 critical

  Scenario: Alerts without a patched version are excluded
    Given the repository "brave/foo"
    And repo "foo" has an alert without a patched version
    When running the dependabot nudge
    Then the result is an empty message list

  Scenario: Maintainers from repo properties form the cc line
    Given the repository "brave/foo"
    And repo "foo" has 1 alert
    And repo "foo" has maintainers "alice,bob"
    And the GitHub-to-Slack user map
      | alice | <@U1> |
    When running the dependabot nudge
    Then the message for "foo" has cc line "cc <@U1> @bob"

  Scenario: Elected maintainers replace the originals
    Given the repository "brave/foo"
    And repo "foo" has 1 alert
    And repo "foo" has maintainers "alice"
    And repo "foo" has the security-action config
      """
      {"elected_maintainers": "alice:carol"}
      """
    When running the dependabot nudge
    Then the message for "foo" has cc line "cc @carol"

  Scenario: Maintainers are assigned to each alert
    Given the repository "brave/foo"
    And repo "foo" has 2 alerts
    And repo "foo" has maintainers "alice,bob"
    When running the dependabot nudge
    Then each alert is assigned to "alice,bob"

  Scenario: Assignment can be disabled
    Given the repository "brave/foo"
    And repo "foo" has 2 alerts
    And repo "foo" has maintainers "alice"
    And assigning maintainers is disabled
    When running the dependabot nudge
    Then no alert assignment is requested

  Scenario: An assignment failure still produces the message
    Given the repository "brave/foo"
    And repo "foo" has 1 alert
    And repo "foo" has maintainers "alice"
    And alert assignment fails
    When running the dependabot nudge
    Then the result has 1 message

  Scenario: An unpermitted assignee is dropped and the rest are assigned
    Given the repository "brave/foo"
    And repo "foo" has 1 alert
    And repo "foo" has maintainers "alice,bob"
    And the user "bob" is not permitted to be assigned
    When running the dependabot nudge
    Then each alert is finally assigned to "alice"
    And the unpermitted user "bob" is logged as dropped

  Scenario: All maintainers unpermitted leaves no assignment
    Given the repository "brave/foo"
    And repo "foo" has 1 alert
    And repo "foo" has maintainers "bob"
    And the user "bob" is not permitted to be assigned
    When running the dependabot nudge
    Then the result has 1 message
    And no assignment is retried without assignees
    And the unpermitted user "bob" is logged as dropped

  Scenario: The single output message mode flattens the result
    Given the repository "brave/foo"
    And repo "foo" has 1 alert
    And repo "foo" has maintainers "alice"
    And the single output message mode
    When running the dependabot nudge
    Then the result is a single message string
    And the single message contains "[brave/foo](https://github.com/brave/foo) has `1` open Dependabot issues"
    And the single message contains "pkg-1"
    And the single message contains "cc @alice"

  Scenario: A repository whose alerts fail to load is skipped
    Given the repository "brave/foo"
    And the repository "brave/bar"
    And repo "foo" has 1 alert
    And repo "bar" fails to list alerts
    When running the dependabot nudge
    Then the result has 1 message
    And the message for "foo" totals 1 alerts with 0 critical

  Scenario: The parent summary without criticals
    When building the parent text for repo "brave/foo" with 4 total and 0 critical
    Then the parent text is "[brave/foo](https://github.com/brave/foo) has `4` open Dependabot issues"

  Scenario: The parent summary with criticals
    When building the parent text for repo "brave/foo" with 4 total and 2 critical
    Then the parent text is "[brave/foo](https://github.com/brave/foo) has `4` open Dependabot issues (**2 critical**)"

  Scenario: The repo message lists findings only
    When building the repo message for 2 alerts
    Then the repo message totals 2 alerts with 1 critical
    And the repo message contains "pkg-1"
    And the repo message contains "Handle this alert at"
    And the repo message does not contain "open Dependabot"
    And the repo message does not contain "cc "

  Scenario: The repo message reads severity from the advisory
    When building the repo message for an alert with a missing top-level severity
    Then the repo message totals 1 alerts with 1 critical

  Scenario: The cc line tags maintainers
    When building the cc line for maintainers
      | <@U1> |
      | <@U2> |
    Then the cc line is "cc <@U1> <@U2>"

  Scenario: The cc line falls back to the default contact
    When building the cc line with no maintainers and default contact
      | yan |
    Then the cc line starts with "cc @yan"

  Scenario: The parent blocks carry the cc inline
    When building the parent blocks for repo "brave/foo" with 3 total and 1 critical and cc "cc <@U1>"
    Then the parent blocks have 1 section
    And the parent blocks section contains "open Dependabot issues"
    And the parent blocks section contains "(*1 critical*)"
    And the parent blocks section ends with " (cc <@U1>)"
    And the parent blocks do not contain "pkg-"

  Scenario: The cc line round-trips through the parent blocks
    When building the parent blocks for repo "brave/foo" with 3 total and 1 critical and cc "cc <@U1> <@U2>"
    Then the parent cc line is "cc <@U1> <@U2>"

  Scenario: The parent cc line reads legacy standalone sections
    When reading the parent cc line from blocks
      | [brave/foo](https://github.com/brave/foo) has `2` open Dependabot issues |
      | cc <@U1> |
    Then the parent cc line is "cc <@U1>"

  Scenario: The parent cc line is empty without a cc
    When reading the parent cc line from blocks
      | no cc anywhere |
    Then the parent cc line is ""

  Scenario: Duplicate advisories on one package render as one issue
    Given the repository "brave/foo"
    And repo "foo" has 2 alerts for package "bn.js" advisory "CVE-2026-2739" with severity "medium"
    When running the dependabot nudge
    Then the result has 1 message
    And the message for "foo" totals 2 alerts with 0 critical
    And the message for "foo" contains "CVE-2026-2739" exactly 1 time
    And the message for "foo" contains "Also reported at"
    And the message for "foo" contains "security/dependabot/1"
    And the message for "foo" contains "security/dependabot/2"

  Scenario: The same advisory on different packages stays separate
    Given the repository "brave/foo"
    And repo "foo" has an alert for package "left-pad" advisory "GHSA-aaaa-bbbb" with severity "high"
    And repo "foo" has an alert for package "right-pad" advisory "GHSA-aaaa-bbbb" with severity "high"
    When running the dependabot nudge
    Then the message for "foo" totals 2 alerts with 0 critical

  Scenario: Different advisories on one package group into one issue
    Given the repository "brave/foo"
    And repo "foo" has an alert for package "bn.js" advisory "CVE-2026-2739" with severity "medium"
    And repo "foo" has an alert for package "bn.js" advisory "CVE-2026-9999" with severity "high"
    When running the dependabot nudge
    Then the message for "foo" totals 2 alerts with 0 critical
    And the message for "foo" contains "`high` severity"
    And the message for "foo" contains "CVE-2026-9999" exactly 1 time
    And the message for "foo" contains "security/dependabot/1"
    And the message for "foo" contains "security/dependabot/2"
    And the message for "foo" contains "Also reported at"

  Scenario: Package names group case-insensitively
    Given the repository "brave/foo"
    And repo "foo" has an alert for package "pillow" advisory "CVE-2026-59205" with severity "high"
    And repo "foo" has an alert for package "Pillow" advisory "CVE-2026-59199" with severity "medium"
    When running the dependabot nudge
    Then the message for "foo" totals 2 alerts with 0 critical
    And the message for "foo" contains "security/dependabot/1"
    And the message for "foo" contains "security/dependabot/2"

  Scenario: A duplicated critical advisory counts every alert
    Given the repository "brave/foo"
    And repo "foo" has 2 alerts for package "bn.js" advisory "CVE-2026-2739" with severity "critical"
    When running the dependabot nudge
    Then the message for "foo" totals 2 alerts with 2 critical

  Scenario: A grouped issue shows its most severe member
    Given the repository "brave/foo"
    And repo "foo" has 2 alerts for package "bn.js" advisory "CVE-2026-2739" with severities "medium" and "critical"
    When running the dependabot nudge
    Then the message for "foo" totals 2 alerts with 1 critical
    And the message for "foo" contains "`critical` severity"

  Scenario: Totals stay cumulative when entries are grouped
    Given the repository "brave/foo"
    And repo "foo" has 2 alerts for package "pillow" advisory "CVE-2026-59205" with severity "high"
    And repo "foo" has an alert with severity "high"
    When running the dependabot nudge
    Then the message for "foo" totals 3 alerts with 0 critical
    And the message for "foo" contains "CVE-2026-59205" exactly 1 time

  Scenario: The cc is edited into the parent, never posted with it
    Given the repository "brave/foo"
    And repo "foo" has 2 alerts
    When posting the nudge thread for "foo"
    Then the parent was posted without any mentions
    And the parent was edited to carry the cc
    And the cc reply was posted after the parent edit

  Scenario: Entries show no truncated description
    Given the repository "brave/foo"
    And repo "foo" has 2 alerts
    When building the repo message for 2 alerts
    Then the repo message does not contain "&gt; "
    And the repo message does not contain "..."

  Scenario: The advisory summary renders bold
    Given the repository "brave/foo"
    And repo "foo" has an alert with severity "high"
    When building the repo message for 1 alerts
    Then the repo message contains "**Vulnerability 1**"
    And the repo message does not contain "severity *Vulnerability"

  Scenario: A dev-dependency entry renders in a lighter style
    Given the repository "brave/foo"
    And repo "foo" has a dev-dependency alert with severity "high"
    When posting the nudge thread for "foo"
    Then the dev alert reply is rendered in a lighter style

  Scenario: The run summary reports scanned, nudged and errored repos
    Given the org "test-org"
    And the repository "test-org/foo"
    And the repository "test-org/bar"
    And repo "foo" has 2 alerts
    And repo "bar" fails to list alerts
    When running the dependabot nudge
    Then the nudge run reports 2 repos scanned, 1 nudged with 2 alerts and 1 error

  Scenario: Alerts on blocklisted manifests are not nudged
    Given the repository "brave/foo"
    And repo "foo" has an alert on manifest "t3sts/npmaudit/package-lock.json"
    And the dependabot nudge uses the blocklist:
      """
      t3sts/
      """
    When running the dependabot nudge
    Then the result is an empty message list

  Scenario: Non-blocklisted alerts are still nudged when a blocklist is set
    Given the repository "brave/foo"
    And repo "foo" has an alert on manifest "src/package-lock.json"
    And the dependabot nudge uses the blocklist:
      """
      # test fixtures are auto-dismissed weekly
      t3sts/
      fixtures/
      """
    When running the dependabot nudge
    Then the result has 1 message
    And the message for "foo" totals 1 alerts with 0 critical

  Scenario: A fresh thread with no old alerts carries no reaction
    Given the repository "brave/foo"
    And repo "foo" has 2 alerts
    When posting the nudge thread for "foo"
    Then the parent carries no alert-age reaction

  Scenario: An alert open longer than 3 weeks reacts with exclamation
    Given the repository "brave/foo"
    And repo "foo" has an alert open for 25 days
    When posting the nudge thread for "foo"
    Then the parent is reacted with "exclamation"

  Scenario: An alert open exactly 3 weeks carries no reaction
    Given the repository "brave/foo"
    And repo "foo" has an alert open for 21 days
    When posting the nudge thread for "foo"
    Then the parent carries no alert-age reaction

  Scenario: An alert open longer than 6 weeks reacts with bangbang
    Given the repository "brave/foo"
    And repo "foo" has an alert open for 50 days
    When posting the nudge thread for "foo"
    Then the parent is reacted with "bangbang"

  Scenario: An alert open exactly 6 weeks reacts with exclamation
    Given the repository "brave/foo"
    And repo "foo" has an alert open for 42 days
    When posting the nudge thread for "foo"
    Then the parent is reacted with "exclamation"

  Scenario: The oldest alert decides the reaction
    Given the repository "brave/foo"
    And repo "foo" has an alert open for 50 days
    And repo "foo" has an alert open for 5 days
    When posting the nudge thread for "foo"
    Then the parent is reacted with "bangbang"

  Scenario: A failed reaction does not stop the thread
    Given the repository "brave/foo"
    And repo "foo" has an alert open for 25 days
    When posting the nudge thread for "foo" with failing reactions
    Then the cc reply was posted after the parent edit
    And posting the nudge thread for "bar" after the failed reaction completes

  Scenario: A repo with a critical alert reacts with fire
    Given the repository "brave/foo"
    And repo "foo" has an alert with severity "critical"
    When posting the nudge thread for "foo"
    Then the parent is reacted with "fire"

  Scenario: A critical alert reacts with fire independently of the age reaction
    Given the repository "brave/foo"
    And repo "foo" has an alert with severity "critical"
    And repo "foo" has an alert open for 50 days
    When posting the nudge thread for "foo"
    Then the parent is reacted with "fire"
    And the parent is reacted with "bangbang"

  Scenario: An alert with a high EPSS score reacts with boom
    Given the repository "brave/foo"
    And repo "foo" has an alert with EPSS 0.62
    When posting the nudge thread for "foo"
    Then the parent is reacted with "boom"

  Scenario: A KEV-listed alert reacts with boom without any EPSS
    Given the repository "brave/foo"
    And the KEV catalog contains "CVE-2026-0001"
    And repo "foo" has an alert with CVE "CVE-2026-0001"
    When posting the nudge thread for "foo"
    Then the parent is reacted with "boom"

  Scenario: Exploited, critical and old alerts react independently
    Given the repository "brave/foo"
    And the KEV catalog contains "CVE-2026-0001"
    And repo "foo" has an alert for package "pkg-crit" advisory "CVE-2026-0001" with severity "critical"
    And repo "foo" has an alert open for 50 days
    When posting the nudge thread for "foo"
    Then the parent is reacted with "boom"
    And the parent is reacted with "fire"
    And the parent is reacted with "bangbang"

  Scenario: A dev-only critical alert reacts with nothing
    Given the repository "brave/foo"
    And repo "foo" has a dev-dependency alert with severity "critical"
    When posting the nudge thread for "foo"
    Then the parent carries no alert-age reaction

  Scenario: An old dev-dependency alert earns no age reaction
    Given the repository "brave/foo"
    And repo "foo" has a dev-dependency alert open for 50 days
    When posting the nudge thread for "foo"
    Then the parent carries no alert-age reaction

  Scenario: A dev-dependency alert with a high EPSS score reacts with nothing
    Given the repository "brave/foo"
    And repo "foo" has a dev-dependency alert with EPSS 0.62
    When posting the nudge thread for "foo"
    Then the parent carries no alert-age reaction

  Scenario: A KEV-listed dev-dependency alert reacts with nothing
    Given the repository "brave/foo"
    And the KEV catalog contains "CVE-2026-0001"
    And repo "foo" has a dev-dependency alert with CVE "CVE-2026-0001"
    When posting the nudge thread for "foo"
    Then the parent carries no alert-age reaction

  Scenario: A dev-only thread earns no reaction at all
    Given the repository "brave/foo"
    And the KEV catalog contains "CVE-2026-0001"
    And repo "foo" has a dev-dependency alert with severity "critical"
    And repo "foo" has a dev-dependency alert open for 50 days
    And repo "foo" has a dev-dependency alert with EPSS 0.62
    When posting the nudge thread for "foo"
    Then the parent carries no alert-age reaction

  Scenario: A runtime alert reacts with fire even when dev alerts exist
    Given the repository "brave/foo"
    And repo "foo" has an alert with severity "critical"
    And repo "foo" has a dev-dependency alert with severity "critical"
    When posting the nudge thread for "foo"
    Then the parent is reacted with "fire"

  Scenario: Dev-dependency alerts never decide the age tier
    Given the repository "brave/foo"
    And repo "foo" has a dev-dependency alert open for 50 days
    And repo "foo" has an alert open for 5 days
    When posting the nudge thread for "foo"
    Then the parent carries no alert-age reaction

  Scenario: Runtime alerts earn their reactions regardless of dev alerts
    Given the repository "brave/foo"
    And repo "foo" has an alert open for 50 days
    And repo "foo" has a dev-dependency alert with severity "critical"
    When posting the nudge thread for "foo"
    Then the parent is reacted with "bangbang"

  Scenario: Each alert reply carries the reactions its own alert earns
    Given the repository "brave/foo"
    And repo "foo" has an alert open for 50 days
    And repo "foo" has an alert with severity "critical"
    When posting the nudge thread for "foo"
    Then the reply for "pkg-1" is reacted with "bangbang"
    And the reply for "pkg-2" is reacted with "fire"

  Scenario: A dev-only reply carries no reaction beside a runtime one
    Given the repository "brave/foo"
    And repo "foo" has an alert with severity "critical"
    And repo "foo" has a dev-dependency alert with severity "critical"
    When posting the nudge thread for "foo"
    Then the parent is reacted with "fire"
    And the reply for "pkg-1" is reacted with "fire"
    And the reply for "pkg-2" carries no reaction
