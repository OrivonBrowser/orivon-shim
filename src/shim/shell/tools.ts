// The two utilities the engine's browser build lacks, `uname` and `tar`, as custom commands over the shim's own
// `os`, `fs` and `zlib`.

import { Buffer } from 'buffer'
import { resolve } from 'path/posix'
import { gunzipSync, gzipSync } from '../polyfills/zlib.js'
import { arch, release, type, hostname, machine, version } from '../polyfills/os.js'
import type { CommandContext, Engine, ShellResult } from './engine.js'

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

/** No signal reaches a shell here, so a handler for one has nothing to do; a command for the shell's end is not run. */
export function trap (args: string[]): ShellResult {
  const signals = args.slice(args[0] === '--' ? 2 : 1)
  const atEnd = args[0] !== undefined && args[0] !== '' && args[0] !== '-' && signals.some((signal) => signal === 'EXIT' || signal === '0')
  return { stdout: '', stderr: atEnd ? 'trap: a command for EXIT is not run by this shell\n' : '', exitCode: 0 }
}

interface Files {
  readFileBuffer: (path: string) => Promise<Uint8Array>
  writeFile: (path: string, content: Uint8Array) => Promise<void>
  mkdir: (path: string, options: { recursive: boolean }) => Promise<void>
  readdir: (path: string) => Promise<string[]>
  stat: (path: string) => Promise<{ isDirectory: boolean, mode: number, mtime: Date }>
}

interface Choice { mode: 'c' | 'x' | 't' | undefined, file: string, zip: boolean, verbose: boolean, directory: string, names: string[] }

function choose (args: string[]): Choice {
  const choice: Choice = { mode: undefined, file: '-', zip: false, verbose: false, directory: '.', names: [] }
  const rest = [...args]
  let first = true
  while (rest.length > 0) {
    const arg = rest.shift() as string
    // `tar xzf a.tar.gz`: the first word may leave its dash out.
    const flags = arg.startsWith('--') ? undefined : arg.startsWith('-') ? arg.slice(1) : first ? arg : undefined
    first = false
    if (arg === '--gzip') choice.zip = true
    else if (arg === '--directory') choice.directory = rest.shift() ?? '.'
    else if (arg.startsWith('--file=')) choice.file = arg.slice(7)
    else if (flags === undefined) choice.names.push(arg)
    else {
      for (const flag of flags) {
        if (flag === 'c' || flag === 'x' || flag === 't') choice.mode = flag
        else if (flag === 'z') choice.zip = true
        else if (flag === 'v') choice.verbose = true
        else if (flag === 'f') choice.file = rest.shift() ?? '-'
        else if (flag === 'C') choice.directory = rest.shift() ?? '.'
      }
    }
  }
  return choice
}

export async function tar (engine: Engine, args: string[], context: CommandContext): Promise<ShellResult> {
  const choice = choose(args)
  const files = context.fs as Files
  const base = resolve(context.cwd, choice.directory)
  if (choice.mode === undefined) return fail("tar: You must specify one of the '-Acdtrux', '--delete' or '--test-label' options\n")
  const listed: string[] = []
  try {
    if (choice.mode === 'c') {
      if (choice.names.length === 0) return fail('tar: Cowardly refusing to create an empty archive\n')
      const entries: Array<{ header: { name: string, size: number, type: string, mode: number, mtime: Date }, data?: Uint8Array }> = []
      const add = async (name: string): Promise<void> => {
        const path = resolve(base, name)
        const stats = await files.stat(path)
        const mode = stats.mode & 0o7777
        if (stats.isDirectory) {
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
      for (const entry of await engine.unpackTar(archive)) {
        const { name } = entry.header
        if (choice.names.length > 0 && !choice.names.some((wanted) => name === wanted || name.startsWith(`${wanted.replace(/\/$/, '')}/`))) continue
        listed.push(name)
        if (choice.mode === 't') continue
        // As GNU tar: a name that climbs out of the folder is not written.
        if (name.startsWith('/') || name.split('/').includes('..')) return fail(`tar: ${name}: Member name contains '..'\n`)
        const path = resolve(base, name)
        if (entry.header.type === 'directory') await files.mkdir(path, { recursive: true })
        else {
          await files.mkdir(resolve(path, '..'), { recursive: true })
          await files.writeFile(path, entry.data ?? new Uint8Array(0))
        }
      }
    }
  } catch (error) {
    const { path, code } = error as { path?: string, code?: string }
    return fail(`tar: ${path ?? choice.file}: ${code === 'ENOENT' ? 'Cannot open: No such file or directory' : String((error as Error).message)}\ntar: Exiting with failure status due to previous errors\n`)
  }
  const names = listed.map((name) => `${name}\n`).join('')
  if (choice.mode === 't') return ok(names)
  if (!choice.verbose) return ok('')
  return choice.mode === 'c' && choice.file === '-' ? { stdout: '', stderr: names, exitCode: 0 } : ok(names)
}
