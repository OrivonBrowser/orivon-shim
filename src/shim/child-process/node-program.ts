// `node` as a program. `spawn(process.execPath, [script])`, `node`, `node.exe`
// and `/usr/bin/env node` run JavaScript: a script the site serves runs as
// `fork` runs it; a string (`-e`, `-p`, stdin) or a file the program wrote in
// the site's folder runs in the site's copy of node-runner.js, started as an
// ordinary fork.

import { parseEnv } from '../polyfills/dotenv.js'
import { servedAddress } from '../polyfills/page-file-url.js'
import { VIRTUAL_ROOT } from '../virtual-root.js'
import { parseNodeOptions, type EnvFile, type NodeInvocation, type Refusal } from './node-arguments.js'
import type { ForkStart } from '../worker/protocol.js'
import type { ChildProcess } from './child.js'
import { spawnError } from './program.js'

export { parseNodeArguments, type NodeInvocation } from './node-arguments.js'

/** The path `process.execPath` answers, which names Node though no file is there. */
export const NODE_PATH = '/usr/local/bin/node'

/** The file a site serves so that `node -e` and scripts in its folder run (`shimAssets()`). */
export const RUNNER_FILE = 'orivon-node.js'

const NODE_NAMES: ReadonlySet<string> = new Set(['node', 'node.exe', NODE_PATH, '/usr/bin/node', '/bin/node'])

function execPathOf (): string {
  const path = (globalThis as { process?: { execPath?: string } }).process?.execPath
  return path !== undefined && path !== '' ? path : NODE_PATH
}

export function isNodePath (command: string): boolean {
  return NODE_NAMES.has(command) || command === execPathOf()
}

export interface NodeCommand {
  readonly args: readonly string[]
  /** What `env` puts in front of the program: the environment it starts with, and takes from. */
  readonly env: (env: Readonly<Record<string, string>>) => Record<string, string>
}

/** The arguments after `node`, when `command` runs Node; `undefined` for any other program. */
export function nodeArguments (command: string, args: readonly string[]): readonly string[] | undefined {
  return nodeCommand(command, args)?.args
}

/** `node` itself, or `env` in front of it: `env A=1 node a.js`, `env -i -u B node a.js`. */
export function nodeCommand (command: string, args: readonly string[]): NodeCommand | undefined {
  if (isNodePath(command)) return { args, env: (env) => ({ ...env }) }
  if (command !== '/usr/bin/env' && command !== 'env') return undefined
  let empty = false
  const unset: string[] = []
  const set: Array<readonly [string, string]> = []
  let index = 0
  for (; index < args.length; index++) {
    const arg = args[index] as string
    if (arg === '-i' || arg === '-' || arg === '--ignore-environment') empty = true
    else if (arg === '-u' || arg === '--unset') unset.push(args[++index] ?? '')
    else if (arg.startsWith('--unset=')) unset.push(arg.slice(8))
    else if (/^[^-=][^=]*=/.test(arg)) set.push([arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)])
    else break
  }
  if (index >= args.length || !isNodePath(args[index] as string)) return undefined
  return {
    args: args.slice(index + 1),
    env: (env) => {
      const made: Record<string, string> = empty ? {} : { ...env }
      for (const name of unset) delete made[name]
      for (const [name, value] of set) made[name] = value
      return made
    }
  }
}

/** `path` against `directory`, as `path.posix.resolve` does it. */
function resolvePath (directory: string, path: string): string {
  const parts: string[] = []
  for (const part of `${path.startsWith('/') ? '' : `${directory}/`}${path}`.split('/')) {
    if (part === '..') parts.pop()
    else if (part !== '' && part !== '.') parts.push(part)
  }
  return `/${parts.join('/')}`
}

/** A path below the site's folder is the address the site serves at that place. */
export function servedPath (path: string): string {
  return path === VIRTUAL_ROOT || path.startsWith(`${VIRTUAL_ROOT}/`) ? path.slice(VIRTUAL_ROOT.length) || '/' : path
}

/** The address of the site's `path`, or `undefined` for one that names another origin. A backslash, a tab, a line break, `?` and `#` are part of a file's name, not of an address. */
function siteAddress (path: string): string | undefined {
  const url = new URL(path.replace(/[\\\t\n\r?#]/g, encodeURIComponent), origin())
  return url.origin === new URL(origin()).origin ? url.href : undefined
}

function origin (): string {
  return (globalThis as { location?: { origin?: string } }).location?.origin ?? ''
}

/** The URL of a script the site serves at `url`; a missing file answered with a page is none. */
async function servedScript (url: string): Promise<string | undefined> {
  const response = await fetch(url).catch(() => undefined)
  if (response?.ok !== true) return undefined
  if ((response.headers?.get('content-type') ?? '').includes('text/html')) return undefined
  return url
}

async function runnerUrl (): Promise<string | undefined> {
  const href = (globalThis as { location?: { href?: string } }).location?.href
  const beside = href !== undefined && /^https?:/.test(href) ? [new URL(RUNNER_FILE, href).href] : []
  for (const url of new Set([...beside, new URL(`/${RUNNER_FILE}`, origin()).href])) {
    const found = await servedScript(url)
    if (found !== undefined) return found
  }
  return undefined
}

export async function inFolder (path: string): Promise<boolean> {
  if (!path.startsWith(`${VIRTUAL_ROOT}/`)) return false
  try {
    const fs = await import('../fs/promises.js')
    await fs.default.stat(path)
    return true
  } catch {
    return false
  }
}

export interface NodeStart {
  readonly command: string
  readonly args: readonly string[]
  readonly env: Readonly<Record<string, string>>
  readonly cwd: string
  readonly ipc: boolean
  readonly serialization: ForkStart['serialization']
  readonly argv0: string
  readonly pid: number
  readonly ppid: number
}

export type ForkRequest = Omit<ForkStart, 'orivon'>

/** `node` as it ended without running anything: what it wrote, and its status. */
export interface NodeExit {
  readonly exit: number
  readonly stderr: string
}

const refused = (start: NodeStart, { message, code }: Refusal): NodeExit => ({ exit: code, stderr: code === 9 ? `${start.argv0}: ${message}\n` : `${message}\n` })

/** The environment with `--env-file`'s entries under it: what the environment already names wins, and a later file wins over an earlier one. */
async function withEnvFiles (files: readonly EnvFile[], start: NodeStart): Promise<{ env: Record<string, string>, stderr: string } | NodeExit> {
  const read: Record<string, string> = {}
  let stderr = ''
  for (const { path, required } of files) {
    let text: string
    try {
      const fs = await import('../fs/promises.js')
      text = String(await fs.default.readFile(resolvePath(start.cwd, path), 'utf8'))
    } catch {
      if (required) return { exit: 9, stderr: `${start.argv0}: ${path}: not found\n` }
      stderr += `${path} not found. Continuing without it.\n`
      continue
    }
    Object.assign(read, parseEnv(text))
  }
  return { env: { ...read, ...start.env }, stderr }
}

/** The fork that runs `node` as `given` says, how `node` ended where it starts nothing, or the error `spawn` reports when the site serves nothing that can run it. */
export async function nodeForkStart (given: NodeInvocation, start: NodeStart): Promise<ForkRequest | NodeExit> {
  if (given.refusal !== undefined) return refused(start, given.refusal)
  const files = await withEnvFiles(given.envFiles, start)
  if ('exit' in files) return files
  const { env, stderr } = files
  const options = parseNodeOptions(env['NODE_OPTIONS'])
  if (options.refusal !== undefined) return refused(start, options.refusal)
  const title = given.title ?? options.title
  const invocation: NodeInvocation = { ...given, requires: [...options.requires, ...given.requires], imports: [...options.imports, ...given.imports] }
  const { cwd, serialization, pid, ppid, argv0 } = start
  const execPath = execPathOf()
  const fork = (url: string, argv: readonly string[]): ForkRequest => ({
    type: 'fork', url, argv, env, cwd, serialization, pid, ppid, argv0, execArgv: invocation.execArgv,
    ...(title === undefined ? {} : { title }),
    ...(stderr === '' ? {} : { stderr })
  })
  let script = invocation.script === undefined ? undefined : resolvePath(cwd, invocation.script)
  if (script !== undefined && !invocation.print && !invocation.check && invocation.requires.length === 0 && invocation.imports.length === 0) {
    // A script the build bundled for a child (bundler/child-modules.ts): its argv[1] stays the path the program named.
    const built = servedAddress(script) ?? servedAddress(`${script}.js`)
    if (built !== undefined) return fork(built, [execPath, script, ...invocation.args])
    if (!await inFolder(script) && !await inFolder(`${script}.js`)) {
      const path = servedPath(script)
      for (const candidate of [path, `${path}.js`]) {
        const address = siteAddress(candidate)
        const url = address === undefined ? undefined : await servedScript(address)
        if (url !== undefined) return fork(url, [execPath, new URL(url).pathname, ...invocation.args])
      }
    }
  }
  const runner = await runnerUrl()
  if (runner === undefined) {
    throw spawnError('ENOENT', start.command, start.args, `the site serves no ${RUNNER_FILE}, which runs a string or a file of the site's folder`)
  }
  if (script !== undefined && !await inFolder(script) && !await inFolder(`${script}.js`) && !await inFolder(`${script}.json`)) script = servedPath(script)
  const spec = { ...invocation, ...(script === undefined ? {} : { script }), execPath, ipc: start.ipc, origin: origin() }
  return fork(runner, [execPath, new URL(runner).pathname, JSON.stringify(spec)])
}

/** A `node` that runs no program of the app's: it writes what it has to say and ends. */
export function answerExit (child: ChildProcess, stdout: string, stderr: string, code: number): void {
  const post = (message: unknown): void => { queueMicrotask(() => { worker.onmessage?.({ data: message } as MessageEvent) }) }
  const worker: Parameters<ChildProcess['attach']>[0] = {
    onmessage: null,
    onerror: null,
    postMessage: () => {},
    terminate: () => {}
  }
  child.attach(worker, { dispose: async () => {} })
  post({ type: 'started' })
  if (stdout !== '') post({ type: 'output', stream: 'stdout', data: new TextEncoder().encode(stdout) })
  if (stderr !== '') post({ type: 'output', stream: 'stderr', data: new TextEncoder().encode(stderr) })
  post({ type: 'exit', code, signal: null })
}

/** `node --version`: the one answer that needs no Worker. */
export function answerVersion (child: ChildProcess): void {
  const version = (globalThis as { process?: { version?: string } }).process?.version ?? 'v24.11.1'
  answerExit(child, `${version}\n`, '', 0)
}
