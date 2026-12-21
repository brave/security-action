---
name: dependabot-nudge
description: Scan org repos for open Dependabot alerts at or above a severity threshold and build notification messages for maintainers. Use when the user wants to check or nudge about Dependabot vulnerabilities.
argument-hint: "[org]"
allowed-tools: Bash(node *)
---

# Dependabot Nudge

Scan all repositories in a GitHub organization for open Dependabot alerts and build formatted notification messages for maintainers.

## Usage

Run from the project root:

```bash
# Scan an org with default settings (high+ severity)
node run.js ./src/dependabotNudge.js --org=brave

# Custom severity threshold
node run.js ./src/dependabotNudge.js --org=brave --minlevel=critical

# Debug mode (verbose + dry-run for assignee patching)
node run.js ./src/dependabotNudge.js --org=brave --debug=true

# Skip specific repos
node run.js ./src/dependabotNudge.js --org=brave --skipRepositories=chromium,large-repo

# Single output message (joined string instead of array)
node run.js ./src/dependabotNudge.js --org=brave --singleOutputMessage=true
```

## Parameters

| Parameter              | Required | Default                | Description |
|------------------------|----------|------------------------|-------------|
| `--org`                | Yes      | -                      | GitHub organization name |
| `--githubToken`        | No       | `$GITHUB_TOKEN`        | GitHub PAT |
| `--minlevel`           | No       | `high`                 | Minimum severity: low, medium, high, critical |
| `--debug`              | No       | `false`                | Verbose logging and dry-run |
| `--skipRepositories`   | No       | `chromium`             | Comma-separated repo names to skip |
| `--skipHotwords`       | No       | DoS-related terms      | Comma-separated advisory keywords to skip |
| `--defaultContact`     | No       | `yan`                  | Comma-separated fallback GitHub usernames |
| `--singleOutputMessage`| No       | `false`                | Return a single joined string |

## Output

Returns an array of `{ repo, message, cc, total, critical, alerts, kevCves }` objects (one per repo with alerts; `kevCves` is the in-memory `Set` of CISA KEV CVEs that drove the `boom` signal — it never survives JSON serialization and is only meaningful within the same process), or a single joined Markdown string if `singleOutputMessage` is true. `debug` enables verbose logging and a dry-run without changing the return type.

## Prerequisites

- `.env` file with `GITHUB_TOKEN` (needs repo + org read permissions)
- Optionally `GH_TO_SLACK_USER_MAP` for Slack handle resolution

## Notes

- The `run.js` entry point automatically loads `.env` credentials
- Skips archived and disabled repositories automatically
- DoS-related advisories are skipped by default (configurable via `--skipHotwords`)
- Each alert is assigned to its repo's maintainers via the GitHub API
- When posting nudge threads, the parent post gets reactions:
  :exclamation: once the repo's oldest open runtime alert is
  older than 3 weeks, :bangbang: past 6 weeks, :fire: when any
  open runtime alert is critical, and :boom: when a runtime
  alert is known
  exploited (CISA KEV catalog) or has EPSS >= 0.5 — age,
  critical and exploited are independent, so a parent can carry
  up to three reactions. Development-dependency alerts (the
  ones whose reply line carries the `(dev)` marker) never earn
  a reaction: dev dependencies do not ship, so they do not
  page anyone. The reactions are associative: each alert reply
  carries the same treatment computed from the package group
  it renders (one reply = one group), so an emoji sits on the
  vulnerability it describes. Reactions are set at posting
  time; the daily reconcile clears ones the remaining alerts
  no longer justify (it never adds or upgrades; a lower age
  tier stays until the weekly post upgrades it; clearing
  defers while the thread itself failed to refresh; in notify
  mode a rewritten or appended reply also gains the reactions
  its group earns, and a reply whose age tier moved up is
  upgraded in place — the superseded lower tier is removed
  while the higher one is added, so a reply never stacks
  tiers). Writes are minimal: a reply that already carries
  everything its group earns is left untouched. Needs the
  `reactions:write` Slack scope, and a failed write is logged
  and skipped without breaking the thread.
