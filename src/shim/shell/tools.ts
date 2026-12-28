// The two utilities the engine's browser build lacks, `uname` and `tar`, as custom commands over the shim's own
// `os`, `fs` and `zlib`.

import { Buffer } from 'buffer'
import { resolve } from 'path/posix'
import { gunzipSync, gzipSync } from '../polyfills/zlib.js'
import { arch, release, type, hostname, machine, version } from '../polyfills/os.js'
import type { CommandContext, Engine, ShellResult } from './engine.js'
import { extraction, type ExtractFiles } from './tar-extract.js'

const ok = (stdout: string, bytes = false): ShellResult => ({ stdout, stderr: '', exitCode: 0, ...(bytes ? { stdoutKind: 'bytes' as const } : {}) })
const fail = (stderr: string, exitCode = 2): ShellResult => ({ stdout: '', stderr, exitCode })

export function uname (args: string[]): ShellResult {
  const flags = args.flatMap((arg) => arg.startsWith('--') ? [arg] : [...arg.slice(1)])
  const all = flags.includes('a') || flags.includes('--all')
  const fields: Array<[string, string, () => string]> = [
    ['s', '--kernel-name', type],
    ['n', '--nodename', () => hostname() || 'localhost'],
    ['r', '--kernel-release', () => release() || '6.8.0'],
    ['v', '--kernel-version', version],
    ['m', '--machine', machine],
    ['p', '--processor', () => arch() === 'x64' ? 'x86_64' : arch()],
    ['i', '--hardware-platform', machine],
    ['o', '--operating-system', () => 'GNU/Linux']
  ]
  const unknown = flags.find((flag) => flag !== 'a' && flag !== '--all' && !fields.some(([short, long]) => flag === short || flag === long))
  if (unknown !== undefined) return fail(`uname: invalid option -- '${unknown}'\n`, 1)
  const chosen = fields.filter(([short, long]) => all || flags.includes(short) || flags.includes(long))
  return ok((chosen.length === 0 ? [fields[0]!] : chosen).map(([, , read]) => read()).join(' ') + '\n')
}

interface Files extends ExtractFiles {
  readFileBuffer: (path: string) => Promise<Uint8Array>
  readdir: (path: string) => Promise<string[]>
  readlink: (path: string) => Promise<string>
  link: (existing: string, path: string) => Promise<void>
  stat: (path: string) => Promise<{ isDirectory: boolean, mode: number, mtime: Date }>
  lstat: (path: string) => Promise<{ isDirectory: boolean, isSymbolicLink: boolean, mode: number, mtime: Date }>
}

interface Choice { mode: 'c' | 'x' | 't' | undefined, file: string, zip: boolean, verbose: boolean, directory: string, names: string[], strip: number, exclude: RegExp[], toOutput: boolean, follow: boolean }

/** `--exclude`'s pattern: GNU's `*` and `?` match slashes too, and a pattern may match any trailing part of a name. */
function excluding (pattern: string): RegExp {
  const body = pattern.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
  return new RegExp(`(^|/)${body}(/|$)`)
}

/** Options that change nothing here: there are no owners and no permissions beyond the mode. */
const IDLE = new Set(['--preserve-permissions', '--same-permissions', '--no-same-owner', '--no-same-permissions', '--numeric-owner', '--overwrite'])
const IDLE_VALUED = /^--(owner|group|mtime|sort|format|warning)(=|$)/
const usage = "Try 'tar --help' or 'tar --usage' for more information.\n"

/** What `args` ask of `tar`, or its refusal of an option it does not have. */
function choose (args: string[]): Choice | ShellResult {
  const choice: Choice = { mode: undefined, file: '-', zip: false, verbose: false, directory: '.', names: [], strip: 0, exclude: [], toOutput: false, follow: false }
  const rest = [...args]
  let first = true
  let missing: string | undefined
  const value = (option: string): string => {
    const found = rest.shift()
    if (found === undefined) missing = option
    return found ?? ''
  }
  while (rest.length > 0) {
    const arg = rest.shift() as string
    // `tar xzf a.tar.gz`: the first word may leave its dash out.
    const flags = arg.startsWith('--') ? undefined : arg.startsWith('-') && arg.length > 1 ? arg.slice(1) : first && arg !== '-' ? arg : undefined
    const bare = first && !arg.startsWith('-')
    first = false
    if (flags === undefined) {
      const [name = '', ...parts] = arg.split('=')
      const attached = parts.length > 0 ? parts.join('=') : undefined
      const taken = (): string => attached ?? value(name)
      if (!arg.startsWith('--')) choice.names.push(arg)
      else if (arg === '--') choice.names.push(...rest.splice(0))
      else if (name === '--gzip' || name === '--gunzip') choice.zip = true
      else if (name === '--create') choice.mode = 'c'
      else if (name === '--extract' || name === '--get') choice.mode = 'x'
      else if (name === '--list') choice.mode = 't'
      else if (name === '--verbose') choice.verbose = true
      else if (name === '--directory') choice.directory = taken()
      else if (name === '--file') choice.file = taken()
      else if (name === '--exclude') choice.exclude.push(excluding(taken()))
      else if (name === '--strip-components') choice.strip = Number(taken())
      else if (name === '--to-stdout') choice.toOutput = true
      else if (name === '--dereference') choice.follow = true
      else if (IDLE_VALUED.test(arg)) { if (attached === undefined) value(name) } else if (!IDLE.has(name)) return fail(`tar: unrecognized option '${name}'\n${usage}`, 64)
      continue
    }
    const letters = [...flags]
    for (let at = 0; at < letters.length; at++) {
      const flag = letters[at] as string
      // Only a dashed word holds a value in itself (`-Cout`); in the old style it is the next word.
      const own = (): string => {
        const attached = bare ? '' : letters.slice(at + 1).join('')
        if (attached !== '') at = letters.length
        return attached === '' ? value(`-${flag}`) : attached
      }
      if (flag === 'c' || flag === 'x' || flag === 't') choice.mode = flag
      else if (flag === 'z') choice.zip = true
      else if (flag === 'v') choice.verbose = true
      else if (flag === 'f') choice.file = own()
      else if (flag === 'C') choice.directory = own()
      else if (flag === 'O') choice.toOutput = true
      else if (flag === 'h') choice.follow = true
      else if (flag !== 'p') return fail(`tar: invalid option -- '${flag}'\n${usage}`, 64)
    }
  }
  return missing === undefined ? choice : fail(`tar: option requires an argument -- '${missing.replace(/^-+/, '')}'\n${usage}`, 64)
}

export async function tar (engine: Engine, args: string[], context: CommandContext): Promise<ShellResult> {
  const choice = choose(args)
  if ('exitCode' in choice) return choice
  const files = context.fs as Files
  const base = resolve(context.cwd, choice.directory)
  if (choice.mode === undefined) return fail("tar: You must specify one of the '-Acdtrux', '--delete' or '--test-label' options\n")
  const listed: string[] = []
  /** Entries that could not be made: the rest are unpacked, and the command fails at the end. */
  let refused = ''
  try {
    if (choice.mode === 'c') {
      if (choice.names.length === 0) return fail('tar: Cowardly refusing to create an empty archive\n')
      const entries: Array<{ header: { name: string, size: number, type: string, mode: number, mtime: Date, linkname?: string }, data?: Uint8Array }> = []
      const add = async (name: string): Promise<void> => {
        if (choice.exclude.some((pattern) => pattern.test(name))) return
        const path = resolve(base, name)
        // As GNU tar, a link is stored as a link, unless `-h` or a trailing slash asks for what it leads to.
        const stats = choice.follow || name.endsWith('/') ? { ...await files.stat(path), isSymbolicLink: false } : await files.lstat(path)
        const mode = stats.mode & 0o7777
        if (stats.isSymbolicLink) {
          listed.push(name)
          entries.push({ header: { name, size: 0, type: 'symlink', mode, mtime: stats.mtime, linkname: await files.readlink(path) } })
        } else if (stats.isDirectory) {
          const folder = name.endsWith('/') ? name : `${name}/`
          listed.push(folder)
          entries.push({ header: { name: folder, size: 0, type: 'directory', mode, mtime: stats.mtime } })
          for (const child of await files.readdir(path)) await add(`${folder}${child}`)
        } else {
          const data = await files.readFileBuffer(path)
          listed.push(name)
          entries.push({ header: { name, size: data.byteLength, type: 'file', mode, mtime: stats.mtime }, data })
        }
      }
      for (const name of choice.names) await add(name)
      let archive: Uint8Array = Buffer.from(await engine.packTar(entries))
      if (choice.zip) archive = gzipSync(archive) as Uint8Array
      if (choice.file === '-') return ok(Buffer.from(archive).toString('latin1'), true)
      await files.writeFile(resolve(context.cwd, choice.file), archive)
    } else {
      let archive: Uint8Array = choice.file === '-' ? Buffer.from(context.stdin, 'latin1') : Buffer.from(await files.readFileBuffer(resolve(context.cwd, choice.file)))
      if (archive[0] === 0x1f && archive[1] === 0x8b) archive = gunzipSync(Buffer.from(archive)) as Uint8Array
      let output = ''
      const target = extraction(files, base)
      for (const entry of await engine.unpackTar(archive)) {
        let { name } = entry.header
        if (choice.names.length > 0 && !choice.names.some((wanted) => name === wanted || name.startsWith(`${wanted.replace(/\/$/, '')}/`))) continue
        if (choice.exclude.some((pattern) => pattern.test(name))) continue
        if (choice.strip > 0 && choice.mode === 'x') {
          const parts = name.split('/').slice(choice.strip)
          if (parts.join('') === '') continue
          name = parts.join('/')
        }
        listed.push(name)
        if (choice.mode === 't') continue
        // As GNU tar: a name that climbs out of the folder is not written.
        if (name.startsWith('/') || name.split('/').includes('..')) return fail(`tar: ${name}: Member name contains '..'\n`)
        if (choice.toOutput) {
          if (entry.header.type !== 'directory') output += Buffer.from(entry.data ?? new Uint8Array(0)).toString('latin1')
          continue
        }
        if (entry.header.type === 'link') {
          const linked = (entry.header.linkname ?? '').split('/').slice(choice.strip).join('/')
          if (linked === '' || linked.startsWith('/') || linked.split('/').includes('..')) refused += `tar: ${name}: Cannot hard link to '${linked}': Member name contains '..'
`
          else {
            await target.link(name, linked).catch((error: unknown) => {
              const { code } = error as { code?: string }
              refused += `tar: ${name}: Cannot hard link to '${linked}': ${code === 'ENOENT' ? 'No such file or directory' : String((error as Error).message)}
`
            })
          }
        } else if (entry.header.type === 'character-device' || entry.header.type === 'block-device' || entry.header.type === 'fifo') {
          refused += `tar: ${name}: Cannot mknod: Operation not permitted
`
        } else await target.add(name, entry)
      }
      await target.finish()
      if (choice.mode === 'x' && choice.toOutput) return { ...ok(output, true), stderr: choice.verbose ? listed.map((name) => `${name}\n`).join('') : '' }
    }
  } catch (error) {
    const { path, code } = error as { path?: string, code?: string }
    return fail(`tar: ${path ?? choice.file}: ${code === 'ENOENT' ? 'Cannot open: No such file or directory' : String((error as Error).message)}\ntar: Exiting with failure status due to previous errors\n`)
  }
  if (refused !== '') return fail(`${refused}tar: Exiting with failure status due to previous errors\n`)
  const names = listed.map((name) => `${name}\n`).join('')
  if (choice.mode === 't') return ok(names)
  if (!choice.verbose) return ok('')
  return choice.mode === 'c' && choice.file === '-' ? { stdout: '', stderr: names, exitCode: 0 } : ok(names)
}
