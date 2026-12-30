// One command line, run by the engine in the realm that asked: the files of the app, the utilities, the app's own
// programs through `spawn`, and the output handed on as it comes where the order allows (script.ts). Loaded with the
// engine on the first command that needs a shell (run.ts).

import { Buffer } from 'buffer'
import { resolve } from 'path/posix'
import fsp from '../fs/promises.js'
import { loadEngine, type CommandContext, type Engine, type ShellResult } from './engine.js'
import type { Bash, ShellCommand, ShellNode } from './engine.generated.mjs'
import { bytewise, dashEcho, nice, nohup } from './builtins.js'
import { env } from './env.js'
import { shellFiles, type Sourced } from './files.js'
import { notFound, shellWords } from './messages.js'
import { refusal, statusOf } from './options.js'
import { sedBackups } from './sed.js'
import { Jobs, SIGNALS, trap } from './jobs.js'
import { pipeline, type Io } from './pipe.js'
import { BACKGROUND, CANNOT_OPEN, LAST_JOB, PIPELINE, REPLACED, RUN, SNAPSHOT, WRITABLE, STATUS, endsOpen, rewriteShell, type Job, type Stage, type Tables } from './rewrite.js'
import { BREATHE, DIRECT, PROGRAM, hasSyntaxError, inputReaders, literal, prepareScript, rewritePaths, word } from './script.js'
import { PACED, SOURCING, paceLater, pacedText } from './paced.js'
import { fixed } from './fixups.js'
import { NO_PWD } from './subcommand.js'
import { tar, uname } from './tools.js'
import { xargs } from './xargs.js'
import { invocationOf, shellStart, type ShellStart } from '../child-process/shell.js'
import type { ProgramStarter, ShellRequest } from './run.js'

export interface ShellHost extends Io {
  startProgram: ProgramStarter
}

/** What every shell of one command line shares. */
interface Line {
  readonly engine: Engine
  readonly request: ShellRequest
  readonly startProgram: ProgramStarter
}

/** Where a command's output goes as it is written, for one whose output is its shell's own. */
interface Direct { out: 'stdout' | 'stderr', errors: 'stdout' | 'stderr' | undefined }

const latin1 = (text: string): Uint8Array => Buffer.from(text, 'latin1')

function bytesOf (result: ShellResult): Uint8Array {
  return Buffer.from(result.stdout, result.stdoutKind === 'bytes' || result.stdoutEncoding === 'binary' ? 'latin1' : 'utf8')
}

/** The names the shell keeps for itself (`$0`, `$?`), never part of a child's environment. */
function environment (context: CommandContext): Record<string, string> {
  const given = context.exportedEnv ?? {}
  const without = NO_PWD in given
  return Object.fromEntries(Object.entries(given).filter(([name]) => name !== '0' && name !== '?' && name !== NO_PWD && !(without && name === 'PWD')))
}

/** The `set` line that gives a shell `args` as `$1` and on. */
function positional (args: readonly string[]): string {
  return args.length === 0 ? '' : `set -- ${args.map((arg) => `'${arg.replace(/'/g, "'\\''")}'`).join(' ')}; `
}

/** One engine, one shell: its state (`cd`, variables, jobs, traps) is its own, as a new `sh` has. */
class Session {
  #lastBreak = Date.now()
  readonly #bundled: Map<string, ShellCommand>
  /** The engine's own `sh` and `bash`, which run a script file. */
  #shells = new Map<string, ShellCommand>()
  jobs = new Jobs()
  readonly traps = new Map<string, string>()
  tables: Tables = { jobs: [], pipes: [] }
  /** The variables as `exit` left them. */
  atExit: Record<string, string> | undefined
  /** Set where a signal the shell sent itself ends it. */
  ended: number | undefined
  /** Set where no trap took that signal, so the shell ended of it. */
  killedBy = false
  reached: (() => void) | undefined
  readonly controller = new AbortController()
  readonly io: Io

  constructor (readonly line: Line, readonly bash: Bash, outer: Io, sourcing: Sourced) {
    outer.signal.addEventListener('abort', () => { this.controller.abort(outer.signal.reason) }, { once: true })
    if (outer.signal.aborted) this.controller.abort(outer.signal.reason)
    this.io = { ...outer, signal: this.controller.signal }
    const bundled = bash.commands
    this.#bundled = bundled
    const printenv = bundled.get('printenv') as ShellCommand
    bundled.set('printenv', { ...printenv, execute: async (args, context) => await printenv.execute(args, { ...context, exportedEnv: environment(context) }) })
    // GNU's count is seven columns wide, which scripts cut by column.
    const uniq = bundled.get('uniq') as ShellCommand
    bundled.set('uniq', {
      ...uniq,
      execute: async (args, context) => {
        const result = await uniq.execute(args, context)
        const counted = args.some((arg) => arg === '--count' || /^-[a-z]*c/.test(arg))
        return counted ? { ...result, stdout: result.stdout.replace(/^ *(\d+) /gm, (_all, count: string) => `${count.padStart(7)} `) } : result
      }
    })
    const add = (name: string, execute: ShellCommand['execute']): void => { bundled.set(name, { name, trusted: true, execute }) }
    const { engine, request } = line
    add('env', async (args, context) => await env(args, context, environment(context)))
    add('xargs', async (args, context) => await xargs(args, context, environment(context)))
    add(BREATHE, async (_args, context) => {
      await this.breathe()
      // `$?` in the loop stays what it was; a status that `set -e` would leave on is not handed back.
      const status = Number(context.env.get('?') ?? 0)
      return { stdout: '', stderr: '', exitCode: (context.env.get('SHELLOPTS') ?? '').split(':').includes('errexit') ? 0 : status }
    })
    // A utility spawned with its argument list is GNU's `echo`, which reads none of them.
    if (request.shell === 'sh' && request.argv === undefined) add('echo', async (args) => dashEcho(args))
    add('nohup', async (args, context) => await nohup(args, context, environment(context)))
    add('nice', async (args, context) => await nice(args, context, environment(context)))
    add('uname', async (args) => uname(args))
    add('umask', async (args) => ({ stdout: args.length === 0 ? '0022\n' : '', stderr: '', exitCode: 0 }))
    add('ulimit', async (args) => ({ stdout: args.length < 2 ? 'unlimited\n' : '', stderr: '', exitCode: 0 }))
    add('tar', async (args, context) => await tar(engine, args, context))
    add('node', async (args, context) => await this.program('node', args, context))
    add(SOURCING, async ([file], context) => {
      sourcing.pending = file
      return { stdout: '', stderr: '', exitCode: Number(context.env.get('?') ?? 0) }
    })
    add(PACED, async (args, context) => ({ stdout: pacedText(engine, args.join(' ')), stderr: '', exitCode: Number(context.env.get('?') ?? 0) }))
    add(WRITABLE, async ([path = ''], context) => {
      const at = resolve(context.cwd, path)
      const folder = async (entry: string): Promise<boolean | undefined> => await fsp.stat(entry).then((stats) => (stats as { isDirectory: () => boolean }).isDirectory(), () => undefined)
      const why = await folder(at) === true ? 'Is a directory' : await folder(resolve(at, '..')) !== true ? 'Directory nonexistent' : undefined
      return why === undefined ? { stdout: '', stderr: '', exitCode: 0 } : { stdout: '', stderr: `${request.spelled}: ${String(request.line)}: cannot create ${path}: ${why}\n`, exitCode: 1 }
    })
    for (const [name, found] of bundled) {
      const plain = fixed(name, found)
      const own = name === 'printf' || name === 'echo' ? { ...plain, execute: bytewise(plain.execute.bind(plain)) } : plain
      bundled.set(name, { ...own, execute: async (args, context) => refusal(name, args, request.spelled) ?? statusOf(name, await own.execute(args, context)) })
    }
    const sed = bundled.get('sed') as ShellCommand
    bundled.set('sed', {
      ...sed,
      execute: async (args, context) => {
        const asked = await sedBackups(args, context)
        return Array.isArray(asked) ? await sed.execute(asked, context) : { stdout: '', ...asked }
      }
    })
    this.#shells = new Map(['sh', 'bash'].map((name) => [name, bundled.get(name) as ShellCommand]))
    for (const name of ['sh', 'bash']) add(name, async (args, context) => await this.nested(name, args, context))
    add(PROGRAM, async ([name = '', ...args], context) => await this.program(name, args, context))
    add(DIRECT, async (args, context) => await this.direct(args, context))
    add(RUN, async ([name = 'true', ...args], context) => await bash.commands.get(name)!.execute(args, context))
    add(BACKGROUND, async ([id = ''], context) => this.background(this.tables.jobs[Number(id)] as Job, context))
    add(PIPELINE, async ([id = ''], context) => await this.pipeline(this.tables.pipes[Number(id)] as Stage[], context))
    add(STATUS, async ([status = '0']) => ({ stdout: '', stderr: '', exitCode: Number(status) }))
    add(CANNOT_OPEN, async ([path = ''], context) => {
      const found = path === '' || await fsp.stat(resolve(context.cwd, path)).then(() => true, () => false)
      return found ? { stdout: '', stderr: '', exitCode: 0 } : { stdout: '', stderr: `${request.spelled}: ${String(request.line)}: cannot open ${path}: No such file\n`, exitCode: 2 }
    })
    add(SNAPSHOT, async (_args, context) => {
      this.atExit = Object.fromEntries(context.env)
      return { stdout: '', stderr: '', exitCode: Number(context.env.get('?') ?? 0) }
    })
    add(REPLACED, async () => { this.traps.delete('EXIT'); return { stdout: '', stderr: '', exitCode: 0 } })
    add('__orivon_trap', async (args) => trap(this.traps, args, request.spelled, request.line))
    add('__orivon_reached', async () => { this.reached?.(); return { stdout: '', stderr: '', exitCode: 0 } })
    add('__orivon_jobs', async () => this.jobs.list())
    add('__orivon_wait', async (args) => await this.jobs.wait(args, request.spelled, request.line))
    add('__orivon_kill', async (args, context) => await this.jobs.kill(args, request.spelled, request.line, async (signal) => await this.signalled(signal, context)))
    const session = this
    // A name the shell does not know is one of the app's programs, or nothing. `has` still says which names are the
    // shell's own, which is what `which` and `command -v` answer from.
    bash.commands = new class extends Map<string, ShellCommand> {
      override get (name: string): ShellCommand {
        return bundled.get(name) ?? { name, trusted: true, execute: async (args, context) => await session.program(name, args, context) }
      }

      override has (name: string): boolean { return bundled.has(name) }
      override keys (): MapIterator<string> { return bundled.keys() }
    }()
  }

  /** A long run of commands still lets timers and `kill()` in. */
  async breathe (): Promise<void> {
    if (Date.now() - this.#lastBreak < 10) return
    await new Promise((done) => setTimeout(done, 0))
    this.#lastBreak = Date.now()
  }

  /** `__orivon_direct <flags> <name> ...args`: the command, its output written now. */
  async direct ([flags = '', name = '', ...args]: string[], context: CommandContext): Promise<ShellResult> {
    await this.breathe()
    const out = flags.includes('e') ? 'stderr' : 'stdout'
    const errors = flags.includes('k') ? undefined : flags.includes('m') || flags.includes('e') ? out : 'stderr'
    const to = { out, errors } as const
    if (name === RUN) [name = 'true', ...args] = args
    if (name === PIPELINE) return await this.pipeline(this.tables.pipes[Number(args[0])] as Stage[], context, to)
    if (name === 'sh' || name === 'bash') return await this.nested(name, args, context, to)
    if (name === PROGRAM) return await this.program(args[0] ?? '', args.slice(1), context, to)
    const own = this.#bundled.get(name)
    if (own === undefined || name === 'node') return await this.program(name, args, context, to)
    const result = await own.execute(args, context)
    if (result.stdout !== '') this.io.write(out, bytesOf(result))
    if (errors !== undefined && result.stderr !== '') this.io.write(errors, Buffer.from(this.words(result.stderr)))
    // The engine's count of what a result holds no longer fits one that is emptied, which it refuses.
    const { internalOutputAccounting: _counted, ...rest } = result as ShellResult & { internalOutputAccounting?: unknown }
    return { ...rest, stdout: '', stderr: errors === undefined ? result.stderr : '' }
  }

  /** Where a shell inside this one writes and reads, and what hands its output back where it is not written now. */
  inner (context: CommandContext | undefined, to?: Direct): { io: Io, result: (exitCode: number) => ShellResult } {
    const collected = { stdout: [] as Uint8Array[], stderr: [] as Uint8Array[] }
    const fed = context !== undefined && (context.stdinProvided === true || context.stdin !== '') ? latin1(context.stdin) : undefined
    // A utility that runs this shell (`timeout`) ends it by its own signal.
    const signal = context?.signal === undefined ? this.io.signal : AbortSignal.any([this.io.signal, context.signal])
    return {
      io: {
        signal,
        write: (stream, data) => {
          const target = to === undefined ? undefined : stream === 'stdout' ? to.out : to.errors
          if (target === undefined) collected[stream].push(data)
          else this.io.write(target, data)
        },
        readInput: fed === undefined ? this.io.readInput : async () => fed,
        feedInput: fed === undefined ? this.io.feedInput : (sink) => { sink.write(fed); sink.end() },
        // What a shell of the line leaves is the line's, where it writes to the line's own output.
        ...(to?.errors === undefined || this.io.leave === undefined ? {} : { leave: this.io.leave })
      },
      result: (exitCode) => ({ stdout: Buffer.concat(collected.stdout).toString('latin1'), stderr: Buffer.concat(collected.stderr).toString(), exitCode, stdoutKind: 'bytes' })
    }
  }

  /** `sh` and `bash`, as a command of the line. */
  async nested (name: string, args: string[], context: CommandContext, to?: Direct): Promise<ShellResult> {
    let start = shellStart(name, args, undefined) as ShellStart
    let spelled = name
    const { io, result } = this.inner(context, to)
    const asked = invocationOf(name, args)
    let script = start.script
    if (asked.error === undefined && !asked.command) {
      const [file, ...others] = asked.rest
      if (asked.input || file === undefined) {
        const read = Buffer.from(await io.readInput()).toString()
        script = `${asked.set}${positional(asked.input ? asked.rest : [])}${read}`
      } else {
        // A script file is read and run as a line of its own, so its jobs and traps are this shell's kind too.
        const text = await fsp.readFile(resolve(context.cwd, file)).then((data) => String(data), () => undefined)
        if (text === undefined) return result(await this.missing(name, args, context, io))
        script = `${asked.set}${positional(others)}${text.replace(/^#!.*/, '')}`
        start = { ...start, argv0: file }
        // What a script gets wrong is said in its own name.
        spelled = file
      }
    }
    const line = { ...this.line, request: { ...this.line.request, shell: start.shell, spelled } }
    return result(await interpret(line, io, { script, cwd: context.cwd, env: environment(context), argv0: start.argv0 }))
  }

  /** A script file that cannot be read: the engine's own shell says so. */
  async missing (name: string, args: string[], context: CommandContext, io: Io): Promise<number> {
    const file = invocationOf(name, args).rest[0]
    if (name === 'sh' && file !== undefined) {
      io.write('stderr', Buffer.from(`${name}: 0: cannot open ${file}: No such file\n`))
      return 2
    }
    const answer = await (this.#shells.get(name) as ShellCommand).execute(args, context)
    if (answer.stderr !== '') io.write('stderr', Buffer.from(this.words(answer.stderr)))
    return answer.exitCode
  }

  background (job: Job, context: CommandContext): ShellResult {
    const { env, prefix } = inherited(context)
    const { cwd } = context
    const started = this.jobs.start(job.holds, this.io.signal, async (signal) => await interpret(this.line, {
      signal,
      write: (stream, data) => { if (!signal.aborted) this.io.write(stream, data) },
      // A job's standard input is `/dev/null`, as `sh` gives it without job control.
      readInput: async () => new Uint8Array(0),
      feedInput: (sink) => { sink.end() }
    }, { script: prefix + job.script, cwd, env, argv0: this.line.request.argv0 }))
    context.env.set(LAST_JOB, String(started.pid))
    return { stdout: '', stderr: '', exitCode: 0 }
  }

  async pipeline (stages: readonly Stage[], context: CommandContext, to?: Direct): Promise<ShellResult> {
    const { env, prefix } = inherited(context)
    const { io, result } = this.inner(context, to)
    const statuses = await pipeline(stages, io, async (script, own, stdin) => await interpret(this.line, own, {
      script: prefix + script, cwd: context.cwd, env, argv0: this.line.request.argv0, ...(stdin === undefined ? {} : { stdin })
    }))
    const fails = (context.env.get('SHELLOPTS') ?? '').split(':').includes('pipefail')
    return result((fails ? statuses.findLast((status) => status !== 0) : statuses.at(-1)) ?? 0)
  }

  /** A signal the shell sent itself. */
  async signalled (signal: string, context: CommandContext): Promise<ShellResult> {
    const action = this.traps.get(signal)
    if (action === '') return { stdout: '', stderr: '', exitCode: 0 }
    if (action === undefined) {
      this.ended = 128 + (SIGNALS[signal] ?? 15)
      this.killedBy = true
      this.controller.abort(`SIG${signal}`)
      return { stdout: '', stderr: '', exitCode: this.ended }
    }
    const { env, prefix } = inherited(context)
    const { io, result } = this.inner(context)
    let stayed = false
    const status = await interpret(this.line, io, { script: `${prefix}${action}`, cwd: context.cwd, env, argv0: this.line.request.argv0, jobs: this.jobs, reached: () => { stayed = true } })
    if (!stayed) {
      this.ended = status
      this.controller.abort(`SIG${signal}`)
    }
    return result(0)
  }

  words (stderr: string): string {
    return shellWords(this.line.request.shell, this.line.request.spelled, stderr)
  }

  /** A program of the app, or `node`, through `spawn`; what cannot be found is the shell's 127. */
  async program (name: string, args: string[], context: CommandContext, direct?: Direct): Promise<ShellResult> {
    const child = this.line.startProgram(name, args, { cwd: context.cwd, env: environment(context) })
    const collected = { stdout: [] as Buffer[], stderr: [] as Buffer[] }
    child.stdout?.on('data', (chunk: Buffer) => { if (direct === undefined) collected.stdout.push(chunk); else this.io.write(direct.out, chunk) })
    child.stderr?.on('data', (chunk: Buffer) => {
      if (direct?.errors === undefined) collected.stderr.push(chunk)
      else this.io.write(direct.errors, chunk)
    })
    child.stdin?.on('error', () => {})
    if (context.stdinProvided === true || context.stdin !== '') child.stdin?.end(latin1(context.stdin))
    else if (direct !== undefined) this.io.feedInput({ write: (data, taken) => { if (child.stdin == null) taken?.(); else child.stdin.write(data, () => { taken?.() }) }, end: () => { child.stdin?.end() } })
    else child.stdin?.end()
    // A utility that runs this program (`timeout`) ends it by its own signal.
    const signal = context.signal === undefined ? this.io.signal : AbortSignal.any([this.io.signal, context.signal])
    const stop = (): void => { child.kill((typeof signal.reason === 'string' ? signal.reason : 'SIGTERM') as NodeJS.Signals) }
    signal.addEventListener('abort', stop, { once: true })
    if (signal.aborted) stop()
    const ended = await new Promise<{ code: number | null, signal: string | null, error?: NodeJS.ErrnoException }>((done) => {
      let error: NodeJS.ErrnoException | undefined
      child.on('error', (failure: NodeJS.ErrnoException) => { error = failure })
      child.on('close', (code: number | null, signal: string | null) => { done({ code, signal, ...(error === undefined ? {} : { error }) }) })
      const { leave } = this.io
      if (direct === undefined || leave === undefined) return
      // A program that leaves others running has ended for the shell, whose output they go on writing to.
      child.on('exit', (code: number | null, signal: string | null) => {
        if (!child.leaves) return
        leave({ holds: true, done: new Promise((resolve) => { child.on('close', resolve) }), kill: (name) => { child.killGroup(name) } })
        const drained = (): void => {
          if ([child.stdout, child.stderr].some((stream) => stream !== null && stream.readableLength > 0)) setTimeout(drained)
          else done({ code, signal })
        }
        setTimeout(drained)
      })
    })
    signal.removeEventListener('abort', stop)
    if (ended.error !== undefined) return await this.cannotRun(name, args, context, ended.error, direct)
    const exitCode = ended.signal === null ? ended.code ?? 0 : 128 + (SIGNALS[ended.signal.replace(/^SIG/, '')] ?? 15)
    return {
      stdout: Buffer.concat(collected.stdout).toString('latin1'),
      stderr: Buffer.concat(collected.stderr).toString(),
      exitCode,
      stdoutKind: 'bytes'
    }
  }

  async cannotRun (name: string, args: string[], context: CommandContext, error: NodeJS.ErrnoException, direct?: { errors: 'stdout' | 'stderr' | undefined }): Promise<ShellResult> {
    const { shell, spelled } = this.line.request
    let message: string
    let exitCode = 126
    if (error.code === 'ENOENT' || error.code === 'EACCES') {
      // A file of the app's that is no WebAssembly program is a script for the shell.
      const path = name.includes('/') ? resolve(context.cwd, name) : undefined
      const script = path === undefined ? undefined : await fsp.stat(path).then((stats) => (stats as { isFile: () => boolean }).isFile(), () => false)
      const run = (context as CommandContext & { exec?: (script: string, options: object) => Promise<ShellResult> }).exec
      if (script === true && run !== undefined) {
        const result = await run('bash', { cwd: context.cwd, args: [path, ...args] })
        if (direct === undefined) return result
        if (result.stdout !== '') this.io.write('stdout', bytesOf(result))
        if (result.stderr !== '') this.io.write('stderr', Buffer.from(this.words(result.stderr)))
        return { stdout: '', stderr: '', exitCode: result.exitCode }
      }
      if (error.code === 'EACCES') message = `${spelled}: ${String(this.line.request.line)}: ${name}: Permission denied\n`
      else {
        message = notFound(shell, name, this.line.request.line, spelled)
        exitCode = 127
      }
    } else message = `${spelled}: ${String(this.line.request.line)}: ${name}: ${error.code === 'ENOEXEC' ? 'Exec format error' : error.message}\n`
    if (direct?.errors === undefined) return { stdout: '', stderr: message, exitCode }
    this.io.write(direct.errors, Buffer.from(message))
    return { stdout: '', stderr: '', exitCode }
  }
}

/** Whether `script` reads its standard input and whether it ends in the middle, or undefined where it does not parse. */
function probe (engine: Engine, script: string): { readers: ShellNode[], open: boolean } | undefined {
  let found: { readers: ShellNode[], open: boolean } = { readers: [], open: false }
  let broken = false
  const parser = new engine.Bash({ defenseInDepth: false })
  parser.registerTransformPlugin({
    name: 'probe',
    transform: ({ ast }) => { found = { readers: inputReaders(ast), open: endsOpen(ast) }; broken = hasSyntaxError(ast); return { ast } }
  })
  try {
    parser.transform(script)
  } catch {
    return undefined
  }
  return broken ? undefined : found
}

/** Whether each reader is a utility whose options it refuses, tried with no input over files of its own. */
async function allRefused (engine: Engine, readers: readonly ShellNode[], spelled: string): Promise<boolean> {
  const known = new Set(engine.getCommandNames())
  for (const node of readers) {
    const words = [node.name as ShellNode, ...node.args as ShellNode[]].map(literal)
    const [name = '', ...args] = words as string[]
    if (words.includes(undefined) || !known.has(name) || name === 'sh' || name === 'bash' || name === 'xargs' || !args.some((arg) => arg.startsWith('-'))) return false
    if (refusal(name, args, spelled) !== undefined) continue
    const tried = await new engine.Bash({ defenseInDepth: false }).exec(words.map((word) => `'${(word as string).replace(/'/g, "'\\''")}'`).join(' '))
    if (!/(invalid option|unrecognized option)/.test(tried.stderr)) return false
  }
  return true
}

/** The variables of a shell, as one started beside it has them: the exported ones its environment, the rest set first. */
function inherited (context: CommandContext): { env: Record<string, string>, prefix: string } {
  const env = environment(context)
  const quoted = (text: string): string => `'${text.replace(/'/g, "'\\''")}'`
  const own = [...context.env].filter(([name]) => /^[A-Za-z_]\w*$/.test(name) && !Object.hasOwn(env, name) && !KEPT.has(name))
  const count = Number(context.env.get('#') ?? 0)
  const positional = count > 0 ? `set -- ${Array.from({ length: count }, (_, at) => quoted(context.env.get(String(at + 1)) ?? '')).join(' ')}\n` : ''
  // What the script set, after the assignments above: each new shell starts with every option off and the usual IFS.
  const on = (context.env.get('SHELLOPTS') ?? '').split(':')
  const options = OPTIONS.filter((option) => on.includes(option)).map((option) => `set -o ${option}\n`).join('')
  const separators = context.env.get('IFS')
  const ifs = separators === undefined || separators === ' \t\n' ? '' : `IFS=${quoted(separators)}\n`
  return { env, prefix: own.map(([name, value]) => `${name}=${quoted(value)}\n`).join('') + positional + ifs + options }
}

const OPTIONS = ['errexit', 'noglob', 'nounset', 'noclobber', 'pipefail', 'allexport']

/** The variables the engine sets for itself. */
const KEPT = new Set(['IFS', 'PWD', 'OLDPWD', 'OPTIND', 'SHELLOPTS', 'BASHOPTS', 'PPID', 'UID', 'EUID', 'BASHPID'])

interface Script {
  readonly script: string
  readonly cwd: string
  readonly env: Record<string, string>
  readonly argv0: string
  /** Arguments of the first command that are never parsed. */
  readonly argv?: readonly string[]
  readonly stdin?: Uint8Array
  /** Called where the script runs to its end without `exit`. */
  readonly reached?: () => void
  /** Called where a signal the shell sent itself ended it. */
  readonly signalled?: (signal: NodeJS.Signals) => void
  /** The jobs of the shell a `trap`'s command belongs to, which it names and that shell waits for. */
  readonly jobs?: Jobs
}

/** Runs one shell over `io` to the end of its jobs, and answers its exit status. */
async function interpret (line: Line, io: Io, run: Script): Promise<number> {
  const { engine, request } = line
  const sourcing: Sourced = { pending: undefined, pace: (text) => pacedText(engine, text) }
  const bash = new engine.Bash({
    fs: shellFiles(sourcing),
    cwd: run.cwd,
    // The engine's limits are for untrusted scripts; `sh` has none an app meets.
    executionLimits: { maxCommandCount: 100_000_000, maxLoopIterations: 100_000_000, maxCallDepth: 1000, maxOutputSize: 1 << 30, maxStringLength: 1 << 28 },
    defenseInDepth: false
  })
  const session = new Session(line, bash, io, sourcing)
  if (run.jobs !== undefined) session.jobs = run.jobs
  let stdin = run.stdin
  // The whole input is read first where the script reads it: the engine takes it as one string.
  const text = [run.script, ...(run.argv ?? []).map((arg) => `'${arg.replace(/'/g, "'\\''")}'`)].join(' ')
  const found = probe(engine, text)
  if (found?.open === true) {
    io.write('stderr', Buffer.from(`${request.spelled}: ${String(run.script.split('\n').length)}: Syntax error: end of file unexpected\n`))
    return 2
  }
  // The engine runs what precedes a syntax error, so a script that does not parse is left to it unrewritten: it says
  // why, and nothing has written ahead of the message.
  if (found !== undefined) {
    const known = new Set(engine.getCommandNames())
    for (const name of [...SHELL_WORDS, DIRECT, BREATHE, REPLACED, RUN, PACED, SOURCING, WRITABLE]) known.add(name)
    // The engine parses again for each command a utility runs (`find -exec`, `xargs`, `timeout`), and what that command
    // writes goes where the utility's own output goes: only the line itself is rewritten to write at once.
    let ofLine = true
    bash.registerTransformPlugin({
      name: 'orivon',
      transform: ({ ast }) => {
        if (!ofLine) return { ast: rewritePaths(ast) }
        ofLine = false
        session.tables = rewriteShell(ast, engine, request.shell, known)
        paceLater(engine, ast)
        const prepared = prepareScript(ast)
        if (run.reached !== undefined) (prepared.statements as unknown[]).push({ type: 'Statement', pipelines: [{ type: 'Pipeline', commands: [{ type: 'SimpleCommand', name: word('__orivon_reached'), args: [], assignments: [], redirections: [], line: 1 }], negated: false }], operators: [], background: false })
        return { ast: prepared }
      }
    })
  }
  session.reached = run.reached
  // A command that only says its options are wrong reads nothing, so the caller's input is not waited for.
  if (found !== undefined && found.readers.length > 0 && stdin === undefined && !await allRefused(engine, found.readers, request.spelled)) stdin = await io.readInput()
  const options = {
    cwd: run.cwd,
    env: { ...run.env, 0: run.argv0 },
    replaceEnv: true,
    rawScript: true,
    signal: session.controller.signal,
    ...(run.argv === undefined ? {} : { args: [...run.argv] }),
    ...(stdin === undefined ? {} : { stdin: Buffer.from(stdin).toString('latin1'), stdinKind: 'bytes' })
  }
  const emit = (result: ShellResult): void => {
    if (result.stdout !== '') io.write('stdout', bytesOf(result))
    if (result.stderr !== '') io.write('stderr', Buffer.from(session.words(result.stderr)))
  }
  let status: number
  let variables: Record<string, string> = run.env
  try {
    const result = await bash.exec(run.script, options) as ShellResult & { env?: Record<string, string> }
    // A shell stopped from outside has nothing to say of it.
    if (session.ended === undefined && !io.signal.aborted) emit(result)
    status = session.ended ?? result.exitCode
    variables = session.atExit ?? result.env ?? variables
  } catch (error) {
    if (session.ended === undefined && !io.signal.aborted) throw error
    status = session.ended ?? 141
  }
  if (session.ended !== undefined && typeof session.controller.signal.reason === 'string' && session.killedBy) run.signalled?.(session.controller.signal.reason as NodeJS.Signals)
  const action = session.traps.get('EXIT')
  if (action !== undefined && action !== '' && !io.signal.aborted) {
    const env = Object.fromEntries(Object.entries(variables).filter(([name]) => /^[A-Za-z_]\w*$/.test(name) && !KEPT.has(name)))
    status = await interpret(line, io, { script: `${STATUS} ${String(status)}\n${action}\n${STATUS} ${String(status)}`, cwd: variables.PWD ?? run.cwd, env, argv0: run.argv0, jobs: session.jobs })
  }
  if (run.jobs !== undefined) return status
  if (io.leave === undefined || io.signal.aborted) await session.jobs.drain()
  else session.jobs.leave(io.leave)
  return status
}

/** Names the shell answers to that are not among the engine's commands: builtins of the interpreter and its own. */
const SHELL_WORDS = ['cd', ':', '.', 'source', 'eval', 'exit', 'export', 'set', 'read', 'shift', 'unset', 'local', 'readonly', 'return', 'break', 'continue', 'trap', 'kill', 'jobs', 'wait', 'exec', 'command', 'type', 'test', '[', '[[', 'true', 'false', 'echo', 'printf', 'pwd', 'uname', 'tar', 'nohup', 'nice', 'umask', 'ulimit', 'getopts', 'let', 'declare', 'typeset', 'hash', 'mapfile', 'readarray', 'pushd', 'popd', 'dirs', 'shopt', 'builtin']

/** Runs `request` and answers its exit status; what it wrote has gone to `host.write` by then. */
export async function runSession (request: ShellRequest, host: ShellHost): Promise<{ code: number | null, signal: NodeJS.Signals | null }> {
  const engine = await loadEngine()
  const line = { engine, request, startProgram: host.startProgram }
  let signal: NodeJS.Signals | null = null
  const code = await interpret(line, host, {
    script: request.script, cwd: request.cwd, env: request.env, argv0: request.argv0, ...(request.argv === undefined ? {} : { argv: request.argv }), signalled: (name) => { signal = name }
  })
  return signal === null ? { code, signal } : { code: null, signal }
}
