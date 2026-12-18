Feature: Harness tool registry
  As the agentic triage harness
  I want read-only repository tools with a fail-closed exec
  So that the model can navigate code without mutating anything

  Background:
    Given a tool registry rooted at "/repo" with files:
      | path                        | content                              |
      | src/App.java                | class App {\n  int f() {\n    return 1;\n  }\n} |
      | src/Util.java               | String escape(String s) { return s; } |
      | docs/readme.md              | hello                                |

  Scenario: View returns numbered lines for the whole file
    When the view tool runs with file "src/App.java"
    Then the tool output contains "1: class App {"
    And the tool output contains "5: }"

  Scenario: View honors a line range
    When the view tool runs with file "src/App.java", start line 2 and end line 3
    Then the tool output is "2:   int f() {\n3:     return 1;"

  Scenario: View of a missing file is a tool error
    When the view tool runs with file "missing.java"
    Then the tool fails with error "file not found"

  Scenario: View refuses paths outside the repo root
    When the view tool runs with file "../../etc/passwd"
    Then the tool fails with error "path outside repo root"

  Scenario: View refuses a symlink that escapes the repo root
    Given a symlink "app/secret" pointing at "/etc/passwd"
    When the view tool runs with file "app/secret"
    Then the tool fails with error "path outside repo root"

  Scenario: View refuses a symlink into git metadata
    Given a symlink "app/gitcfg" pointing at "/repo/.git/config"
    When the view tool runs with file "app/gitcfg"
    Then the tool fails with error "path outside repo root"

  Scenario: View refuses absolute paths
    When the view tool runs with file "/etc/passwd"
    Then the tool fails with error "path outside repo root"

  Scenario: Grep refuses patterns that escape the repo root
    When the grep tool runs with pattern "root" and glob "../../etc/**"
    Then the tool fails with error "path outside repo root"

  Scenario: Grep skips a symlink that escapes the repo root
    Given a symlink "app/secret" pointing at "/etc/passwd"
    When the grep tool runs with pattern "root" and glob "**"
    Then the tool output does not contain "etc/passwd"

  Scenario: Find refuses globs outside the repo root
    When the find tool runs with pattern "../../etc/**"
    Then the tool fails with error "path outside repo root"

  Scenario: Grep finds pattern matches across files
    When the grep tool runs with pattern "escape"
    Then the tool output contains "/repo/src/Util.java:1: String escape"
    And the tool output does not contain "docs/readme.md"

  Scenario: Grep with a glob restricts searched files
    When the grep tool runs with pattern "hello" and glob "src/**"
    Then the tool output is "no matches"

  Scenario: Grep with no matches reports so
    When the grep tool runs with pattern "zzz_not_there"
    Then the tool output is "no matches"

  Scenario: Find lists files matching a glob
    When the find tool runs with pattern "src/**/*.java"
    Then the tool output contains "/repo/src/App.java"
    And the tool output contains "/repo/src/Util.java"
    And the tool output does not contain "docs/readme.md"

  Scenario: Exec is fail-closed when not configured
    When the exec tool runs with command "cat src/App.java"
    Then the tool fails with error "exec tool not configured"

  Scenario: Exec passes through to the injected runner
    Given an exec runner that returns "ok ran: {command}"
    When the exec tool runs with command "cat src/App.java"
    Then the tool output is "ok ran: cat src/App.java"

  Scenario: Exec runner failure surfaces as a tool error
    Given an exec runner that throws "sandbox denied"
    When the exec tool runs with command "cat src/App.java"
    Then the tool fails with error "sandbox denied"

  Scenario: Websearch is fail-closed when not configured
    When the websearch tool runs with query "fastify defaultTyping"
    Then the tool fails with error "search tool not configured"

  Scenario: Websearch passes through to the injected search
    Given a search tool that returns "1. Fastify CVE\n   https://example.com"
    When the websearch tool runs with query "fastify defaultTyping"
    Then the tool output contains "https://example.com"

  Scenario: The done tool echoes its arguments
    When the done tool runs with verdict arguments
    Then the done tool echoes its arguments

  Scenario: The registry lists read-only tools only
    Then the registry exposes the tools "view, grep, find, done"

  Scenario: The registry lists exec only when configured
    Given an exec runner that returns "ok ran: {command}"
    Then the registry exposes the tools "view, grep, find, done, exec"

  Scenario: The schema exposes read-only tool specs
    Then the schema contains a function "view" requiring "file"
    And the schema contains a function "grep" requiring "pattern"
    And the schema contains a function "done" requiring "label"
    And the schema contains no function "exec"

  Scenario: The schema exposes exec when configured
    Given an exec runner that returns "ok ran: {command}"
    Then the schema contains a function "exec" requiring "command"

  Scenario: Grep skips files that cannot be read
    Given a file "src/locked.java" that cannot be read
    When the grep tool runs with pattern "int"
    Then the tool output contains "/repo/src/App.java:2: int f() {"
    And the tool output does not contain "locked.java"

  Scenario: Find matches single-character wildcards
    When the find tool runs with pattern "src/A?p.java"
    Then the tool output contains "/repo/src/App.java"
    And the tool output does not contain "/repo/src/Util.java"

  Scenario: The glob helper spans directories with double-star
    When the glob helper matches "src/**/*.java" against "src/x/y/App.java"
    Then the glob result is "true"

  Scenario: The glob helper rejects extension mismatch
    When the glob helper matches "src/**/*.java" against "src/App.txt"
    Then the glob result is "false"

  Scenario: The glob helper collapses repeated double-star segments
    When the glob helper matches "**/**/**/**/**/**/END" against "a/b/END"
    Then the glob result is "true"

  Scenario: The glob helper stays consistent after collapsing spans
    When the glob helper matches "**/**/*.java" against "a/b/App.java"
    Then the glob result is "true"
    And the glob helper matches "**/**/*.java" against "App.java"
    Then the glob result is "true"
    And the glob helper matches "**/**/*.java" against "a/App.java"
    Then the glob result is "true"

  Scenario: The glob helper rejects runaway wildcard counts
    When the glob helper compiles "*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a"
    Then the glob helper fails with error "glob too complex (max 16 wildcards)"

  Scenario: The glob helper rejects oversized patterns
    When the glob helper compiles "a/x"
    And the glob helper compiles a pattern that is too long
    Then the glob helper fails with error "glob too long (max 256 chars)"

  Scenario: Grep rejects catastrophic regexes
    When the grep tool runs with pattern "(a+)+$"
    Then the tool fails with error "unsafe regex (catastrophic backtracking risk)"

  Scenario: Grep rejects patterns that are too long
    When the grep tool runs with a pattern longer than 256 chars
    Then the tool fails with error "grep pattern too long (max 256 chars)"

  Scenario: Grep rejects invalid regexes
    When the grep tool runs with pattern "((("
    Then the tool fails with error "invalid regex"

  Scenario: Grep skips oversized files
    Given a file "src/big.js" containing "needle" padded with 2 megabytes
    And a file "src/small.js" containing "needle"
    When the grep tool runs with pattern "needle" and glob "**"
    Then the tool output contains "src/small.js"
    And the tool output does not contain "src/big.js"

  Scenario: View refuses to read git metadata
    When the view tool runs with file ".git/config"
    Then the tool fails with error "path outside repo root"

  Scenario: Grep cannot target git metadata
    When the grep tool runs with pattern "extraheader" and glob ".git/**"
    Then the tool fails with error "path outside repo root"

  Scenario: Find does not list files behind a symlinked directory
    Given a symlink "outside" pointing at "/etc"
    When the find tool runs with pattern "**/*.txt"
    Then the tool output does not contain "/etc"

  Scenario: Find does not descend through a symlinked directory
    Given a symlink "linked" pointing at "/etc"
    When the find tool runs with pattern "**"
    Then the tool output does not contain "linked"
