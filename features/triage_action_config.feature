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

  Scenario: The default triage model is consistent across the three definitions
    Given the triage defaults from the action definition
    Then the model defaults agree across action.yml, action.cjs and triageConfig.js

  Scenario: Hostile repo config cannot enable or re-price triage (behavior)
    Given a hostile repo config with triage enabled and a gateway redirect
    When the action options are merged
    Then triage stays disabled
    And the gateway keys are not set
    And maintainer inputs still win

  Scenario: Empty-string inputs do not clobber defaults
    Given the action definition files
    When the action options are merged with empty-string inputs
    Then the merged options keep the default vanilla cwe list
    And null properties and inputs do not throw

  Scenario: Repo config cannot redirect the gateway
    Then the action definition strips gateway inputs from repo config

  Scenario: Repo config cannot enable or re-price triage
    Then the action definition strips triage options from repo config

  Scenario: A zero budget flows through instead of falling back to the default
    Given action options with triage enabled model "z-ai/glm-5.3-flash" budget "0" max findings "20"
    When the triage config is written to a capture dir
    Then the triage config is enabled
    And the triage budget is 0 usd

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

  Scenario: A missing capture dir fails open
    Given no capture dir at all
    When the triage summaries are read
    Then the summary line is empty

  Scenario: The gateway key is scoped to the reviewdog invocation
    Given the action definition files
    Then the github-script step env does not carry OPENAI_API_KEY
    And the reviewdog runCommand env carries OPENAI_API_KEY from the inputs
    And the reviewdog script scopes the key to the triage filter only

  Scenario: An explicit gateway base URL input is wired to the triage stage
    Given the action definition files
    Then the action definition declares the openai_base_url input
    And the reviewdog runCommand env carries OPENAI_BASE_URL from the inputs
