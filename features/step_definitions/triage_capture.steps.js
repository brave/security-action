import { Then } from '@cucumber/cucumber'
import assert from 'node:assert/strict'
import fs from 'node:fs'

Then('the {word} cmd embeds a category comment with {string}', function (runner, fragment) {
  const cmd = this.runners[runner].cmd
  const comment = /<!-- Category:[^>]*-->/.exec(cmd)?.[0]
  assert.ok(comment, `${runner} cmd should carry a Category comment`)
  assert.ok(comment.includes(fragment), `Category comment should embed ${fragment}`)
})

Then('the {word} cmd does not tee a slim jsonl side channel', function (runner) {
  const cmd = this.runners[runner].cmd
  assert.ok(!cmd.includes('slim.jsonl'), `${runner} cmd should not write a slim jsonl side channel`)
  assert.ok(!cmd.includes('| tee'), `${runner} cmd should not tee any side channel`)
})

Then('the reviewdog script calls the triage filter for {string} before post-findings', function (runner) {
  const script = fs.readFileSync('assets/reviewdog.sh', 'utf8')
  // The script loops over RUNNERS; the call is generic "$runner". Assert the
  // runner is in the loop list and the generic call precedes post-findings.
  const runnersDecl = script.match(/RUNNERS="([^"]*)"/)
  assert.ok(runnersDecl, 'reviewdog.sh must declare RUNNERS')
  assert.ok(runnersDecl[1].split(/\s+/).includes(runner), `runner ${runner} must be in RUNNERS`)
  const needle = 'triage-filter.sh" "$' + 'runner" "$' + 'runner.log"'
  const filterIdx = script.indexOf(needle)
  const postIdx = script.indexOf('post-findings.sh')
  assert.ok(filterIdx >= 0, 'reviewdog.sh should call triage-filter.sh in the runner loop')
  assert.ok(postIdx > filterIdx, 'triage filter must run before post-findings')
})

Then('the triage filter call is fail-open', function () {
  const script = fs.readFileSync('assets/reviewdog.sh', 'utf8')
  assert.ok(script.includes('triage-filter.sh" "$runner" "$runner.log" --workspace "${' + 'GITHUB_WORKSPACE:-$PWD}" || true'), 'triage filter call must be fail-open and get an explicit workspace')
  assert.ok(!script.includes('"$SCRIPTPATH/$runner.log"'), 'triage filter must read the cwd-relative log, not a nonexistent SCRIPTPATH copy')
})

Then('the triage filter wrapper forwards the workspace to the filter', function () {
  const script = fs.readFileSync('assets/reviewdog/triage-filter.sh', 'utf8')
  assert.ok(script.includes('--workspace'), 'wrapper must parse the --workspace flag')
  assert.match(script, /--workspace "\$WORKSPACE"/, 'node call must receive the parsed workspace')
})

Then('the triage filter wrapper has the executable bit set', function () {
  const mode = fs.statSync('assets/reviewdog/triage-filter.sh').mode
  assert.ok(mode & 0o111, 'triage-filter.sh should be executable')
})
