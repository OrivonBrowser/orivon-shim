// Where a utility of the engine prints or reads something else than GNU's does, its arguments or its output are put
// right around it.

import { Buffer } from 'buffer'
import { basename, resolve } from 'path/posix'
import fsp from '../fs/promises.js'
import { deflateRawSync } from '../polyfills/zlib.js'
import type { CommandContext, ShellResult } from './engine.js'
import type { ShellCommand } from './engine.generated.mjs'
import { outputOf } from './subcommand.js'

type Execute = ShellCommand['execute']

const failed = (stderr: string): ShellResult => ({ stdout: '', stderr, exitCode: 1 })
const isFolder = async (path: string): Promise<boolean> => await fsp.stat(path).then((stats) => (stats as { isDirectory: () => boolean }).isDirectory(), () => false)
const flagged = (args: readonly string[], letter: string, long: string): boolean => args.some((arg) => arg === long || new RegExp(`^-[A-Za-z]*${letter}`).test(arg))

/** `ln` without `-s`: a hard link, in fs's own words where the folder cannot hold one. */
async function hardLink (args: readonly string[], context: CommandContext): Promise<ShellResult> {
  const options = args.filter((arg) => arg.length > 1 && arg.startsWith('-') && arg !== '--')
  const unknown = options.find((arg) => !/^(-[fnv]+|--force|--verbose|--no-dereference)$/.test(arg))
  if (unknown !== undefined) return failed(`ln: invalid option -- '${unknown.replace(/^-+/, '')}'\nTry 'ln --help' for more information.\n`)
  const operands = args.filter((arg) => !options.includes(arg) && arg !== '--')
  const [first] = operands
  if (first === undefined) return failed("ln: missing file operand\nTry 'ln --help' for more information.\n")
  const last = operands.length === 1 ? '.' : operands.at(-1) as string
  const folder = await isFolder(resolve(context.cwd, last))
  if (operands.length > 2 && !folder) return failed(`ln: target '${last}': Not a directory\n`)
  let stdout = ''
  let stderr = ''
  for (const source of operands.length === 1 ? operands : operands.slice(0, -1)) {
    const target = folder ? `${last === '.' ? './' : `${last.replace(/\/$/, '')}/`}${basename(source)}` : last
    const from = resolve(context.cwd, source)
    const to = resolve(context.cwd, target)
    try {
      if (await isFolder(from)) { stderr += `ln: ${source}: hard link not allowed for directory\n`; continue }
      await fsp.lstat(from).catch((error: unknown) => { throw Object.assign(error as Error, { missing: true }) })
      if (flagged(options, 'f', '--force')) await fsp.rm(to, { force: true })
      await fsp.link(from, to)
      if (flagged(options, 'v', '--verbose')) stdout += `'${target}' => '${source}'\n`
    } catch (error) {
      const { code, missing } = error as { code?: string, missing?: boolean }
      const said: Record<string, string> = { EEXIST: 'File exists', ENOENT: 'No such file or directory', EACCES: 'Permission denied', EPERM: 'Operation not permitted', ENOSYS: 'Function not implemented', ENOTSUP: 'Operation not supported' }
      stderr += missing === true
        ? `ln: failed to access '${source}': ${said[code ?? ''] ?? String(code)}\n`
        : `ln: failed to create hard link '${target}' => '${source}': ${said[code ?? ''] ?? String((error as Error).message)}\n`
    }
  }
  return { stdout, stderr, exitCode: stderr === '' ? 0 : 1 }
}

/** GNU names what `grep -r` finds under `.` or `./` with that prefix, which the engine drops or doubles. */
async function grep (args: readonly string[], context: CommandContext, own: Execute): Promise<ShellResult> {
  const result = await own([...args], context)
  if (!flagged(args, '[rR]', '--recursive') || flagged(args, 'h', '--no-filename')) return result
  const operands = args.filter((arg) => !arg.startsWith('-'))
  // The first operand is the pattern, unless an option gave it.
  const paths = args.some((arg) => /^(-[A-Za-z]*[ef]|--regexp|--file)/.test(arg)) ? operands : operands.slice(1)
  const [path] = paths
  if (paths.length !== 1 || path === undefined || !(path === '.' || path.startsWith('./'))) return result
  const named = (line: string): string => {
    if (line === '' || line === '--') return line
    const bare = line.replace(/^\.\/+/, '')
    return path.startsWith('./') && path !== './' ? line.replace(/\/\/+/, '/') : `./${bare}`
  }
  return { ...result, stdout: result.stdout.split('\n').map(named).join('\n') }
}

/** `-v` prints the paths as they were given. */
async function copyWords (args: readonly string[], context: CommandContext, own: Execute): Promise<ShellResult> {
  const result = await own([...args], context)
  if (!flagged(args, 'v', '--verbose') || args.some((arg) => arg.startsWith('/'))) return result
  return { ...result, stdout: result.stdout.replaceAll(`'${context.cwd}/`, "'") }
}

/** `-A x` and `-A d`: the engine writes each address in octal. */
async function od (args: readonly string[], context: CommandContext, own: Execute): Promise<ShellResult> {
  let radix = 'o'
  const rest: string[] = []
  for (let at = 0; at < args.length; at++) {
    const arg = args[at] as string
    const found = /^(?:-A|--address-radix=)([doxn])?$/.exec(arg)
    if (found === null) rest.push(arg)
    else radix = found[1] ?? args[++at] ?? 'o'
  }
  if (radix === 'n') rest.unshift('-A', 'n')
  const result = await own(rest, context)
  let stdout = result.stdout
  // The engine puts one space more after the address than GNU does for `-c` and `-t x1`.
  const spaced = rest.some((arg) => arg === '-c' || /^(-t)?x1$/.test(arg))
  if (spaced) stdout = stdout.replace(/^(\d{7}) (?= )/gm, '$1')
  if (radix === 'x' || radix === 'd') {
    stdout = stdout.replace(/^[0-7]{7}/gm, (address) => parseInt(address, 8).toString(radix === 'x' ? 16 : 10).padStart(radix === 'x' ? 6 : 7, '0'))
  }
  return { ...result, stdout }
}

/** `date -r file`: the engine formats a given time, and reads no file's. */
async function date (args: readonly string[], context: CommandContext, own: Execute): Promise<ShellResult> {
  const rest: string[] = []
  for (let at = 0; at < args.length; at++) {
    const arg = args[at] as string
    const attached = /^(?:-r(.+)|--reference=(.*))$/.exec(arg)
    if (arg !== '-r' && arg !== '--reference' && attached === null) { rest.push(arg); continue }
    const file = attached?.[1] ?? attached?.[2] ?? args[++at] ?? ''
    const time = await fsp.stat(resolve(context.cwd, file)).then((stats) => (stats as { mtime: Date }).mtime, () => undefined)
    if (time === undefined) return failed(`date: ${file}: No such file or directory\n`)
    rest.push('-d', time.toISOString())
  }
  return await own(rest, context)
}

/** `-b` marks each name as read in binary. */
async function binarySum (args: readonly string[], context: CommandContext, own: Execute): Promise<ShellResult> {
  const binary = (arg: string): boolean => arg === '-b' || arg === '--binary'
  const result = await own(args.filter((arg) => !binary(arg)), context)
  return args.some(binary) ? { ...result, stdout: result.stdout.replace(/^([0-9a-f]+) {2}/gm, '$1 *') } : result
}

/** `-v` says how much smaller each file is, as GNU counts it: without the header. */
async function gzip (args: readonly string[], context: CommandContext, own: Execute): Promise<ShellResult> {
  if (!flagged(args, 'v', '--verbose') || flagged(args, 'd', '--decompress')) return await own([...args], context)
  const toOutput = flagged(args, 'c', '--stdout')
  const files = args.filter((arg) => !arg.startsWith('-'))
  const read = async (file: string): Promise<Buffer | undefined> => await fsp.readFile(resolve(context.cwd, file)).then((data) => data as Buffer, () => undefined)
  const sizes = files.length === 0 ? [['', Buffer.from(context.stdin, 'latin1')] as const] : await Promise.all(files.map(async (file) => [file, await read(file)] as const))
  const result = await own([...args], context)
  if (result.exitCode !== 0) return result
  const said = sizes.flatMap(([file, data]) => {
    if (data === undefined) return []
    const smaller = data.length === 0 ? 0 : (data.length - (deflateRawSync(data) as Uint8Array).length) / data.length * 100
    const percent = `${smaller.toFixed(1).padStart(5)}%`
    return [file === '' ? `${percent}\n` : `${file}:\t${percent} -- ${toOutput ? 'replaced with stdout' : `created ${file}.gz`}\n`]
  }).join('')
  return { ...result, stdout: outputOf(result), stdoutKind: 'bytes', stderr: result.stderr + said }
}

export function fixed (name: string, own: ShellCommand): ShellCommand {
  const run: Execute = own.execute.bind(own)
  const around: Record<string, (args: string[], context: CommandContext, own: Execute) => Promise<ShellResult>> = {
    grep,
    fgrep: grep,
    egrep: grep,
    cp: copyWords,
    mv: copyWords,
    od,
    date,
    md5sum: binarySum,
    sha1sum: binarySum,
    sha256sum: binarySum,
    gzip,
    ln: async (args, context) => args.some((arg) => arg === '--symbolic' || /^-[A-Za-z]*s/.test(arg)) ? await run(args, context) : await hardLink(args, context)
  }
  const found = around[name]
  return found === undefined ? own : { ...own, execute: async (args, context) => await found(args, context, run) }
}
