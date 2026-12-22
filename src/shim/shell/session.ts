// One command line, run by the engine in the realm that asked: the files of the app, the utilities, the app's own
// programs through `spawn`, and the output handed on as it comes where the order allows (script.ts). Loaded with the
// engine on the first command that needs a shell (run.ts).

import { Buffer } from 'buffer'
import { resolve } from 'path/posix'
import fsp from '../fs/promises.js'
import { loadEngine, type CommandContext, type Engine, type ShellResult } from './engine.js'
import type { Bash, ShellCommand } from './engine.generated.mjs'
import { shellFiles } from './files.js'
import { notFound, shellWords } from './messages.js'
import { DIRECT, PROGRAM, hasSyntaxError, needsInput, prepareScript } from './script.js'
import { tar, trap, uname } from './tools.js'
import type { ProgramStarter, ShellRequest } from './run.js'

export interface ShellHost {
  write: (stream: 'stdout' | 'stderr', data: Uint8Array) => void
  /** The whole of the script's standard input, once it has ended. */
  readInput: () => Promise<Uint8Array>
  /** The standard input as it arrives, for a program that takes it live. */
  feedInput: (sink: { write: (data: Uint8Array) => void, end: () => void }) => void
  signal: AbortSignal
  startProgram: ProgramStarter
}

const SIGNAL_NUMBERS: Readonly<Record<string, number>> = { SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGABRT: 6, SIGKILL: 9, SIGTERM: 15 }

const latin1 = (text: string): Uint8Array => Buffer.from(text, 'latin1')

function bytesOf (result: ShellResult): Uint8Array {
  return Buffer.from(result.stdout, result.stdoutKind === 'bytes' || result.stdoutEncoding === 'binary' ? 'latin1' : 'utf8')
}

/** The names the shell keeps for itself (`$0`, `$?`), never part of a child's environment. */
function environment (context: CommandContext): Record<string, string> {
  return Object.fromEntries(Object.entries(context.exportedEnv ?? {}).filter(([name]) => name !== '0' && name !== '?'))
}

/** One engine, one command line: the state (`cd`, variables) is that line's own, as a new `sh` has. */
class Session {
  #lastBreak = Date.now()
  readonly #bundled: Map<string, ShellCommand>

  constructor (readonly engine: Engine, readonly bash: Bash, readonly request: ShellRequest, readonly host: ShellHost) {
    const bundled = bash.commands
    this.#bundled = bundled
    for (const name of ['env', 'printenv']) {
      const own = bundled.get(name) as ShellCommand
      bundled.set(name, { ...own, execute: async (args, context) => await own.execute(args, { ...context, exportedEnv: environment(context) }) })
    }
    const add = (name: string, execute: ShellCommand['execute']): void => { bundled.set(name, { name, trusted: true, execute }) }
    add('uname', async (args) => uname(args))
    add('trap', async (args) => trap(args))
    add('umask', async (args) => ({ stdout: args.length === 0 ? '0022\n' : '', stderr: '', exitCode: 0 }))
    add('ulimit', async (args) => ({ stdout: args.length < 2 ? 'unlimited\n' : '', stderr: '', exitCode: 0 }))
    add('tar', async (args, context) => await tar(engine, args, context))
    add('node', async (args, context) => await this.program('node', args, context))
    add(PROGRAM, async ([name = '', ...args], context) => await this.program(name, args, context))
    add(DIRECT, async (args, context) => await this.direct(args, context))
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
    const own = this.#bundled.get(name)
    if (own === undefined || name === 'node') {
      const result = await this.program(name, args, context, { out, errors, live: true })
      return result
    }
    const result = await own.execute(args, context)
    if (result.stdout !== '') this.host.write(out, bytesOf(result))
    if (errors !== undefined && result.stderr !== '') this.host.write(errors, Buffer.from(this.words(result.stderr)))
    return { exitCode: result.exitCode, stdout: '', stderr: errors === undefined ? result.stderr : '' }
  }

  words (stderr: string): string {
    return shellWords(this.request.shell, this.request.spelled, stderr)
  }

  /** A program of the app, or `node`, through `spawn`; what cannot be found is the shell's 127. */
  async program (name: string, args: string[], context: CommandContext, direct?: { out: 'stdout' | 'stderr', errors: 'stdout' | 'stderr' | undefined, live: boolean }): Promise<ShellResult> {
    const child = this.host.startProgram(name, args, { cwd: context.cwd, env: environment(context) })
    const collected = { stdout: [] as Buffer[], stderr: [] as Buffer[] }
    child.stdout?.on('data', (chunk: Buffer) => { if (direct === undefined) collected.stdout.push(chunk); else this.host.write(direct.out, chunk) })
    child.stderr?.on('data', (chunk: Buffer) => {
      if (direct?.errors === undefined) collected.stderr.push(chunk)
      else this.host.write(direct.errors, chunk)
    })
    child.stdin?.on('error', () => {})
    if (context.stdinProvided === true || context.stdin !== '') child.stdin?.end(latin1(context.stdin))
    else if (direct?.live === true) this.host.feedInput({ write: (data) => { child.stdin?.write(data) }, end: () => { child.stdin?.end() } })
    else child.stdin?.end()
    const stop = (): void => { child.kill('SIGTERM') }
    context.signal?.addEventListener('abort', stop, { once: true })
    this.host.signal.addEventListener('abort', stop, { once: true })
    const ended = await new Promise<{ code: number | null, signal: string | null, error?: NodeJS.ErrnoException }>((done) => {
      let error: NodeJS.ErrnoException | undefined
      child.on('error', (failure: NodeJS.ErrnoException) => { error = failure })
      child.on('close', (code: number | null, signal: string | null) => { done({ code, signal, ...(error === undefined ? {} : { error }) }) })
    })
    context.signal?.removeEventListener('abort', stop)
    this.host.signal.removeEventListener('abort', stop)
    if (ended.error !== undefined) return await this.cannotRun(name, args, context, ended.error, direct)
    const exitCode = ended.signal === null ? ended.code ?? 0 : 128 + (SIGNAL_NUMBERS[ended.signal] ?? 15)
    return {
      stdout: Buffer.concat(collected.stdout).toString('latin1'),
      stderr: Buffer.concat(collected.stderr).toString(),
      exitCode,
      stdoutKind: 'bytes'
    }
  }

  async cannotRun (name: string, args: string[], context: CommandContext, error: NodeJS.ErrnoException, direct?: { errors: 'stdout' | 'stderr' | undefined }): Promise<ShellResult> {
    const { shell, spelled } = this.request
    let message: string
    let exitCode = 126
    if (error.code === 'ENOENT') {
      // A file of the app's that is no WebAssembly program is a script for the shell.
      const path = name.includes('/') ? resolve(context.cwd, name) : undefined
      const script = path === undefined ? undefined : await fsp.stat(path).then((stats) => (stats as { isFile: () => boolean }).isFile(), () => false)
      const run = (context as CommandContext & { exec?: (script: string, options: object) => Promise<ShellResult> }).exec
      if (script === true && run !== undefined) {
        const result = await run('bash', { cwd: context.cwd, args: [path, ...args] })
        if (direct === undefined) return result
        if (result.stdout !== '') this.host.write('stdout', bytesOf(result))
        if (result.stderr !== '') this.host.write('stderr', Buffer.from(this.words(result.stderr)))
        return { stdout: '', stderr: '', exitCode: result.exitCode }
      }
      message = notFound(shell, name, this.request.line, spelled)
      exitCode = 127
    } else message = `${spelled}: ${String(this.request.line)}: ${name}: ${error.code === 'ENOEXEC' ? 'Exec format error' : error.message}\n`
    if (direct?.errors === undefined) return { stdout: '', stderr: message, exitCode }
    this.host.write(direct.errors, Buffer.from(message))
    return { stdout: '', stderr: '', exitCode }
  }
}

/** Whether `script` reads its standard input, or undefined where it does not parse. */
function probe (engine: Engine, script: string): boolean | undefined {
  let reads = false
  let broken = false
  const parser = new engine.Bash({ defenseInDepth: false })
  parser.registerTransformPlugin({ name: 'probe', transform: ({ ast }) => { reads = needsInput(ast); broken = hasSyntaxError(ast); return { ast } } })
  try {
    parser.transform(script)
  } catch {
    return undefined
  }
  return broken ? undefined : reads
}

/** Runs `request` and answers its exit status; what it wrote has gone to `host.write` by then. */
export async function runSession (request: ShellRequest, host: ShellHost): Promise<number> {
  const engine = await loadEngine()
  const bash = new engine.Bash({
    fs: shellFiles(),
    cwd: request.cwd,
    // The engine's limits are for untrusted scripts; `sh` has none an app meets.
    executionLimits: { maxCommandCount: 100_000_000, maxLoopIterations: 100_000_000, maxCallDepth: 1000, maxOutputSize: 1 << 30, maxStringLength: 1 << 28 },
    defenseInDepth: false
  })
  const session = new Session(engine, bash, request, host)
  const options = { cwd: request.cwd, env: { ...request.env, 0: request.argv0 }, replaceEnv: true, rawScript: true, signal: host.signal }
  let stdin: Uint8Array | undefined
  // The whole input is read first where the script reads it: the engine takes it as one string.
  const line = [request.script, ...(request.argv ?? []).map((arg) => `'${arg.replace(/'/g, "'\\''")}'`)].join(' ')
  const read = probe(engine, line)
  // The engine runs what precedes a syntax error, so a script that does not parse is left to it unrewritten: it says
  // why, and nothing has written ahead of the message.
  if (read !== undefined) bash.registerTransformPlugin({ name: 'orivon', transform: ({ ast }) => ({ ast: prepareScript(ast) }) })
  if (read === true) stdin = await host.readInput()
  const result = await bash.exec(request.script, {
    ...options,
    ...(request.argv === undefined ? {} : { args: request.argv }),
    ...(stdin === undefined ? {} : { stdin: Buffer.from(stdin).toString('latin1'), stdinKind: 'bytes' })
  })
  if (result.stdout !== '') host.write('stdout', bytesOf(result))
  if (result.stderr !== '') host.write('stderr', Buffer.from(session.words(result.stderr)))
  return result.exitCode
}
