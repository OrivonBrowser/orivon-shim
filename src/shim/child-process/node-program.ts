// `node` as a program. `spawn(process.execPath, [script])`, `node`, `node.exe`
// and `/usr/bin/env node` run JavaScript: a script the site serves runs as
// `fork` runs it; a string (`-e`, `-p`, stdin) or a file the program wrote in
// the site's folder runs in the site's copy of node-runner.js, started as an
// ordinary fork.

import { servedAddress } from '../polyfills/page-file-url.js'
import { VIRTUAL_ROOT } from '../virtual-root.js'
import type { ForkStart } from '../worker/protocol.js'
import type { ChildProcess } from './child.js'
import { spawnError } from './program.js'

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

/** The arguments after `node`, when `command` runs Node; `undefined` for any other program. */
export function nodeArguments (command: string, args: readonly string[]): readonly string[] | undefined {
  if (isNodePath(command)) return args
  if ((command === '/usr/bin/env' || command === 'env') && args.length > 0 && isNodePath(args[0] as string)) return args.slice(1)
  return undefined
}

export interface NodeInvocation {
  readonly execArgv: readonly string[]
  /** Exactly one of these three names what runs; none means the program comes on stdin. */
  readonly script?: string
  readonly source?: string
  readonly version?: boolean
  readonly print: boolean
  readonly check: boolean
  readonly module: boolean
  readonly requires: readonly string[]
  readonly imports: readonly string[]
  readonly args: readonly string[]
}

/** Flags whose value is the next argument. Any other flag of Node's has nothing to set up in a Worker and is skipped. */
const VALUE_FLAGS: ReadonlySet<string> = new Set([
  '--loader', '--experimental-loader', '--conditions', '-C', '--title', '--env-file', '--max-http-header-size', '--stack-size', '--max-old-space-size', '--input-type'
])

export function parseNodeArguments (args: readonly string[]): NodeInvocation {
  const execArgv: string[] = []
  const requires: string[] = []
  const imports: string[] = []
  let source: string | undefined
  let print = false
  let check = false
  let version = false
  let module = false
  let index = 0
  let stdin = false
  for (; index < args.length; index++) {
    const arg = args[index] as string
    if (arg === '--') { index++; break }
    // Node keeps the dash as the first of the program's arguments.
    if (arg === '-') { stdin = true; break }
    if (!arg.startsWith('-')) break
    const equals = arg.startsWith('--') ? arg.indexOf('=') : -1
    const name = equals === -1 ? arg : arg.slice(0, equals)
    const value = (): string => equals === -1 ? args[++index] ?? '' : arg.slice(equals + 1)
    execArgv.push(arg)
    const taken = index
    if (name === '-e' || name === '--eval') source = value()
    else if (name === '-p' || name === '--print' || name === '-pe') { print = true; if (equals !== -1 || (args[index + 1] !== undefined)) source = value() }
    else if (name === '-c' || name === '--check') check = true
    else if (name === '-v' || name === '--version') version = true
    else if (name === '-r' || name === '--require') requires.push(value())
    else if (name === '--import') imports.push(value())
    else if (name === '--input-type') module = value() === 'module'
    else if (VALUE_FLAGS.has(name) && equals === -1) value()
    if (index !== taken) execArgv.push(args[index] as string)
  }
  const rest = args.slice(index)
  const script = source === undefined && !stdin && !version ? rest[0] : undefined
  return {
    execArgv, print, check, module, requires, imports,
    args: script === undefined ? rest : rest.slice(1),
    ...(script === undefined ? {} : { script }),
    ...(source === undefined ? {} : { source }),
    ...(version ? { version } : {})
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
}

export type ForkRequest = Omit<ForkStart, 'orivon'>

/** The fork that runs `node` as `args` say, or the error `spawn` reports when the site serves nothing that can. */
export async function nodeForkStart (invocation: NodeInvocation, start: NodeStart): Promise<ForkRequest> {
  const { env, cwd, serialization } = start
  const execPath = execPathOf()
  const fork = (url: string, argv: readonly string[]): ForkRequest => ({ type: 'fork', url, argv, env, cwd, serialization })
  let script = invocation.script === undefined ? undefined : resolvePath(cwd, invocation.script)
  if (script !== undefined && !invocation.print && !invocation.check && invocation.requires.length === 0 && invocation.imports.length === 0) {
    // A script the build bundled for a child (bundler/child-modules.ts): its argv[1] stays the path the program named.
    const built = servedAddress(script) ?? servedAddress(`${script}.js`)
    if (built !== undefined) return fork(built, [execPath, script, ...invocation.args])
    if (!await inFolder(script)) {
      const path = servedPath(script)
      for (const candidate of [path, `${path}.js`]) {
        const url = await servedScript(new URL(candidate, origin()).href)
        if (url !== undefined) return fork(url, [execPath, new URL(url).pathname, ...invocation.args])
      }
    }
  }
  const runner = await runnerUrl()
  if (runner === undefined) {
    throw spawnError('ENOENT', start.command, start.args, `the site serves no ${RUNNER_FILE}, which runs a string or a file of the site's folder`)
  }
  if (script !== undefined && !await inFolder(script)) script = servedPath(script)
  const spec = { ...invocation, ...(script === undefined ? {} : { script }), execPath, ipc: start.ipc, origin: origin() }
  return fork(runner, [execPath, new URL(runner).pathname, JSON.stringify(spec)])
}

/** `node --version`: the one answer that needs no Worker. */
export function answerVersion (child: ChildProcess): void {
  const version = (globalThis as { process?: { version?: string } }).process?.version ?? 'v24.11.1'
  const post = (message: unknown): void => { queueMicrotask(() => { worker.onmessage?.({ data: message } as MessageEvent) }) }
  const worker: Parameters<ChildProcess['attach']>[0] = {
    onmessage: null,
    onerror: null,
    postMessage: () => {},
    terminate: () => {}
  }
  child.attach(worker, { dispose: async () => {} })
  post({ type: 'started' })
  post({ type: 'output', stream: 'stdout', data: new TextEncoder().encode(`${version}\n`) })
  post({ type: 'exit', code: 0, signal: null })
}
