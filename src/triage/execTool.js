import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import buildSandboxedCmd from '../sandboxedCmd.js'

/**
 * Exec tool for the triage agent: runs a shell command inside the Landlock
 * wrapper (scripts/with-sandbox.sh via buildSandboxedCmd).
 *
 * Hard guarantees requested for the triage path:
 * - no network: egress stays false, no --connect-tcp grant is emitted
 * - no environment passthrough: the child gets only PATH/TMPDIR/HOME (or the
 *   given allowlist), so action secrets never reach agent-run commands
 * - meaningful grants: the repo workspace read-only, the action tree
 *   read-only, a scratch directory read-write for temp files
 * - no git metadata: landrun grants are additive, so instead of granting the
 *   whole repo (which includes .git/config and its checkout credential
 *   extraheader) the repo's top-level entries are granted individually and
 *   .git is skipped
 * - strict: the wrapper must fail closed when Landlock is unavailable, never
 *   degrade to unsandboxed execution of model-authored commands
 *
 * Non-zero exits and timeouts are reported as tool output (the agent can
 * observe and recover); spawn failures fail the tool call.
 */
export function createExecTool ({
  repoRoot,
  actionPath,
  scratchDir,
  envAllowlist = ['PATH', 'TMPDIR', 'HOME'],
  timeoutMs = 10000,
  maxOutputChars = 20000,
  fsi = fs,
  spawnImpl = spawn
}) {
  if (!repoRoot || !actionPath || !scratchDir) {
    throw new Error('exec tool requires repoRoot, actionPath and scratchDir')
  }
  // Per-entry read grants let us exclude .git (Landlock has no negative
  // grants). Granting the repo root wholesale would expose .git/config and
  // its checkout credential extraheader to model-authored commands.
  const readDirs = fsi.readdirSync(repoRoot)
    .filter((entry) => entry !== '.git')
    .map((entry) => path.join(repoRoot, entry))
  return async function exec (command) {
    if (!command || typeof command !== 'string') {
      throw new Error('exec requires a command')
    }
    const sandboxCmd = buildSandboxedCmd({
      actionPath,
      cmd: command,
      readDirs,
      writeDirs: [scratchDir],
      egress: false,
      strict: true,
      gitGrant: false
    })
    const env = {}
    for (const key of envAllowlist) {
      if (process.env[key] !== undefined) env[key] = process.env[key]
    }
    // Runners may not export TMPDIR; temp files must land in the rwx scratch
    // grant anyway (Landlock blocks writes elsewhere), so force it.
    env.TMPDIR = scratchDir
    let child
    try {
      // detached + process-group kill: SIGKILL on bash alone leaves landrun
      // and the payload holding the stdout/stderr pipes open, and 'close'
      // waits on those pipes — a hung grandchild would stall CI forever.
      child = spawnImpl('bash', ['-c', sandboxCmd], { cwd: repoRoot, env, detached: true })
    } catch (err) {
      throw new Error(`exec failed: ${err.message}`)
    }
    let out = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { out += d })
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {
        child.kill('SIGKILL')
      }
    }, timeoutMs)
    const code = await new Promise((resolve) => {
      child.on('error', (err) => resolve(err))
      // 'exit' fires when bash dies; grandchildren may outlive the pipes.
      child.on('exit', (c) => resolve(c))
    })
    clearTimeout(timer)
    if (code instanceof Error) {
      throw new Error(`exec failed: ${code.message}`)
    }
    if (out.length > maxOutputChars) out = out.slice(0, maxOutputChars) + '\n[truncated]'
    if (timedOut) out += `\ntimed out after ${timeoutMs}ms`
    if (typeof code === 'number' && code !== 0) out += `\nexit code ${code}`
    return out
  }
}
