// The command line of `node`: which of Node 24's flags there are, which take a value, and what each one asks for
// (node-program.ts). A flag with nothing to set up in a Worker is kept in `execArgv` and does nothing; one Node would
// refuse, or one that would have `node` run something else, ends the child as Node ends on a bad flag.

import { NODE_IDENTITY } from '../node-identity.js'
import { SWITCH_OPTION_NAMES, V8_SWITCH_NAMES, V8_VALUE_NAMES, VALUE_OPTION_NAMES } from './node-flag-names.js'

export interface EnvFile {
  readonly path: string
  readonly required: boolean
}

/** What Node says when it does not start: the text after its own name, and the status. */
export interface Refusal {
  readonly message: string
  readonly code: number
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
  readonly envFiles: readonly EnvFile[]
  readonly title?: string
  readonly args: readonly string[]
  readonly refusal?: Refusal
}

let tables: Record<'value' | 'switch' | 'v8Switch' | 'v8Value', ReadonlySet<string>> | undefined

function names (): NonNullable<typeof tables> {
  const set = (text: string): ReadonlySet<string> => new Set(text.split(/\s+/).filter(Boolean))
  return (tables ??= { value: set(VALUE_OPTION_NAMES), switch: set(SWITCH_OPTION_NAMES), v8Switch: set(V8_SWITCH_NAMES), v8Value: set(V8_VALUE_NAMES) })
}

const SHORT: Readonly<Record<string, string>> = { '-C': '--conditions', '-r': '--require', '-e': '--eval', '-c': '--check', '-v': '--version', '-h': '--help', '-i': '--interactive', '-p': '--print', '-pe': '--print' }
const LONG: Readonly<Record<string, string>> = { '--loader': '--experimental-loader', '--debug-port': '--inspect-port', '--security-reverts': '--security-revert', '--report-directory': '--report-dir', '--experimental-test-isolation': '--test-isolation', '--es-module-specifier-resolution': '--experimental-specifier-resolution', '--enable-network-family-autoselection': '--network-family-autoselection', '--trace-events-enabled': '--trace-events-enabled' }

/** Flags that would have `node` run something other than the program named, which no child here can. */
const REFUSED: ReadonlySet<string> = new Set(['--run', '--test', '--help', '--v8-options', '--completion-bash', '--prof-process', '--build-snapshot', '--build-snapshot-config', '--experimental-sea-config', '--debug', '--debug-brk'])

const INPUT_TYPES: ReadonlySet<string> = new Set(['module', 'commonjs', 'module-typescript', 'commonjs-typescript'])

const bad = (message: string): Refusal => ({ message, code: 9 })

type Kind = 'value' | 'switch' | 'bad' | 'negatedValue'

function kindOf (name: string): Kind {
  const { value, switch: switches, v8Switch, v8Value } = names()
  if (name === '--trace-events-enabled') return 'switch'
  const bare = name.slice(2)
  if (value.has(bare)) return 'value'
  if (switches.has(bare) || v8Switch.has(bare) || v8Value.has(bare)) return 'switch'
  const negated = bare.startsWith('no-') ? bare.slice(3) : bare.startsWith('no') ? bare.slice(2) : undefined
  if (negated !== undefined) {
    if (switches.has(negated) || v8Switch.has(negated)) return 'switch'
    if (value.has(negated)) return 'negatedValue'
  }
  return 'bad'
}

export function parseNodeArguments (args: readonly string[]): NodeInvocation {
  const execArgv: string[] = []
  const requires: string[] = []
  const imports: string[] = []
  const envFiles: EnvFile[] = []
  let source: string | undefined
  let title: string | undefined
  let refusal: Refusal | undefined
  let print = false
  let check = false
  let version = false
  let module = false
  let index = 0
  let stdin = false
  for (; index < args.length && refusal === undefined; index++) {
    const arg = args[index] as string
    if (arg === '--') { index++; break }
    // Node keeps the dash as the first of the program's arguments.
    if (arg === '-') { stdin = true; break }
    if (!arg.startsWith('-')) break
    const long = arg.startsWith('--')
    const equals = long ? arg.indexOf('=') : -1
    const spelled = equals === -1 ? arg : arg.slice(0, equals)
    // Node takes `_` for `-` in a flag's name.
    const dashed = long ? `--${spelled.slice(2).replace(/_/g, '-')}` : spelled
    const name = long ? LONG[dashed] ?? dashed : SHORT[spelled]
    execArgv.push(arg)
    if (name === undefined) { refusal = bad(`bad option: ${arg}`); break }
    if (REFUSED.has(name)) { refusal = bad(`bad option: ${spelled}`); break }
    const taken = index
    const next = args[index + 1]
    /** The flag's value: after `=`, or the next argument, which may not look like a flag. */
    const value = (): string => {
      if (equals !== -1) {
        const given = arg.slice(equals + 1)
        if (given === '') refusal = bad(`${arg} requires an argument`)
        return given
      }
      if (next === undefined || next.startsWith('-')) { refusal = bad(`${spelled} requires an argument`); return '' }
      index++
      return next
    }
    if (name === '--eval') source = value()
    else if (name === '--print') {
      print = true
      if (equals !== -1) source = value()
      else if (next !== undefined && (spelled === '-pe' || !next.startsWith('-'))) source = args[++index]
    } else if (name === '--check') check = true
    else if (name === '--version') version = true
    else if (name === '--require') requires.push(value())
    else if (name === '--import') imports.push(value())
    else if (name === '--title') title = value()
    else if (name === '--env-file' || name === '--env-file-if-exists') envFiles.push({ path: value(), required: name === '--env-file' })
    else if (name === '--input-type') {
      const type = value()
      module = type.startsWith('module')
      if (refusal === undefined && !INPUT_TYPES.has(type)) refusal = bad('--input-type must be "module","commonjs", "module-typescript" or "commonjs-typescript"')
    } else if (name === '--interactive') {
      // Nothing to read from a person here.
    } else {
      const kind = kindOf(name)
      if (kind === 'value') value()
      else if (kind === 'negatedValue') refusal = bad(`${spelled} is an invalid negation because it is not a boolean option`)
      // V8 reads its values after `=` only.
      else if (kind === 'bad' || (names().v8Value.has(name.slice(2)) && equals === -1)) refusal = bad(`bad option: ${spelled}`)
    }
    if (index !== taken) execArgv.push(args[index] as string)
  }
  if (refusal === undefined && print && module) refusal = { message: 'Error [ERR_EVAL_ESM_CANNOT_PRINT]: --print cannot be used with ESM input', code: 1 }
  const rest = args.slice(index)
  const script = source === undefined && !stdin && !version ? rest[0] : undefined
  return {
    execArgv, print, check, module, requires, imports, envFiles,
    args: script === undefined ? rest : rest.slice(1),
    ...(script === undefined ? {} : { script }),
    ...(source === undefined ? {} : { source }),
    ...(title === undefined ? {} : { title }),
    ...(version ? { version } : {}),
    ...(refusal === undefined ? {} : { refusal })
  }
}

/** `NODE_OPTIONS` split as Node splits it: at spaces, with double quotes holding a word together. */
function splitOptions (text: string): string[] | undefined {
  const words: string[] = []
  let word: string | undefined
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    let char = text[i] as string
    if (char === '\\' && quoted) {
      if (i + 1 === text.length) return undefined
      char = text[++i] as string
    } else if (char === ' ' && !quoted) {
      if (word !== undefined) words.push(word)
      word = undefined
      continue
    } else if (char === '"') {
      quoted = !quoted
      word ??= ''
      continue
    }
    word = (word ?? '') + char
  }
  if (quoted) return undefined
  if (word !== undefined) words.push(word)
  return words
}

/** What the environment's `NODE_OPTIONS` asks for: the flags Node allows there, and nothing that names a program. */
export function parseNodeOptions (text: string | undefined): NodeInvocation {
  const none = parseNodeArguments([])
  if (text === undefined || text === '') return none
  const words = splitOptions(text)
  if (words === undefined) return { ...none, refusal: bad('invalid value for NODE_OPTIONS (unterminated string)\n') }
  const allowed = new Set(NODE_IDENTITY.allowedNodeEnvironmentFlags)
  const flags: string[] = []
  for (let i = 0; i < words.length; i++) {
    const word = words[i] as string
    if (!word.startsWith('-')) continue
    const spelled = word.startsWith('--') ? (word.split('=')[0] as string).replace(/(?!^--)_/g, '-') : word
    if (!allowed.has(spelled)) return { ...none, refusal: bad(`${spelled} is not allowed in NODE_OPTIONS`) }
    flags.push(word)
    const long = spelled.startsWith('--') ? LONG[spelled] ?? spelled : SHORT[spelled] ?? ''
    if (!word.includes('=') && names().value.has(long.slice(2)) && words[i + 1] !== undefined) flags.push(words[++i] as string)
  }
  return parseNodeArguments(flags)
}
