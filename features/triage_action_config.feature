Feature: Triage action config plumbing
  As the security action maintainer
  I want triage options flowing from the action config to the in-reviewdog filter
  So repositories opt in to FP triage without touching the pipeline

  Scenario: Disabled by default
    Given default action options
    When the triage config is written to a capture dir
    Then the triage config is disabled
    And the triage model is "z-ai/glm-5.3-flash"
    And the triage budget is 1 usd
    And the triage max findings is 300

  Scenario: Options enable and parameterize the filter
    Given action options with triage enabled model "deepseek/deepseek-v4.1-flash-1017" budget "2.50" max findings "20"
    When the triage config is written to a capture dir
    Then the triage config is enabled
    And the triage model is "deepseek/deepseek-v4.1-flash-1017"
    And the triage budget is 2.5 usd
    And the triage max findings is 20
    And the triage config has no api key on disk
    And the triage config has no tool cwe list

  Scenario: Action defaults carry the benchmark-derived vanilla cwe list
    Given the triage defaults from the action definition
    When the triage config is written to a capture dir
    Then the triage config vanilla cwe list is "328,501"

  Scenario: Vanilla cwe list flows into the config
    Given action options with triage enabled and vanilla cwe list "22, 327"
    When the triage config is written to a capture dir
    Then the triage config vanilla cwe list is "22,327"

  Scenario: Summaries aggregate into a Slack line
    Given a capture dir with triage summaries for several runners
    When the triage summaries are read
    Then the summary line contains "2 suppressed, 3 annotated"
    And the summary line lists suppressed findings "a.js:7" and "b.js:12"
    And the summary cost is 0.0005 usd

  Scenario: No summaries means no Slack line
    Given an empty capture dir
    When the triage summaries are read
    Then the summary line is empty

  Scenario: The OpenRouter key is scoped to the reviewdog invocation
    Given the action definition files
    Then the github-script step env does not carry OPENROUTER_API_KEY
    And the reviewdog runCommand env carries OPENROUTER_API_KEY from the inputs
    And the reviewdog script scopes the key to the triage filter only
