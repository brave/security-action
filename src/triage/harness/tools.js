/**
 * Minimal glob to RegExp: a double-star followed by a slash spans zero or
 * more directories, a single star stays within one path segment, a question
 * mark matches a single character.
 */
export function globToRegExp (pattern) {
  let out = ''
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]
    if (c === '*') {
      if (pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') {
          out += '(?:[^/]+/)*'
          i += 2
        } else {
          out += '.*'
          i++
        }
      } else {
        out += '[^/]*'
      }
    } else if (c === '?') {
      out += '[^/]'
    } else {
      out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    }
  }
  return new RegExp(`^${out}$`)
}

/**
 * Tool registry for the agentic triage harness. Read-only built-ins
 * (view / grep / find) operate on an injected fs surface rooted at `root`;
 * `exec` is fail-closed (not configured) unless a runner is injected — the
 * production runner wraps commands in the Landlock sandbox.
 *
 * fsi: { readFileSync(path), readdirSync(dir) } — paths are repo-relative
 * or absolute under root; readdirSync returns entry names.
 */
export function createToolRegistry ({ root, fsi, exec = null, search = null, reach = null, maxOutputChars = 20000 } = {}) {
  const join = (p) => `${root.replace(/\/$/, '')}/${String(p).replace(/^\//, '')}`
  // Model-supplied paths must stay inside the repo root: no absolute paths
  // and no `..` segments (a view of ../../proc/self/environ would leak the
  // runner's environment, secrets included). Returns the unmodified string —
  // callers still use it as a repo-relative path.
  const safeRel = (p) => {
    const s = String(p)
    if (s.startsWith('/') || /(^|\/)\.\.(\/|$)/.test(s)) {
      throw new Error('path outside repo root')
    }
    return s
  }

  // Symlinks can escape the root textually: a repo file `x -> /etc/passwd`
  // passes safeRel and readFileSync follows the link. When the fsi surface
  // exposes realpathSync, every read path is resolved and must stay inside
  // the resolved root. Without realpathSync (minimal fake fsi) only the
  // textual check applies.
  const realRoot = fsi.realpathSync ? fsi.realpathSync(root) : null
  const assertContained = (p) => {
    const rel = safeRel(p)
    if (!fsi.realpathSync) return rel
    const target = fsi.realpathSync(join(rel))
    if (target !== realRoot && !target.startsWith(`${realRoot}/`)) {
      throw new Error('path outside repo root')
    }
    return rel
  }

  const listFiles = (dir) => {
    const out = []
    for (const entry of fsi.readdirSync(dir)) {
      // Dev-dependency trees are noise for the agent and can be enormous;
      // skipping them keeps the walk bounded.
      if (entry === 'node_modules' || entry === '.git') continue
      const full = `${dir}/${entry}`
      if (out.length >= 5000) break
      let entries
      try {
        entries = fsi.readdirSync(full)
      } catch {
        out.push(full)
        continue
      }
      if (entries.length === 0) out.push(full)
      else out.push(...listFiles(full))
    }
    return out
  }

  const tools = {
    view (args) {
      const file = join(assertContained(args.file))
      const content = fsi.readFileSync(file)
      const lines = String(content).split('\n')
      if (String(content).endsWith('\n')) lines.pop()
      const start = Math.max(1, Number(args.startLine ?? 1))
      const end = Math.min(lines.length, Number(args.endLine ?? lines.length))
      const out = lines.slice(start - 1, end)
        .map((line, i) => `${start + i}: ${line}`)
        .join('\n')
      return out || '<empty file>'
    },

    grep (args) {
      // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp —
      // the pattern is the model-supplied grep argument; a dynamic RegExp
      // is exactly what the grep tool provides.
      const pat = String(args.pattern ?? '')
      if (pat.length > 256) throw new Error('grep pattern too long (max 256 chars)')
      let re
      try {
        re = new RegExp(pat)
      } catch (err) {
        throw new Error(`invalid regex: ${err.message}`)
      }
      const globRe = args.glob ? globToRegExp(safeRel(args.glob)) : null
      const matches = []
      for (const path of listFiles(root)) {
        const rel = path.slice(root.length + 1)
        if (globRe && !globRe.test(rel)) continue
        let content
        try {
          assertContained(path.slice(root.length + 1))
          content = fsi.readFileSync(path)
        } catch {
          continue
        }
        // a multi-megabyte blob starves the sync loop; grep is for source
        if (String(content).length > 1_000_000) continue
        const lines = String(content).split('\n')
        for (let i = 0; i < lines.length; i++) {
          if (re.test(lines[i])) {
            matches.push(`${path}:${i + 1}: ${lines[i].trim()}`)
            if (matches.length >= 200) return matches.join('\n')
          }
        }
      }
      return matches.length ? matches.join('\n') : 'no matches'
    },

    find (args) {
      const re = globToRegExp(safeRel(args.pattern))
      const found = listFiles(root).filter(p => re.test(p.slice(root.length + 1)))
      return found.length ? found.join('\n') : 'no matches'
    },

    done (args) {
      return args
    }
  }

  const registry = {
    root,
    names () {
      return Object.keys(tools).concat([
        ...(search ? ['websearch'] : []),
        ...(reach ? ['reach'] : []),
        ...(exec ? ['exec'] : [])
      ])
    },

    schema () {
      const schemas = {
        view: {
          description: 'Read a file (or a line range) from the repository.',
          parameters: {
            type: 'object',
            properties: {
              file: { type: 'string', description: 'repo-relative path' },
              startLine: { type: 'integer', description: '1-based, default 1' },
              endLine: { type: 'integer', description: '1-based inclusive, default EOF' }
            },
            required: ['file']
          }
        },
        grep: {
          description: 'Regex search across repository files.',
          parameters: {
            type: 'object',
            properties: {
              pattern: { type: 'string' },
              glob: { type: 'string', description: 'optional glob filter, e.g. **/*.java' }
            },
            required: ['pattern']
          }
        },
        find: {
          description: 'List repository files matching a glob pattern.',
          parameters: {
            type: 'object',
            properties: { pattern: { type: 'string', description: 'glob, e.g. **/*.java' } },
            required: ['pattern']
          }
        },
        done: {
          description: 'Return the final triage verdict and finish the task.',
          parameters: {
            type: 'object',
            properties: {
              label: { type: 'string', enum: ['TP', 'FP', 'UNKNOWN'] },
              confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
              confidence_score: { type: 'number' },
              reason: { type: 'string' },
              evidence: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    file: { type: 'string' },
                    lines: {},
                    note: { type: 'string' }
                  }
                }
              }
            },
            required: ['label', 'confidence', 'confidence_score', 'reason', 'evidence']
          }
        },
        exec: {
          description: 'Run a sandboxed command in the repository (read-only egress).',
          parameters: {
            type: 'object',
            properties: { command: { type: 'string' } },
            required: ['command']
          }
        },
        websearch: {
          description: 'Web search (Brave) for external facts: library versions, CVE context, framework behavior.',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string' },
              count: { type: 'integer', description: 'max results, default 5' }
            },
            required: ['query']
          }
        },
        reach: {
          description: 'Reachability evidence: scanner taint status for the rule, enclosing function, cross-file callers, and whether the sink is reachable from an entry point.',
          parameters: {
            type: 'object',
            properties: {
              file: { type: 'string', description: 'path of the alerted file' },
              line: { type: 'integer', description: '1-based alerted line' },
              ruleId: { type: 'string', description: 'SAST rule id, if known' }
            },
            required: ['file', 'line']
          }
        }
      }
      return registry.names().map(name => ({ type: 'function', function: { name, ...schemas[name] } }))
    },

    async run (name, args) {
      if (name === 'exec') {
        if (!exec) return { ok: false, error: 'exec tool not configured' }
        try {
          return { ok: true, output: String(await exec(args.command ?? '')) }
        } catch (err) {
          return { ok: false, error: err.message }
        }
      }
      if (name === 'websearch') {
        if (!search) return { ok: false, error: 'search tool not configured' }
        try {
          const out = await search({ query: args?.query ?? '', count: args?.count })
          return { ok: true, output: String(out).slice(0, maxOutputChars) }
        } catch (err) {
          return { ok: false, error: err.message }
        }
      }
      if (name === 'reach') {
        if (!reach) return { ok: false, error: 'reach tool not configured' }
        try {
          const out = await reach(args ?? {})
          return { ok: true, output: String(out?.output ?? out).slice(0, maxOutputChars) }
        } catch (err) {
          return { ok: false, error: err.message }
        }
      }
      const fn = tools[name]
      if (!fn) return { ok: false, error: `Unknown tool: ${name}` }
      try {
        const out = fn(args ?? {})
        return { ok: true, output: String(out).slice(0, maxOutputChars) }
      } catch (err) {
        return { ok: false, error: err.message }
      }
    }
  }

  return registry
}
