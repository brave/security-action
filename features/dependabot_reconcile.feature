Feature: Dependabot nudge message reconciliation
  The daily dismiss run reconciles nudge threads: stale threads are
  deleted and threads with remaining alerts are refreshed. The severity
  threshold must match the one the week's nudge used, so a mid-week run
  never qualifies more alerts than the nudge actually posted, and the
  run is scoped to the current nudge week: once the week has rolled
  over, last week's thread waits untouched for next week's nudge.
  The parent's finding count always reflects the current number of
  open alerts, never the number of grouped entries.

  Scenario: Reconcile uses the nudge week's severity after a month boundary
    Given the reconcile runs on 2026-09-01
    And the repo "brave/app" has 5 open alerts
    When reconciling nudge messages
    Then the reconcile alert severity filter is "high,critical"

  Scenario: Reconcile uses the nudge week's severity during the first week of the month
    Given the reconcile runs on 2026-09-07
    And the repo "brave/app" has 2 open alerts
    When reconciling nudge messages
    Then the reconcile alert severity filter is "medium,high,critical"

  Scenario: Daily reconcile adds no notifications to a completed thread
    Given the reconcile runs on 2026-09-01
    And the repo "brave/app" has 5 open alerts
    And a completed nudge thread for "brave/app" built from 5 alerts
    When reconciling nudge messages
    Then no replies are posted to the thread
    And the parent still shows 5 open Dependabot issues

  Scenario: Alerts added mid-week wait for the next weekly nudge
    Given the reconcile runs on 2026-09-01
    And the repo "brave/app" has 6 open alerts
    And a completed nudge thread for "brave/app" built from 5 alerts
    When reconciling nudge messages
    Then no replies are posted to the thread
    And the parent shows 6 open Dependabot issues

  Scenario: Alerts resolved mid-week are trimmed silently
    Given the reconcile runs on 2026-09-01
    And the repo "brave/app" has 4 open alerts
    And a completed nudge thread for "brave/app" built from 5 alerts
    When reconciling nudge messages
    Then no replies are posted to the thread
    And the parent shows 4 open Dependabot issues

  Scenario: A thread whose alerts are all gone is cleaned up
    Given the reconcile runs on 2026-09-01
    And the repo "brave/app" has 0 open alerts
    And a completed nudge thread for "brave/app" built from 5 alerts
    When reconciling nudge messages
    Then no replies are posted to the thread
    And the stale nudge messages are deleted

  Scenario: An incomplete thread is finished by the reconcile
    Given the reconcile runs on 2026-09-01
    And the repo "brave/app" has 5 open alerts
    And an incomplete nudge thread for "brave/app" built from 5 alerts
    When reconciling nudge messages
    Then the thread is completed with exactly one cc reply

  Scenario: The weekly nudge path still appends to a completed thread
    Given the repo "brave/app" has 6 open alerts
    And a completed nudge thread for "brave/app" built from 5 alerts
    When refreshing the nudge thread in notify mode
    Then the thread has 1 new alert replies

  Scenario: A pre-grouping thread with duplicate advisories heals
    Given the reconcile runs on 2026-09-01
    And the repo "brave/app" has 2 duplicate-advisory alerts
    And a legacy nudge thread for "brave/app" with one reply per alert
    When reconciling nudge messages
    Then no replies are posted to the thread
    And the parent shows 2 open Dependabot issues

  Scenario: Reconcile never touches a previous week's thread
    Given the reconcile runs on 2026-09-08
    And the repo "brave/app" has 7 open alerts
    And a completed nudge thread for "brave/app" from week "2026-W36" built from 5 alerts
    When reconciling nudge messages
    Then no replies are posted to the thread
    And the thread is left untouched
    And the stale nudge messages are not deleted

  Scenario: A previous week's thread with no alerts left is still cleaned up
    Given the reconcile runs on 2026-09-08
    And the repo "brave/app" has 0 open alerts
    And a completed nudge thread for "brave/app" from week "2026-W36" built from 5 alerts
    When reconciling nudge messages
    Then the stale nudge messages are deleted

  Scenario: The reconcile never adds reactions to the parent
    Given the reconcile runs on 2026-09-01
    And the repo "brave/app" has 5 open alerts
    And a completed nudge thread for "brave/app" built from 5 alerts
    When reconciling nudge messages
    Then the parent carries no alert-age reaction

  Scenario: Stale reactions are cleared during reconciliation
    Given the reconcile runs on 2026-09-01
    And the repo "brave/app" has 5 open alerts
    And a completed nudge thread for "brave/app" built from 5 alerts
    When reconciling nudge messages
    Then no replies are posted to the thread
    And the "exclamation" reaction is cleared from the parent
    And the "bangbang" reaction is cleared from the parent
    And the "fire" reaction is cleared from the parent

  Scenario: Reactions that still qualify survive reconciliation
    Given the reconcile runs on 2026-09-01
    And the repo "brave/app" has a critical alert open for 50 days
    And a completed nudge thread for "brave/app" built from 5 alerts
    When reconciling nudge messages
    Then no replies are posted to the thread
    And the "bangbang" reaction is not removed from the parent
    And the "fire" reaction is not removed from the parent

  Scenario: A stale boom reaction is cleared during reconciliation
    Given the reconcile runs on 2026-09-01
    And the repo "brave/app" has 5 open alerts
    And a completed nudge thread for "brave/app" built from 5 alerts
    When reconciling nudge messages
    Then no replies are posted to the thread
    And the "boom" reaction is cleared from the parent

  Scenario: A qualifying boom reaction survives reconciliation
    Given the reconcile runs on 2026-09-01
    And the KEV catalog contains "CVE-2026-0001"
    And the repo "brave/app" has a critical alert open for 50 days
    And a completed nudge thread for "brave/app" built from 5 alerts
    When reconciling nudge messages
    Then no replies are posted to the thread
    And the "boom" reaction is not removed from the parent
    And the "fire" reaction is not removed from the parent

  Scenario: A rewritten reply upgrades its age tier in notify mode
    Given the reconcile runs on 2026-09-01
    And the reply for "pkg-1" carries the "exclamation" reaction
    And the repo "brave/app" has a critical alert open for 50 days
    And a completed nudge thread for "brave/app" built from 5 alerts
    When refreshing the nudge thread in notify mode
    Then the "exclamation" reaction is cleared from the reply for "pkg-1"
    And the reply for "pkg-1" is reacted with "bangbang"

  Scenario: Silent reconciliation keeps a reply's lower age tier
    Given the reconcile runs on 2026-09-01
    And the reply for "pkg-1" carries the "exclamation" reaction
    And the repo "brave/app" has a critical alert open for 50 days
    And a completed nudge thread for "brave/app" built from 5 alerts
    When reconciling nudge messages
    Then no replies are posted to the thread
    And the "exclamation" reaction is not removed from the reply for "pkg-1"

  Scenario: Reply reactions the alerts no longer justify are cleared
    Given the reconcile runs on 2026-09-01
    And each alert reply carries the "fire" reaction
    And the repo "brave/app" has a dev-dependency alert with severity "critical"
    And the repo "brave/app" has a dev-dependency alert with EPSS 0.9
    And a completed nudge thread for "brave/app" built from 5 alerts
    When reconciling nudge messages
    Then no replies are posted to the thread
    And the "fire" reaction is cleared from the reply for "pkg-1"
    And the "fire" reaction is cleared from the reply for "pkg-2"

  Scenario: A rewritten reply keeps the reactions its alert justifies
    Given the reconcile runs on 2026-09-01
    And each alert reply carries the "fire" reaction
    And the repo "brave/app" has a critical alert open for 50 days
    And the repo "brave/app" has a dev-dependency alert with severity "critical"
    And a completed nudge thread for "brave/app" built from 5 alerts
    When reconciling nudge messages
    Then no replies are posted to the thread
    And the "fire" reaction is not removed from the reply for "pkg-1"
    And the "fire" reaction is cleared from the reply for "pkg-2"

  Scenario: An appended reply carries its alert's reactions
    Given the repo "brave/app" has 5 open alerts
    And the repo "brave/app" has an additional critical alert open for 50 days
    And a completed nudge thread for "brave/app" built from 5 alerts
    When refreshing the nudge thread in notify mode
    Then the thread has 1 new alert replies
    And the reply for "pkg-6" is reacted with "fire"
    And the reply for "pkg-6" is reacted with "bangbang"
    And no reactions are added to the parent

  Scenario: The reconcile never adds reactions to the replies
    Given the reconcile runs on 2026-09-01
    And the repo "brave/app" has a critical alert open for 50 days
    And a completed nudge thread for "brave/app" built from 5 alerts
    When reconciling nudge messages
    Then no replies are posted to the thread
    And no reactions are added to the replies

  Scenario: Reactions earned only by dev alerts are cleared
    Given the reconcile runs on 2026-09-01
    And the repo "brave/app" has a dev-dependency alert with severity "critical"
    And the repo "brave/app" has a dev-dependency alert with EPSS 0.9
    And a completed nudge thread for "brave/app" built from 5 alerts
    When reconciling nudge messages
    Then no replies are posted to the thread
    And the "fire" reaction is cleared from the parent
    And the "boom" reaction is cleared from the parent
    And the "exclamation" reaction is cleared from the parent
    And the "bangbang" reaction is cleared from the parent

  Scenario: Reactions justified by runtime alerts survive dev alerts
    Given the reconcile runs on 2026-09-01
    And the repo "brave/app" has a critical alert open for 50 days
    And the repo "brave/app" has a dev-dependency alert with severity "critical"
    And a completed nudge thread for "brave/app" built from 5 alerts
    When reconciling nudge messages
    Then no replies are posted to the thread
    And the "bangbang" reaction is not removed from the parent
    And the "fire" reaction is not removed from the parent
    And the "boom" reaction is cleared from the parent

  Scenario: A dev-only alert cannot hold the age tier
    Given the reconcile runs on 2026-09-01
    And the repo "brave/app" has 1 open alert
    And the repo "brave/app" has a dev-dependency alert open for 50 days
    And a completed nudge thread for "brave/app" built from 5 alerts
    When reconciling nudge messages
    Then no replies are posted to the thread
    And the "exclamation" reaction is cleared from the parent
    And the "bangbang" reaction is cleared from the parent
