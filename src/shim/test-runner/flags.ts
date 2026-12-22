// The `--test-*` flags Node's runner reads from the command line and from `NODE_OPTIONS`, with Node's parser rules. A page
// has no command line of its own: an app (or the code that starts its tests) writes `process.execArgv` or
// `process.env.NODE_OPTIONS`, which the runner reads as the first test is declared (Node's `parseCommandLine`).

import { invalidArgValue } from './validators.js'

export interface TestFlags {
  only: boolean
  forceExit: boolean
  updateSnapshots: boolean
  moduleMocks: boolean
  /** 0 when the flag is not given. */
  timeout: number
  concurrency: number
  namePatterns: string[]
  skipPatterns: string[]
  reporters: string[]
  destinations: string[]
  globalSetup: string | undefined
}

type Kind = 'boolean' | 'string' | 'list' | 'number'

/** Every flag read here; `env` says whether `NODE_OPTIONS` may hold it (Node refuses to start for the others). */
const FLAGS: Record<string, { key: keyof TestFlags, kind: Kind, env: boolean }> = {
  '--test-only': { key: 'only', kind: 'boolean', env: true },
  '--test-name-pattern': { key: 'namePatterns', kind: 'list', env: true },
  '--test-skip-pattern': { key: 'skipPatterns', kind: 'list', env: true },
  '--test-reporter': { key: 'reporters', kind: 'list', env: true },
  '--test-reporter-destination': { key: 'destinations', kind: 'list', env: true },
  '--test-global-setup': { key: 'globalSetup', kind: 'string', env: true },
  '--test-timeout': { key: 'timeout', kind: 'number', env: false },
  '--test-concurrency': { key: 'concurrency', kind: 'number', env: false },
  '--test-force-exit': { key: 'forceExit', kind: 'boolean', env: false },
  '--test-update-snapshots': { key: 'updateSnapshots', kind: 'boolean', env: false },
  '--experimental-test-module-mocks': { key: 'moduleMocks', kind: 'boolean', env: false }
}

/** `NODE_OPTIONS` split as Node splits it: at spaces outside double quotes, a backslash escaping only inside them. */
export function splitNodeOptions (text: string): string[] {
  const args: string[] = []
  let quoted = false
  let start = true
  for (let i = 0; i < text.length; i++) {
    let c = text[i] as string
    if (c === '\\' && quoted) {
      if (i + 1 === text.length) return args
      c = text[++i] as string
    } else if (c === ' ' && !quoted) {
      start = true
      continue
    } else if (c === '"') {
      quoted = !quoted
      continue
    }
    if (start) {
      args.push(c)
      start = false
    } else {
      args[args.length - 1] += c
    }
  }
  return args
}

function read (into: TestFlags, args: readonly string[], fromEnv: boolean): void {
  const target = into as unknown as Record<string, unknown>
  for (let i = 0; i < args.length; i++) {
    const arg = String(args[i])
    if (!arg.startsWith('--')) continue
    const eq = arg.indexOf('=')
    // Node reads an underscore in a flag's name as a dash.
    let name = (eq === -1 ? arg : arg.slice(0, eq)).replaceAll('_', '-')
    let negated = false
    if (FLAGS[name] === undefined && name.startsWith('--no-')) {
      name = `--${name.slice(5)}`
      negated = true
    }
    const flag = FLAGS[name]
    if (flag === undefined || (fromEnv && !flag.env)) continue
    if (flag.kind === 'boolean') {
      target[flag.key] = !negated
      continue
    }
    const value = eq === -1 ? args[++i] : arg.slice(eq + 1)
    if (value === undefined || negated) continue
    if (flag.kind === 'list') (target[flag.key] as string[]).push(String(value))
    else target[flag.key] = flag.kind === 'number' ? Number(value) || 0 : String(value)
  }
}

/** The flags of a run: `NODE_OPTIONS` first, so the command line's value of a flag wins and its lists come after. */
export function readTestFlags (process: { env?: Record<string, string | undefined>, execArgv?: readonly string[] } | undefined): TestFlags {
  const flags: TestFlags = { only: false, forceExit: false, updateSnapshots: false, moduleMocks: false, timeout: 0, concurrency: 0, namePatterns: [], skipPatterns: [], reporters: [], destinations: [], globalSetup: undefined }
  read(flags, splitNodeOptions(process?.env?.NODE_OPTIONS ?? ''), true)
  read(flags, process?.execArgv ?? [], false)
  return flags
}

const PATTERN = /^\/(.*)\/([a-z]*)$/

/** Node's `convertStringToRegExp`: `/a/i` is a pattern with flags, any other string is the pattern itself. */
export function convertStringToRegExp (text: string, name: string): RegExp {
  const match = PATTERN.exec(text)
  try {
    return new RegExp(match?.[1] ?? text, match?.[2] ?? '')
  } catch (error) {
    const message = (error as Error).message
    throw invalidArgValue(name, text, `is an invalid regular expression.${message ? ` ${message}` : ''}`)
  }
}
