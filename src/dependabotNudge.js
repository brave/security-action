import {
  Severity,
  DEFAULT_SKIP_HOTWORDS,
  isDevScopedAlert
} from './dependabotConstants.js'
import { messageToBlocks } from './sendSlackMessage.js'
import { parseBlocklist, matchBlocklist } from './blocklistMatcher.js'
import assignDependabotAlert from './assignDependabotAlert.js'
import { fetchKevCves } from './exploitedVulns.js'
import { resetMissingScopeWarning } from './nudgeThread.js'

function alertSeverity (alert) {
  return Severity[alert.security_advisory?.severity || alert.severity]
}

// The most severe member of a group: a grouped issue is never
// rendered or counted below its worst rating.
function worstAlert (group) {
  return group.reduce((worst, a) =>
    alertSeverity(a) > alertSeverity(worst) ? a : worst)
}

function criticalCount (alerts) {
  return alerts.filter(a => alertSeverity(a) >= Severity.critical).length
}

// Group alerts by package (case-insensitive: manifests spell the
// same PyPI/npm dependency as both "pillow" and "Pillow").
// Dependabot opens one alert per manifest and per advisory, so a
// package present in several lockfiles, or with several open
// advisories, yields many alerts for a single dependency; without
// grouping the thread would list the same dependency over and over
// (e.g. nine Pillow entries for one upgrade). One group = one
// maintainer action: bump the package. The same advisory in two
// different packages stays separate: those are two upgrades.
export function groupAlerts (alerts) {
  const groups = new Map()
  for (const alert of alerts) {
    const key = alert.dependency.package.name.toLowerCase()
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(alert)
  }
  return [...groups.values()]
}

// Only the findings, no summary line. The summary belongs on the
// thread parent (buildParentText), the findings in the replies.
// Shared with the refresh path (refreshNudgeThread.js) so an
// updated thread is rendered exactly like the original nudge.
// Entries are per package, not per alert; extra alerts list
// their URLs under the package's entry. The counts stay
// cumulative: they report every open alert, not the number of
// grouped entries, so the parent count matches what Dependabot
// itself reports.
export function buildRepoMessage ({ alerts }) {
  let message = ''
  const groups = groupAlerts(alerts)

  for (const group of groups) {
    const alert = worstAlert(group)

    const devAppend = isDevScopedAlert(alert) ? ' (dev)' : ''

    message += `\`${alert.dependency.package.name}\` by \`${alert.security_advisory.cve_id || alert.security_advisory.ghsa_id}\` with a \`${alert.security_advisory.severity}\` severity **${alert.security_advisory.summary}**`
    message += devAppend
    message += '\n\n'

    message += `Handle this alert at ${alert.html_url}\n\n`
    for (const extra of group) {
      if (extra !== alert) {
        message += `Also reported at ${extra.html_url}\n\n`
      }
    }
    message += '\n\n---\n\n'
  }

  return {
    message,
    total: alerts.length,
    critical: criticalCount(alerts)
  }
}

// The one-line summary posted as the thread parent. Shared
// with the refresh path so the counts can be corrected in
// place when alerts are dismissed or fixed. Critical count
// is omitted when there are none.
export function buildParentText ({ repo, total, critical }) {
  let text = `[${repo}](https://github.com/${repo}) has \`${total}\` open Dependabot issues`
  if (critical > 0) {
    text += ` (**${critical} critical**)`
  }
  return text
}

// Mentions for the thread reply (which notifies) and for
// the later parent edit (which does not).
export function buildCcLine (maintainers, defaultContact = []) {
  if (maintainers.length > 0) {
    return `cc ${maintainers.join(' ')}`
  }
  const fallback = defaultContact.map(c => `@${c}`).join(' ')
  return `cc ${fallback} - *No maintainers listed for the given vulnerabilities, consider migrating and archiving this repository*`
}

// Parent blocks: the cc is appended inline to the summary
// line, as raw mrkdwn, so the Slack mention pills render in
// the channel overview. It is appended after the markdown-
// to-blocks conversion, which would otherwise escape the
// <@U123> mentions into &lt;@U123&gt;.
export async function buildParentBlocks ({
  repo, total, critical, cc = ''
}) {
  const blocks = await messageToBlocks(
    buildParentText({ repo, total, critical })
  )
  if (cc) {
    const section = blocks.find(b => b.type === 'section')
    if (section) {
      section.text.text += ` (${cc})`
    }
  }
  return blocks
}

// Extract the cc line from a thread parent's blocks: appended
// inline to the summary ('... (cc <@U1>)') by buildParentBlocks
// above, or in its own 'cc ...' section on threads written
// before the inline change. Lives next to the producer so the
// format has a single owner.
export function parentCcLine (blocks) {
  for (const block of blocks || []) {
    if (block.text?.type !== 'mrkdwn') continue
    if (block.text.text.startsWith('cc ')) return block.text.text
    const inline = block.text.text.match(/\((cc [^)]+)\)\s*$/)
    if (inline) return inline[1]
  }
  return ''
}

export default async function dependabotNudge ({
  org,
  githubToken = null,
  github = null,
  debug = false,
  minlevel = Severity.high,
  skipRepositories = ['chromium'],
  skipHotwords = DEFAULT_SKIP_HOTWORDS,
  dependabotBlocklist = null,
  defaultContact = ['yan'],
  githubToSlack = {},
  singleOutputMessage = false,
  assignMaintainers = true,
  // Pass a Set to reuse a fetched KEV catalog (tests, org
  // automation fetching once per run); null fetches the CISA
  // feed best-effort (a failure degrades to EPSS-only boom).
  kevCves = null,
  actionPath
}) {
  const { default: getConfig } = await import(`${actionPath}/src/getConfig.js`)
  const { default: getProperties } = await import(`${actionPath}/src/getProperties.js`)

  if (!github && githubToken) {
    const { Octokit } = await import('octokit')

    github = new Octokit({ auth: githubToken })
  }

  if (!github && !githubToken) {
    throw new Error('either githubToken or github is required!')
  }

  // The exploited-alert signal rides on each returned message:
  // callers pass it straight into postNudgeThreads so the
  // boom reaction works end to end. Fetched lazily on the
  // first repo that actually has qualifying alerts — a run
  // where nothing needs nudging never downloads the ~2MB
  // CISA feed. A network failure degrades to EPSS-only,
  // never throws. Callers may pass a Set to reuse a catalog
  // fetched elsewhere.
  let kev = null
  let kevLoaded = false
  const loadKev = async () => {
    if (kevCves instanceof Set) return kevCves
    // Memoized including failure: an outage must not refetch
    // the 2MB feed per repo.
    if (!kevLoaded) {
      kev = await fetchKevCves({ debug })
      kevLoaded = true
    }
    return kev
  }

  const messages = []
  let scanned = 0
  let nudged = 0
  let alertsTotal = 0
  let errored = 0

  debug = debug === 'true' || debug === true
  // Once-per-run warning: reset the module flag at entry so a
  // long-lived worker (or nudge + reconcile sharing a process)
  // starts every run with a clean slate instead of inheriting a
  // missing_scope from an earlier run.
  resetMissingScopeWarning()
  singleOutputMessage = singleOutputMessage === 'true' || singleOutputMessage === true

  // if skipRepositories is a string, split it on commas
  if (typeof skipRepositories === 'string') {
    skipRepositories = skipRepositories.split(',')
  }

  // if skipHotwords is a string, split it on commas
  if (typeof skipHotwords === 'string') {
    skipHotwords = skipHotwords.split(',')
  }

  // if minlevel is a string, convert to Severity enum
  if (typeof minlevel === 'string') {
    minlevel = Severity[minlevel]
  }

  // if defaultContact is a string, split it on commas
  if (typeof defaultContact === 'string') {
    defaultContact = defaultContact.split(',')
  }

  // Manifest paths matching the blocklist (e.g. deliberately
  // vulnerable test fixtures) are auto-dismissed by the weekly
  // dismiss action, so they must not be nudged either.
  let skipPatterns = []
  if (dependabotBlocklist) {
    try {
      const fs = await import('node:fs/promises')
      skipPatterns = parseBlocklist(await fs.readFile(dependabotBlocklist, 'utf-8')).patterns
    } catch (e) {
      if (debug) console.log(`Could not read ${dependabotBlocklist}: ${e}`)
    }
  }

  // get all repositories in this organization
  const repos = Array.from(await github.paginate(github.rest.repos.listForOrg, {
    org,
    type: 'all'
  })).filter(r => r.archived === false).filter(r => r.disabled === false)

  // get dependabot alerts for each repository
  for (const repo of repos) {
    if (debug) { console.log(`scanning repo ${repo.name} in org ${org}`) }

    const config = await getConfig({ owner: org, repo: repo.name, path: '.github/security-action.json', debug, github })
    const props = await getProperties({ owner: org, repo: repo.name, debug, github, prefix: 'security_action_' })

    const options = Object.assign({
      elected_maintainers: ''
    }, config, props)

    // elected maintainer is a string of comma separated github usernames map.
    // E.g "original_maintainer_1:elected_maintaner_1,original_maintainer_2:elected_maintaner_2"
    // split it and convert to object
    options.elected_maintainers = options.elected_maintainers.split(/\s*,\s*/).reduce((obj, item) => {
      const [original, elected] = item.split(/\s*:\s*/)
      obj[original] = elected
      return obj
    }, {})

    if (skipRepositories.includes(repo.name)) {
      continue
    }

    // Counted as scanned once its alerts are actually attempted:
    // skipped repos never reach this point.
    scanned++

    try {
      const alerts = Array.from(await github.paginate('GET /repos/{owner}/{repo}/dependabot/alerts', {
        owner: org,
        repo: repo.name,
        headers: {
          'X-GitHub-Api-Version': '2022-11-28'
        },
        sort: 'updated',
        state: 'open',
        severity: Object.keys(Severity).filter(s => Severity[s] >= minlevel)
      })).filter(a => !skipHotwords.some(h => a.security_advisory.summary.toLowerCase().includes(h)))
        .filter(a => !matchBlocklist(skipPatterns, a.dependency?.manifest_path))
        .filter(a => a.security_vulnerability?.first_patched_version?.identifier)

      // Resolve GitHub usernames for alert assignment (before Slack name conversion)
      const githubMaintainers = (props.maintainers || '').toLowerCase().split(',').filter(Boolean)
        .map(m => options.elected_maintainers[m] || m)

      // Remove duplicates
      const uniqueGithubMaintainers = Array.from(new Set(githubMaintainers))

      // Convert to Slack handles for the message
      let maintainers = uniqueGithubMaintainers
        .map(m => githubToSlack[m] ? githubToSlack[m] : `@${m}`)

      // remove duplicates
      maintainers = Array.from(new Set(maintainers))

      if (alerts.length > 0) {
        if (debug) { console.log(`alerts len: ${alerts.length}`) }

        // Assign maintainers to each alert via the
        // GitHub Dependabot alert assignees API.
        if (assignMaintainers && uniqueGithubMaintainers.length > 0) {
          for (const alert of alerts) {
            try {
              if (debug) {
                console.log(
                  'Would assign ' +
                  uniqueGithubMaintainers.join(', ') +
                  ` to alert #${alert.number}` +
                  ` in ${org}/${repo.name}`
                )
              } else {
                const { assigned, dropped } = await assignDependabotAlert({
                  github,
                  owner: org,
                  repo: repo.name,
                  alertNumber: alert.number,
                  assignees: uniqueGithubMaintainers,
                  headers: {
                    'X-GitHub-Api-Version':
                      '2022-11-28'
                  }
                })
                if (dropped.length > 0) {
                  console.log(
                    'Dropping unpermitted assignee ' +
                    dropped.join(', ') +
                    ` from alert #${alert.number}` +
                    ` in ${org}/${repo.name}`
                  )
                }
                if (assigned.length === 0) {
                  console.log(
                    'No permitted assignees remain for' +
                    ` alert #${alert.number}` +
                    ` in ${org}/${repo.name}; skipping assignment`
                  )
                }
                // Small delay to avoid hitting
                // GitHub secondary rate limits.
                await new Promise(
                  resolve => setTimeout(resolve, 200)
                )
              }
            } catch (assignErr) {
              console.error(
                'Failed to assign maintainers to' +
                ` alert #${alert.number}` +
                ` in ${org}/${repo.name}:` +
                ` ${assignErr.message}`
              )
            }
          }
        }

        const { message: msg, total: issueCount, critical: critLen } =
          buildRepoMessage({ alerts })

        // The cc line is kept out of `message` on purpose:
        // it has to be posted through Slack's raw mrkdwn
        // path, because the markdown-to-blocks conversion
        // escapes `<@U123>` mentions into `&lt;@U123&gt;`
        // and nobody gets notified. Posting it last also
        // keeps it to a single notification per thread.
        const cc = buildCcLine(maintainers, defaultContact)

        messages.push({
          repo: `${org}/${repo.name}`,
          message: msg,
          cc,
          total: issueCount,
          critical: critLen,
          alerts,
          kevCves: await loadKev()
        })
        nudged++
        alertsTotal += alerts.length
      }
    } catch (e) {
      errored++
      console.error(e)
    }
  }

  // Always visible, even without debug: a run that silently
  // scanned 0 repos or swallowed every fetch error (restricted
  // token, transient API failure) would otherwise look
  // identical to a run that legitimately found nothing.
  console.log(
    `nudge summary: scanned=${scanned} repos, ` +
    `nudged=${nudged} (${alertsTotal} alerts), errored=${errored}`
  )

  // Only singleOutputMessage flattens the result: debug must
  // not change the return type, or the per-repo caller ends
  // up iterating the characters of a string.
  // The flattened form has no thread parent to carry the
  // summary, so it gets one prepended per repo.
  if (singleOutputMessage) {
    return messages
      .map(m =>
        buildParentText(m) + '\n\n---\n\n' + m.message + m.cc
      )
      .join('\n\n')
  } else {
    return messages
  }
}
