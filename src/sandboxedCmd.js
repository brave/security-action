// Builds a shell command that runs `cmd` inside the Landlock wrapper.
//
// The action tree is mounted read-only (git metadata writable so local git
// operations can update refs/worktrees), listed dirs get read or write+exec
// rights, and egress stays denied unless `egress` opens TLS 443. The payload
// is always wrapped in `bash -c` with POSIX single-quote escaping so shell
// syntax (cd, pipes, redirects) survives the wrapper hop.
export default function buildSandboxedCmd ({
  actionPath,
  cmd,
  writeDirs = [],
  readDirs = [],
  egress = false,
  strict = false,
  gitGrant = true
}) {
  const grants = [
    `bash ${actionPath}/scripts/with-sandbox.sh`,
    '--ignore-missing'
  ]
  // The triage exec tool runs model-authored commands: an unsandboxed
  // fallback would execute attacker-steered shell code with runner env.
  if (strict) grants.push('--strict')
  // read-only action tree, but git metadata writable (refs, worktrees)
  grants.push(`--ro "${actionPath}"`)
  if (gitGrant) grants.push(`--rwx "${actionPath}/.git"`)
  for (const dir of readDirs) grants.push(`--ro "${dir}"`)
  for (const dir of writeDirs) grants.push(`--rwx "${dir}"`)
  // actions/checkout writes a git credential include into $RUNNER_TEMP and
  // links it from .git/config; sandboxed git ops on the checkout die with
  // "fatal: bad config line" when the include is unreadable. The triage exec
  // tool (gitGrant: false) must not read it — the credential include IS a
  // secret.
  if (process.env.RUNNER_TEMP && gitGrant) grants.push(`--ro "${process.env.RUNNER_TEMP}"`)
  grants.push(
    // git opens /dev/null O_RDWR for its pager plumbing.
    '--rw /dev/null',
    '--rox /usr',
    '--rox /lib',
    '--rox /lib64',
    '--ro /etc',
    // /run: the runner resolv.conf is a symlink into /run/systemd/resolve;
    // DNS fails without a read grant there.
    '--ro /run'
  )
  if (egress) grants.push('--connect-tcp 443')
  const payload = `bash -c '${cmd.replace(/'/g, '\'\\\'\'')}'`
  grants.push('--', payload)
  return grants.join(' ')
}
