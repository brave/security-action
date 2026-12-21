// Shared identity and write helpers for the weekly Dependabot
// nudge threads. Both the posting path (postNudgeThreads.js)
// and the refresh path (refreshNudgeThread.js) build threads
// through these, so the metadata contract and the reply shape
// have a single owner.

import { messageToBlocks } from './sendSlackMessage.js'
import { pace } from './slackUtils.js'
import {
  ageReactionForAlerts,
  criticalReactionForAlerts,
  exploitedReactionForAlerts
} from './dependabotConstants.js'

export const PARENT_EVENT_TYPE = 'dependabot-nudge-repo-parent'
export const ALERTS_EVENT_TYPE = 'dependabot-nudge-alerts'
export const CC_EVENT_TYPE = 'dependabot-nudge-cc'

// Find the newest nudge parent for a repo among messages
// already fetched from the channel. When weekId is given,
// only that week's parent matches.
export function findRepoParent (messages, repoFullName, weekId = null) {
  return messages
    .filter(m =>
      m.metadata?.event_type === PARENT_EVENT_TYPE &&
      m.metadata?.event_payload?.repo === repoFullName &&
      (weekId === null ||
        m.metadata?.event_payload?.weekId === weekId))
    .sort((a, b) => parseFloat(b.ts) - parseFloat(a.ts))[0]
}

// Render one findings chunk into Slack blocks. Dev-dependency
// entries (their chunk carries the ' (dev)' marker) render as
// context blocks — small grey text — so a dev alert is visually
// distinct from a runtime one at a glance. Used by both the
// posting path and the refresh path so a rewritten reply keeps
// the exact style it was first posted with.
export async function nudgeReplyBlocks (chunk) {
  const blocks = await messageToBlocks(chunk)
  if (!chunk.includes('(dev)')) return blocks
  return blocks.map(block => ({
    type: 'context',
    elements: [{ type: 'mrkdwn', text: block.text?.text || '' }]
  }))
}

// Post one findings chunk as a thread reply. Used by both the
// posting path and the refresh path so an appended reply is
// shaped exactly like one from the original run.
export async function postAlertReply (
  web, channelId, parentTs, chunk, repoFullName
) {
  return web.chat.postMessage({
    channel: channelId,
    thread_ts: parentTs,
    username: 'dependabot',
    text: 'dependabot alert',
    link_names: true,
    unfurl_links: true,
    unfurl_media: true,
    blocks: await nudgeReplyBlocks(chunk),
    metadata: {
      event_type: ALERTS_EVENT_TYPE,
      event_payload: { repo: repoFullName, kind: 'alerts' }
    }
  })
}

// Post the maintainer cc as the thread's final reply. The cc
// is sent as raw mrkdwn text rather than through the
// markdown-to-blocks conversion, which escapes '<@U123>'
// mentions and silently drops the notification. The reply is
// the thread's single notification and doubles as its
// completion marker, so it only lands once every other write
// is known to have succeeded.
export async function postCcReply (
  web, channelId, parentTs, cc, repoFullName
) {
  return web.chat.postMessage({
    channel: channelId,
    thread_ts: parentTs,
    username: 'dependabot',
    text: cc,
    link_names: true,
    unfurl_links: true,
    unfurl_media: true,
    blocks: [{
      type: 'section',
      text: { type: 'mrkdwn', text: cc }
    }],
    metadata: {
      event_type: CC_EVENT_TYPE,
      event_payload: { repo: repoFullName, kind: 'cc' }
    }
  })
}

// Slack reaction API error code: the WebClient throws
// WebAPIPlatformError carrying the code in err.data.error;
// mocks may throw anything with the same shape or a plain
// message.
const slackErrorCode = err => err?.data?.error || err?.message

// missing_scope on reactions.add/remove means the bot token
// lacks reactions:write; it fails for every repo in the run,
// so warn once instead of once per thread.
let missingScopeWarned = false
const warnMissingScopeOnce = code => {
  if (code === 'missing_scope' && !missingScopeWarned) {
    missingScopeWarned = true
    console.error(
      'Slack token lacks reactions:write; ' +
      'skipping parent reactions for this run'
    )
  }
}

// Test and automation seam: the once-per-run warning is module
// state, so callers embedding several runs in one process (tests,
// long-lived workers) reset it between runs.
export function resetMissingScopeWarning () {
  missingScopeWarned = false
}

// Shared body of the message-reaction write loops. Best-effort:
// the tolerated Slack code (already_reacted when adding,
// no_reaction when removing) counts as success because the
// reaction is already in the desired state; any other failure
// (missing reactions:write scope, rate limit, deleted message)
// is logged and swallowed so the caller's thread still
// completes. @returns the reaction names that ended up applied.
async function writeMessageReactions ({
  write,
  names,
  toleratedCode,
  debug,
  describe,
  afterEach = null
}) {
  const settled = []
  for (const name of names) {
    // A missing reactions:write scope fails every following
    // write too: stop early instead of paying a paced failure
    // per remaining name (and per repo).
    if (missingScopeWarned) break
    try {
      const res = await write(name)
      // Mocks and raw clients may answer ok:false without throwing.
      if (res && res.ok === false && res.error !== toleratedCode) {
        console.error(`${describe.fail(name)}: ${res.error}`)
        warnMissingScopeOnce(res.error)
        if (res.error === 'missing_scope') break
        continue
      }
      if (debug) {
        console.log(describe.ok(name))
      }
      settled.push(name)
    } catch (err) {
      const code = slackErrorCode(err)
      if (code === toleratedCode) {
        settled.push(name)
        continue
      }
      console.error(`${describe.fail(name)}: ${code}`)
      warnMissingScopeOnce(code)
      if (code === 'missing_scope') break
    } finally {
      // Pace after every settled write, not only successes: a
      // rate-limited reaction must not cascade into the next
      // add/remove either.
      if (afterEach) {
        await afterEach()
      }
    }
  }
  return settled
}

// Set the alert-age, critical and exploited reactions on a freshly
// posted nudge message — the thread parent or one alert reply —
// computed from that message's alerts: exclamation past 3 weeks,
// bangbang past 6, fire for any open critical alert, boom for a
// known-exploited one (CVE in the KEV catalog or EPSS at or above
// the threshold). All three kinds are independent, so a message
// can carry up to three reactions. Best-effort: a failed write
// (missing reactions:write scope, rate limit, deleted message) is
// logged and swallowed so the thread still completes;
// already_reacted counts as success. Called once per new message,
// after the thread is otherwise complete — the normal refresh
// path leaves the posted reactions alone unless a reaction is
// missing; only the silent reconcile run may clear ones the
// remaining alerts no longer justify.
// `names` overrides the computed list: the reply-sync path passes
// only the names actually missing, so a refresh can re-check a
// reply without re-writing what is already on it.
// @returns {Promise<string[]>} the reaction names applied,
//   possibly empty when no tier applies or the writes failed.
export async function postMessageReactions (
  web, channelId, messageTs, alerts,
  {
    now = undefined, debug = false, kevCves = new Set(),
    afterEach = null, names: forcedNames = null
  } = {}
) {
  const names = forcedNames || [
    ageReactionForAlerts(alerts, now),
    criticalReactionForAlerts(alerts),
    exploitedReactionForAlerts(alerts, kevCves)
  ].filter(Boolean)
  return writeMessageReactions({
    write: name => web.reactions.add({
      channel: channelId, timestamp: messageTs, name
    }),
    names,
    afterEach,
    toleratedCode: 'already_reacted',
    debug,
    describe: {
      ok: name => `reacted ${name} to message ts=${messageTs}`,
      fail: name => `failed to react ${name} to message ts=${messageTs}`
    }
  })
}

// Remove reactions from a nudge message. Best-effort inverse of
// postMessageReactions, used by the reconcile paths to clear
// reactions that no longer match the remaining alerts:
// no_reaction (Slack) counts as success, other failures are
// logged and swallowed. `pace: true` sleeps after every
// settled removal (not only successes) — writes are
// rate-limited, and the reconcile path removes several names
// at once.
// @returns {Promise<string[]>} the reaction names removed.
export async function removeMessageReactions (
  web, channelId, messageTs, names,
  { debug = false, pace: shouldPace = false } = {}
) {
  return writeMessageReactions({
    write: name => web.reactions.remove({
      channel: channelId, timestamp: messageTs, name
    }),
    names: names || [],
    toleratedCode: 'no_reaction',
    debug,
    afterEach: shouldPace ? () => pace() : null,
    describe: {
      ok: name => `removed ${name} from message ts=${messageTs}`,
      fail: name => `failed to remove ${name} from message ts=${messageTs}`
    }
  })
}
