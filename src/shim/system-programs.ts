// The programs the shim can run, and where a program looks for them: the shell engine's utilities, `sh`, `bash`,
// `dash`, `env` and `node`, in the folders a Linux system keeps them in. `fs` answers these paths (fs/system-bin.ts),
// so `which`, `command -v` and `existsSync('/bin/sh')` find what `spawn` runs. Nothing else is here: a program that
// is not installed (`git`, `python`, `npm`) is missing, as on a computer without it. No shell engine is loaded here.

import { normalize } from 'path/posix'

/** What `ls`, `grep` and the rest are named: the shell's utilities (shell/tests/utilities.test.ts holds the two equal). */
export const UTILITIES: ReadonlySet<string> = new Set([
  'echo', 'cat', 'printf', 'ls', 'mkdir', 'mktemp', 'rmdir', 'touch', 'rm', 'cp', 'mv', 'ln', 'chmod', 'pwd', 'readlink', 'head', 'tail', 'wc', 'stat',
  'grep', 'fgrep', 'egrep', 'rg', 'sed', 'awk', 'sort', 'uniq', 'comm', 'cut', 'paste', 'tr', 'rev', 'nl', 'fold', 'expand', 'unexpand', 'strings',
  'split', 'column', 'join', 'tee', 'find', 'basename', 'dirname', 'tree', 'du', 'env', 'printenv', 'xargs', 'true', 'false', 'yes', 'clear', 'jq',
  'base64', 'diff', 'date', 'sleep', 'timeout', 'seq', 'expr', 'md5sum', 'sha1sum', 'sha256sum', 'file', 'which', 'tac', 'hostname', 'whoami', 'od',
  'gzip', 'gunzip', 'zcat', 'uname', 'tar'
])

/** The folders that hold a program, and the names in each. `node` is at `process.execPath`. */
const PROGRAMS: ReadonlyMap<string, readonly string[]> = (() => {
  const names = [...new Set(['sh', 'bash', 'dash', ...UTILITIES])].sort()
  return new Map([['/bin', names], ['/usr/bin', names], ['/usr/local/bin', ['node']]])
})()

/** The folders above those, and what they list. */
const ABOVE: ReadonlyMap<string, readonly string[]> = new Map([['/usr', ['bin', 'local']], ['/usr/local', ['bin']]])

export type SystemEntry =
  | { readonly kind: 'folder', readonly path: string, readonly names: readonly string[] }
  | { readonly kind: 'program', readonly path: string, readonly name: string }
  /** A name in one of the folders that nothing is installed under, or a path through a program. */
  | { readonly kind: 'missing' | 'notdir', readonly path: string }

/** What `text` names among the system's programs and their folders, or `undefined` for every other path. */
export function systemEntry (text: string): SystemEntry | undefined {
  if (!text.startsWith('/')) return undefined
  const full = normalize(text)
  const path = full.replace(/(.)\/+$/, '$1')
  const listed = PROGRAMS.get(path) ?? ABOVE.get(path)
  if (listed !== undefined) return { kind: 'folder', path, names: listed }
  const segments = path.slice(1).split('/')
  for (let length = segments.length - 1; length > 0; length--) {
    const folder = `/${segments.slice(0, length).join('/')}`
    const names = PROGRAMS.get(folder)
    if (names === undefined) continue
    const name = segments[length] as string
    if (!names.includes(name)) return { kind: 'missing', path }
    if (length < segments.length - 1 || full !== path) return { kind: 'notdir', path }
    return { kind: 'program', path, name }
  }
  return undefined
}

/** What reading a program's bytes answers: a script that says what it is. */
export function programText (name: string): string {
  return `#!/bin/sh\n# ${name}: a program the Orivon shim runs inside the page; there is no executable file.\n`
}

/** The `st_mode` of a program or one of its folders, or `undefined` for every other path. */
export function systemMode (path: string): number | undefined {
  const entry = systemEntry(path)
  if (entry?.kind === 'folder') return 0o040755
  return entry?.kind === 'program' ? 0o100755 : undefined
}
