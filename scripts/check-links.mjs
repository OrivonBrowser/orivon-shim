/**
 * Fails the build if a relative link in a Markdown file leaves this repository
 * or names a file that is not there.
 *
 * A link to a page of Orivon is the full GitHub URL, a link to a file of this
 * repository is a relative path, and nothing else is allowed: a `../../docs/...`
 * written for another tree resolves to nothing on GitHub and reads as fine in an
 * editor that opens it from the original place.
 *
 * SCOPE: the `.md` files git knows (tracked, or untracked and not ignored). It
 * reads inline links, images and reference definitions; it skips fenced code,
 * inline code spans, links with a scheme (`https:`, `mailto:`) and same-page
 * anchors, and ignores a `#fragment` or `?query` on a file link: it checks that
 * the file exists, not that a heading does. The files `SOURCE.json` lists are
 * Orivon's own, copied byte for byte, so their links resolve in Orivon and a
 * rewrite here would be a hand edit the next sync erases: they are not checked.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isInvokedDirectly, relativeToRoot } from './cli.mjs'

const SCHEME = /^[a-z][a-z0-9+.-]*:/i
const INLINE_CODE = /(`+)[^`]*?\1/g
const FENCE = /^ {0,3}(`{3,}|~{3,})/
const INLINE_LINK = /\]\(\s*(<[^>]*>|[^)\s]*)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g
const DEFINITION = /^ {0,3}\[[^\]]+\]:\s*(<[^>]*>|\S+)/

/** Every `.md` file git knows under `root`, forward-slashed and root-relative. */
export function markdownFiles (root) {
  const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  return out.split('\0').filter((f) => f.endsWith('.md') && existsSync(join(root, f)))
}

/** The files `SOURCE.json` records as copied from Orivon, or none when there is no such file. */
function copiedFromOrivon (root) {
  try {
    return new Set(Object.keys(JSON.parse(readFileSync(join(root, 'SOURCE.json'), 'utf8')).files ?? {}))
  } catch {
    return new Set()
  }
}

/** Each link target of `text` with its 1-based line, code left out. */
export function linkTargets (text) {
  const found = []
  let fence = null
  text.split(/\r?\n/).forEach((raw, index) => {
    const opening = FENCE.exec(raw)
    if (fence !== null) {
      if (opening !== null && opening[1][0] === fence[0] && opening[1].length >= fence.length) fence = null
      return
    }
    if (opening !== null) {
      fence = opening[1]
      return
    }
    const line = raw.replace(INLINE_CODE, (span) => ' '.repeat(span.length))
    for (const match of line.matchAll(INLINE_LINK)) found.push({ line: index + 1, target: match[1] })
    const definition = DEFINITION.exec(line)
    if (definition !== null) found.push({ line: index + 1, target: definition[1] })
  })
  return found
}

/**
 * @param {string} root The repository root.
 * @param {string[]} [files] Root-relative Markdown files; every one git knows by default.
 * @returns {{ ok: boolean, broken: { file: string, line: number, target: string, reason: string }[] }}
 */
export function checkLinks (root, files = markdownFiles(root)) {
  const copied = copiedFromOrivon(root)
  const broken = []
  for (const file of files) {
    if (copied.has(file)) continue
    for (const { line, target: written } of linkTargets(readFileSync(join(root, file), 'utf8'))) {
      const target = written.replace(/^<|>$/g, '')
      if (target === '' || target.startsWith('#') || SCHEME.test(target)) continue
      const path = decode(target.replace(/[?#].*$/, ''))
      if (path === '') continue
      const resolved = path.startsWith('/') ? resolve(root, `.${path}`) : resolve(root, dirname(file), path)
      const inside = relative(root, resolved)
      if (inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
        broken.push({ file, line, target: written, reason: 'leaves the repository' })
      } else if (!existsSync(resolved)) {
        broken.push({ file, line, target: written, reason: `names a missing file (${relativeToRoot(root, resolved)})` })
      }
    }
  }
  return { ok: broken.length === 0, broken }
}

function decode (path) {
  try {
    return decodeURIComponent(path)
  } catch {
    return path
  }
}

if (isInvokedDirectly(import.meta.url)) {
  const { ok, broken } = checkLinks(process.cwd())
  if (!ok) {
    console.error('\nRelative Markdown links that do not resolve inside this repository:\n')
    for (const { file, line, target, reason } of broken) console.error(`  ${file}:${line}  ${target}  ${reason}`)
    console.error(
      '\nLink a file of this repository by its relative path, and a page of Orivon by its' +
      '\nhttps://github.com/OrivonBrowser/orivon-mvp/blob/main/<path> URL.\n'
    )
    process.exit(1)
  }
  console.log('Every relative Markdown link resolves inside this repository.')
}
