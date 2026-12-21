// Keep an existing nudge thread in sync with reality.
//
// When some of a repo's alerts get dismissed or fixed but
// others remain, the thread would otherwise keep showing
// the resolved ones and a stale count. This re-renders the
// remaining alerts and edits the messages in place.
//
// chat.update is a revision, not a delivery, so refreshing a
// thread never re-notifies the maintainers tagged in it.
//
// If nothing remains, the whole thread (replies then parent)
// is deleted so the channel does not keep an empty shell.
// Human replies cannot be removed by this bot, so a thread
// with discussion is kept and only the bot's messages are
// cleared.

import {
  buildRepoMessage,
  buildParentBlocks,
  groupAlerts,
  parentCcLine
} from './dependabotNudge.js'
import {
  AGE_REACTIONS,
  BOOM_REACTION,
  CRITICAL_REACTION,
  ageReactionForAlerts,
  criticalReactionForAlerts,
  exploitedReactionForAlerts,
  runtimeAlerts
} from './dependabotConstants.js'
import {
  findRepoParent,
  nudgeReplyBlocks,
  postAlertReply,
  postCcReply,
  postMessageReactions,
  removeMessageReactions
} from './nudgeThread.js'
import {
  chunkNudgeMessage,
  fetchThreadReplies,
  isBotOwned,
  pace
} from './slackUtils.js'

// Compare rendered content, ignoring the block_id values
// Slack assigns on post, so unchanged threads are left
// alone instead of being rewritten on every run.
function blocksSignature (blocks) {
  return (blocks || [])
    .map(b => `${b.type}:${b.text?.text || ''}`)
    .join('\n')
}

// Tear down a thread whose alerts are all gone. Bot replies
// are deleted first; the parent goes last so Slack does not
// leave replies behind a "message deleted" placeholder. When
// the thread has conversation this bot cannot delete (human
// or other-app replies), the parent stays and is zeroed
// instead so the discussion is not orphaned.
async function deleteThread ({
  web, channelId, parent, replies, repoFullName, debug
}) {
  const others = (replies || []).filter(m => m.ts !== parent.ts)
  const conversation =
    others.filter(m => !isBotOwned(m, parent.bot_id))
  const managed =
    others.filter(m => isBotOwned(m, parent.bot_id))
  const keepParent = conversation.length > 0

  if (debug) {
    console.log(
      `refresh: would clear thread ${parent.ts} ` +
      `(${managed.length} bot repl(ies), ` +
      `${conversation.length} to keep)`
    )
    return { touched: managed.length, ok: true }
  }

  let touched = 0
  for (const m of managed) {
    try {
      if (touched > 0) await pace()
      await web.chat.delete({ channel: channelId, ts: m.ts })
      touched++
    } catch (err) {
      console.error(
        `refresh: failed to delete ts=${m.ts}: ${err.message}`
      )
      // Leave the rest (and the parent) in place so nothing
      // is orphaned; the next run retries the thread.
      return { touched, ok: false }
    }
  }

  try {
    // Pace the parent write off the last deletion so it is
    // not rejected as a duplicate.
    if (touched > 0) await pace()
    if (keepParent) {
      await web.chat.update({
        channel: channelId,
        ts: parent.ts,
        text: 'dependabot alert',
        blocks: await buildParentBlocks({
          repo: repoFullName, total: 0, critical: 0
        })
      })
    } else {
      await web.chat.delete({ channel: channelId, ts: parent.ts })
    }
    touched++
  } catch (err) {
    const what = keepParent ? 'update' : 'delete'
    console.error(
      `refresh: failed to ${what} parent ts=${parent.ts}: ` +
      err.message
    )
    return { touched, ok: false }
  }

  return { touched, ok: true }
}

// Keep one alert reply's reactions in sync with the package
// group it now renders. The reply is associative: its emoji
// describe the findings in that reply, so a rewritten reply
// must not keep reactions its new alerts no longer earn.
// Removals mirror the parent's downgrade-only rule (a lower
// age tier stays until the weekly post re-sets it; an unknown
// KEV catalog keeps a boom the alerts could justify), while a
// notify-mode refresh also adds the reactions the group earns.
// Notify mode is an upgrade moment: a lower age tier goes when
// the group now earns a higher one, so the reply ends on
// exactly the expected tier instead of stacking both. Writes
// are minimal: only names missing from the reply are added,
// and a reply that already carries everything expected is
// left untouched. Silent runs never add: replies that grew
// wait for the weekly nudge.
// Best-effort like every reaction write: a failed read defers
// the sync (no removals AND no adds) to the next daily run.
async function syncReplyReactions ({
  web, channelId, ts, group, silent, now, kevCves, debug
}) {
  const kev = kevCves instanceof Set ? kevCves : new Set()
  const expected = [
    ageReactionForAlerts(group, now || undefined),
    criticalReactionForAlerts(group),
    exploitedReactionForAlerts(group, kev)
  ].filter(Boolean)
  // An unknown catalog is not an empty one: when the KEV feed
  // could not be fetched, a boom the alerts could justify must
  // stay — clearing retries on the next daily run.
  const kevUnknown = !(kevCves instanceof Set) &&
    group.some(a => a?.security_advisory?.cve_id || a?.cve_id)

  let present = []
  try {
    const res = await web.reactions.get({
      channel: channelId, timestamp: ts
    })
    // Mocks and raw clients may answer ok:false without
    // throwing: a failed read must not look like "no
    // reactions" and strip every reply reaction. Defer the
    // whole sync — removing AND adding on a failed read
    // would act on a guess.
    if (res?.ok === false) {
      console.error(
        `refresh: failed to read reactions on ts=${ts}: ${res.error}`
      )
      return
    }
    present = (res?.message?.reactions || []).map(r => r.name)
  } catch (err) {
    console.error(
      `refresh: failed to read reactions on ts=${ts}: ` +
      (err?.data?.error || err?.message)
    )
    return
  }

  const ageRank = name =>
    AGE_REACTIONS.findIndex(tier => tier.name === name) + 1
  const expectedAge = expected.find(name => ageRank(name) > 0) || null
  const expectedAgeRank = expectedAge ? ageRank(expectedAge) : 0
  const candidates = [
    ...AGE_REACTIONS.map(tier => tier.name),
    CRITICAL_REACTION,
    BOOM_REACTION
  ]
  const stale = candidates.filter(name => {
    if (!present.includes(name)) return false
    const rank = ageRank(name)
    if (rank > 0) {
      // Both modes drop a tier the remaining alerts outgrew
      // (the rank sits above the one the alerts still earn).
      // Only notify mode drops a lower tier — it adds the
      // higher one right after, so the tier never disappears;
      // silent mode keeps the lower tier (downgrade-only)
      // until the weekly post re-sets the full tier.
      return silent ? rank > expectedAgeRank : rank !== expectedAgeRank
    }
    return name === BOOM_REACTION
      ? !kevUnknown && !expected.includes(name)
      : !expected.includes(name)
  })
  if (stale.length > 0) {
    await removeMessageReactions(web, channelId, ts, stale, { debug, pace: true })
  }
  const missing = expected.filter(name => !present.includes(name))
  if (!silent && missing.length > 0) {
    await postMessageReactions(
      web, channelId, ts, group,
      {
        now: now || undefined,
        debug,
        kevCves: kev,
        afterEach: () => pace(),
        names: missing
      }
    )
  }
}

// Refresh one repo's thread against its current alerts.
//
// @param {object} opts
// @param {object} opts.web           - Slack WebClient
// @param {string} opts.channelId     - Slack channel ID
// @param {object[]} opts.messages    - Channel history
// @param {string} opts.repoFullName  - 'org/repo'
// @param {object[]} opts.alerts      - Qualifying open alerts
// @param {string} [opts.providedCc]  - This run's maintainer
//   cc line, used when the thread carries none anywhere
//   (an earlier run failed before the parent edit landed)
// @param {boolean} [opts.silent] - Maintenance mode between
//   weekly nudges: a completed thread (its cc reply landed)
//   never grows, because thread replies notify everyone
//   following the thread. Alerts added mid-week stay hidden
//   until the next weekly nudge renders them, while the
//   parent's count keeps tracking every open alert. An
//   incomplete thread is still finished off: that completes
//   the original send rather than adding a second one. In
//   silent mode stale parent reactions are also cleared: an
//   age tier or fire reaction the remaining alerts no longer
//   justify is removed (never added — the next weekly nudge
//   re-sets the full tier).
// @param {boolean} [opts.debug]
// @param {string} [opts.weekId] - When set, only the thread for
//   this ISO week is considered: runs between weekly nudges must
//   never reach across the week boundary, or a Monday-morning
//   reconcile would append to the previous week's thread instead
//   of leaving it for the new week's nudge.
// @param {Date} [opts.now] - Injected clock for the alert-age
//   recomputation when clearing reactions; defaults to now.
// @returns {Promise<{touched: number, ok: boolean}>}
//   touched - messages written; ok - false when any write
//   failed, so callers do not mark the thread complete on
//   top of stale content.
export default async function refreshNudgeThread ({
  web,
  channelId,
  messages = [],
  repoFullName,
  alerts = [],
  providedCc = null,
  silent = false,
  weekId = null,
  now = null,
  // Null means "unknown" (no catalog fetched): the silent
  // reconcile then keeps any boom the alerts could justify
  // instead of trusting an outage to be an empty catalog.
  kevCves = null,
  debug = false
}) {
  debug = debug === 'true' || debug === true

  const parent = findRepoParent(messages, repoFullName, weekId)
  if (!parent) {
    if (debug) {
      console.log(
        `refresh: no nudge thread found for ${repoFullName}`
      )
    }
    return { touched: 0, ok: true }
  }

  const thread = await fetchThreadReplies(
    web, channelId, parent.ts
  )

  const { message, total, critical } =
    buildRepoMessage({ alerts })
  let chunks = chunkNudgeMessage(message)
  // One chunk per package group: the reply at index i renders
  // groups[i], so the reply's reactions come from that group.
  // The pairing is structural (both are derived from the same
  // alerts in the same order), but a drift would put emoji on
  // the wrong vulnerability — so reaction writes only happen
  // while the counts agree.
  const groups = groupAlerts(alerts)
  const aligned = chunks.length === groups.length

  // No alerts left: tear the thread down, or zero the parent
  // when its discussion has to stay.
  if (chunks.length === 0) {
    return deleteThread({
      web, channelId, parent, replies: thread, repoFullName, debug
    })
  }

  // Only the detail replies are rewritten. The cc reply is
  // left alone: it carries the mentions and its content
  // does not depend on which alerts are still open. Human
  // replies in the thread are ignored the same way.
  const details = thread.filter(m =>
    m.ts !== parent.ts &&
    m.metadata?.event_payload?.kind === 'alerts'
  )
  const ccReply = thread.find(m =>
    m.ts !== parent.ts &&
    m.metadata?.event_payload?.kind === 'cc'
  )
  // The parent keeps its cc until the cc reply lands: the
  // posted reply is authoritative (it is what notified),
  // then the parent's inline cc, then this run's cc line
  // for threads whose earlier run failed before the parent
  // edit landed.
  const cc = ccReply?.text ||
    parentCcLine(parent.blocks) ||
    providedCc

  if (debug) {
    console.log(
      `refresh: ${repoFullName} -> ${total} alert(s), ` +
      `${chunks.length} chunk(s) over ${details.length} ` +
      'existing repl(ies)'
    )
    return { touched: chunks.length + details.length, ok: true }
  }

  // Between weekly nudges a completed thread must not grow:
  // every thread reply notifies the maintainers following it,
  // so a daily reconcile appending newly created alerts would
  // turn one weekly ping into an unprompted second wave. Cap
  // the replies at what the thread already shows instead; the
  // next weekly nudge renders the new alerts. The parent's
  // count stays current regardless: it tracks every open
  // alert, and chat.update is a revision, not a delivery, so
  // rewrites, deletions and count fixes never re-notify.
  if (silent && ccReply && chunks.length > details.length) {
    chunks = chunks.slice(0, details.length)
  }

  let touched = 0
  let ok = true

  // Rewrite the detail replies that are still needed, then keep
  // each reply's reactions in sync with the group it renders.
  for (let i = 0; i < chunks.length && i < details.length; i++) {
    try {
      const blocks = await nudgeReplyBlocks(chunks[i])

      // Nothing changed for this reply: leave the blocks as
      // they are — the reaction sync below still runs, since
      // reactions can drift even when the content does not.
      if (
        blocksSignature(blocks) !==
        blocksSignature(details[i].blocks)
      ) {
        await web.chat.update({
          channel: channelId,
          ts: details[i].ts,
          text: 'dependabot alert',
          blocks
        })
        touched++
        await pace()
      }

      if (aligned) {
        await syncReplyReactions({
          web,
          channelId,
          ts: details[i].ts,
          group: groups[i] || [],
          silent,
          now,
          kevCves,
          debug
        })
      }
    } catch (err) {
      ok = false
      console.error(
        `refresh: failed to update ts=${details[i].ts}: ` +
        err.message
      )
    }
  }

  // More chunks than replies means alerts were added since
  // the thread was created; append the remainder so nothing
  // is hidden behind a count that claims otherwise. A silent
  // refresh never reaches this loop for a completed thread:
  // its visible chunks are capped at the existing replies.
  // An appended reply is associative too: it carries the
  // reactions its own package group earns.
  for (let i = details.length; i < chunks.length; i++) {
    try {
      const reply = await postAlertReply(
        web, channelId, parent.ts, chunks[i], repoFullName
      )
      touched++
      await pace()
      if (reply?.ts && aligned && groups[i]) {
        await postMessageReactions(
          web, channelId, reply.ts, groups[i],
          {
            now: now || undefined,
            debug,
            kevCves: kevCves instanceof Set ? kevCves : new Set(),
            afterEach: () => pace()
          }
        )
      }
    } catch (err) {
      ok = false
      console.error(
        `refresh: failed to append chunk ${i} to ` +
        `${repoFullName}: ${err.message}`
      )
    }
  }

  // Drop the replies that are no longer needed because
  // alerts were resolved. If this was the last findings
  // message, the whole thread is already handled above.
  for (let i = chunks.length; i < details.length; i++) {
    try {
      await web.chat.delete({
        channel: channelId, ts: details[i].ts
      })
      touched++
      await pace()
    } catch (err) {
      ok = false
      console.error(
        `refresh: failed to delete ts=${details[i].ts}: ` +
        err.message
      )
    }
  }

  // Correct the count on the thread parent and keep the
  // maintainers visible in the channel overview. Editing
  // does not re-notify.
  try {
    const parentBlocks = await buildParentBlocks({
      repo: repoFullName, total, critical, cc
    })
    if (blocksSignature(parentBlocks) !== blocksSignature(parent.blocks)) {
      await web.chat.update({
        channel: channelId,
        ts: parent.ts,
        text: 'dependabot alert',
        blocks: parentBlocks
      })
      touched++
    }
  } catch (err) {
    ok = false
    console.error(
      `refresh: failed to update parent ts=${parent.ts}: ` +
      err.message
    )
  }

  // The cc reply is the thread's completion marker: when an
  // earlier run failed to post it, complete the thread now
  // so the maintainers still get their single ping.
  if (!ccReply && cc) {
    try {
      await postCcReply(web, channelId, parent.ts, cc, repoFullName)
      touched++
      await pace()
    } catch (err) {
      ok = false
      console.error(
        `refresh: failed to post cc reply for ${repoFullName}: ` +
        err.message
      )
    }
  }

  // Clear reactions the remaining alerts no longer justify:
  // the silent reconcile path may only downgrade, never add —
  // the next weekly nudge re-sets the full tier on a fresh
  // parent. Fire and boom go when the current alerts lost the
  // signal they mark; an age tier only goes when it sits ABOVE
  // the tier the remaining alerts still earn — a lower tier is
  // stale but harmless, and removing it (e.g. exclamation once
  // the oldest alert crosses 6 weeks) would leave the parent
  // with no age reaction at all until the weekly post.
  // Only clear on a healthy refresh: failed writes above mean
  // the thread is mid-recovery; clearing is best-effort anyway
  // and retries on the next daily run.
  if (silent && ok) {
    const expectedAge = ageReactionForAlerts(alerts, now || undefined)
    const expectedCritical = criticalReactionForAlerts(alerts)
    const expectedExploited = exploitedReactionForAlerts(alerts, kevCves)
    // An unknown catalog is not an empty one: when the KEV feed
    // could not be fetched, a boom the runtime alerts could
    // justify must stay — clearing retries on the next daily
    // run. Dev-only CVEs hold no boom either way.
    const kevUnknown = !(kevCves instanceof Set) &&
      runtimeAlerts(alerts).some(a => a?.security_advisory?.cve_id || a?.cve_id)
    const ageRank = name =>
      AGE_REACTIONS.findIndex(tier => tier.name === name) + 1
    const expectedAgeRank = expectedAge ? ageRank(expectedAge) : 0
    const stale = [
      ...AGE_REACTIONS.map(tier => tier.name),
      CRITICAL_REACTION,
      BOOM_REACTION
    ].filter(name =>
      AGE_REACTIONS.some(tier => tier.name === name)
        ? ageRank(name) > expectedAgeRank
        : name === BOOM_REACTION
          ? !kevUnknown && name !== expectedExploited
          : name !== expectedCritical
    )
    // Nothing can be stale when the remaining alerts justify
    // every candidate: skip the read entirely.
    if (stale.length === 0) {
      return { touched, ok }
    }
    // Only remove reactions the parent actually carries: a
    // fresh parent carries none, and every removal is a
    // rate-limited write worth pacing. A failed read removes
    // nothing — clearing retries on the next daily run.
    let present = []
    try {
      const res = await web.reactions.get({
        channel: channelId, timestamp: parent.ts
      })
      // Mocks and raw clients may answer ok:false without
      // throwing: a failed read must not look like "no
      // reactions" and strip every parent reaction.
      present = res?.ok === false
        ? []
        : (res?.message?.reactions || []).map(r => r.name)
    } catch (err) {
      console.error(
        `refresh: failed to read reactions on ts=${parent.ts}: ` +
        (err?.data?.error || err?.message)
      )
    }
    const targets = stale.filter(name => present.includes(name))
    if (targets.length > 0) {
      await removeMessageReactions(
        web, channelId, parent.ts, targets, { debug, pace: true }
      )
    }
  }

  return { touched, ok }
}
