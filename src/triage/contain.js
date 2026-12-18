// Shared path-containment guard for model-supplied paths.
//
// Harness tools (view/grep/find) and the reachability tool both accept file
// paths chosen by the model, so the same rules apply everywhere:
//  - no absolute paths, no `..` segments (../../proc/self/environ leaks the
//    runner environment), no `.git` metadata (.git/config holds the
//    checkout's credential extraheader)
//  - when the fsi surface exposes realpathSync, the resolved target must stay
//    inside the resolved repo root (committed symlinks can point anywhere)
//  - realpath containment alone is not enough: a symlink inside the tree can
//    resolve to .git/config, so git metadata is denied after resolution too

export function createPathGuard ({ root, fsi }) {
  const join = (p) => `${root.replace(/\/$/, '')}/${String(p).replace(/^\//, '')}`
  const safeRel = (p) => {
    const s = String(p)
    if (s.startsWith('/') || /(^|\/)\.\.(\/|$)/.test(s) || /(^|\/)\.git(\/|$)/.test(s)) {
      throw new Error('path outside repo root')
    }
    return s
  }
  const realRoot = fsi.realpathSync ? fsi.realpathSync(root) : null
  const assertContained = (p) => {
    const rel = safeRel(p)
    if (!fsi.realpathSync) return rel
    const target = fsi.realpathSync(join(rel))
    if (target !== realRoot && !target.startsWith(`${realRoot}/`)) {
      throw new Error('path outside repo root')
    }
    if (target === `${realRoot}/.git` || target.startsWith(`${realRoot}/.git/`)) {
      throw new Error('path outside repo root')
    }
    return rel
  }
  return { join, safeRel, assertContained, realRoot }
}
