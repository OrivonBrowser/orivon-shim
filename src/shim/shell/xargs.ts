// GNU `xargs`: how it splits its input into arguments decides which files a command such as `rm` gets, so it follows
// GNU's rules: blanks and newlines end an item and quotes and backslashes guard them, `-I` and `-L` take lines, and
// `-0` and `-d` take each item as it is.

import { Buffer } from 'buffer'
import { resolve } from 'path/posix'
import fsp from '../fs/promises.js'
import type { ShellResult } from './engine.js'
import { quoted, refused, subcommand, type Executing } from './subcommand.js'

interface Choice {
  delimiter: string | undefined
  replace: string | undefined
  lines: number | undefined
  most: number | undefined
  size: number | undefined
  procs: number
  eof: string | undefined
  file: string | undefined
  skipEmpty: boolean
  trace: boolean
  exact: boolean
}

const LONG: Readonly<Record<string, string>> = {
  '--null': '0', '--arg-file': 'a', '--delimiter': 'd', '--eof': 'e', '--replace': 'i', '--max-lines': 'l', '--max-args': 'n',
  '--max-procs': 'P', '--no-run-if-empty': 'r', '--max-chars': 's', '--verbose': 't', '--exit': 'x'
}
/** The flags that take a value, and those whose value is only the rest of the same word. */
const VALUED = new Set(['a', 'd', 'E', 'I', 'L', 'n', 'P', 's'])
const ATTACHED = new Set(['e', 'i', 'l'])

const failed = (stderr: string, exitCode = 1): ShellResult => ({ stdout: '', stderr, exitCode })

/** `-d`'s character, written as itself or escaped. */
function delimiterOf (text: string): string | undefined {
  if (text.length === 1) return text
  const named: Record<string, string> = { '\\n': '\n', '\\t': '\t', '\\0': '\0', '\\r': '\r', '\\\\': '\\', '\\a': '\x07', '\\b': '\b', '\\f': '\f', '\\v': '\v' }
  if (named[text] !== undefined) return named[text]
  const code = /^\\x([0-9a-fA-F]{1,2})$/.exec(text)?.[1] ?? /^\\([0-7]{1,3})$/.exec(text)?.[1]
  if (code === undefined) return undefined
  return String.fromCharCode(parseInt(code, text.startsWith('\\x') ? 16 : 8))
}

function choose (args: string[]): { choice: Choice, command: string[] } | ShellResult {
  const choice: Choice = { delimiter: undefined, replace: undefined, lines: undefined, most: undefined, size: undefined, procs: 1, eof: undefined, file: undefined, skipEmpty: false, trace: false, exact: false }
  const rest = [...args]
  const number = (flag: string, text: string, least: number): number | ShellResult => {
    const value = /^\d+$/.test(text) ? Number(text) : undefined
    if (value === undefined) return failed(`xargs: invalid number "${text}" for -${flag} option\n`)
    return value >= least ? value : failed(`xargs: value ${text} for -${flag} option should be >= ${String(least)}\nTry 'xargs --help' for more information.\n`)
  }
  const set = (flag: string, value: string | undefined): ShellResult | undefined => {
    if (flag === '0') choice.delimiter = '\0'
    else if (flag === 'r') choice.skipEmpty = true
    else if (flag === 't') choice.trace = true
    else if (flag === 'x') choice.exact = true
    else if (flag === 'a') choice.file = value
    else if (flag === 'E' || flag === 'e') choice.eof = value === '' ? undefined : value
    else if (flag === 'd') {
      choice.delimiter = delimiterOf(value as string)
      if (choice.delimiter === undefined) return failed(`xargs: Invalid input delimiter \`${value as string}', it must be a single character or an escape sequence\n`)
    } else if (flag === 'I' || flag === 'i') {
      choice.replace = value === undefined || value === '' ? '{}' : value
      choice.lines = undefined
      choice.most = undefined
    } else {
      const found = number(flag === 'l' ? 'L' : flag, value === undefined || value === '' ? '1' : value, flag === 'P' ? 0 : 1)
      if (typeof found !== 'number') return found
      if (flag === 'P') choice.procs = found === 0 ? 128 : found
      else if (flag === 's') choice.size = found
      else {
        // The last of `-L`, `-n` and `-I` wins, but `-n1` after `-I` changes nothing.
        if (flag === 'n') { choice.most = found; choice.lines = undefined; if (found > 1) choice.replace = undefined }
        else { choice.lines = found; choice.most = undefined; choice.replace = undefined }
      }
    }
    return undefined
  }
  while (rest.length > 0 && (rest[0] as string).startsWith('-') && rest[0] !== '-') {
    const arg = rest.shift() as string
    if (arg === '--') break
    if (arg.startsWith('--')) {
      const [name = '', ...values] = arg.split('=')
      const flag = LONG[name]
      if (flag === undefined) return refused('xargs', name, 1)
      let value = values.length > 0 ? values.join('=') : undefined
      if (value === undefined && VALUED.has(flag)) {
        value = rest.shift()
        if (value === undefined) return failed(`xargs: option '${name}' requires an argument\nTry 'xargs --help' for more information.\n`)
      }
      const problem = set(flag, value)
      if (problem !== undefined) return problem
      continue
    }
    for (let at = 1; at < arg.length; at++) {
      const flag = arg[at] as string
      let value: string | undefined
      if (VALUED.has(flag)) {
        value = arg.slice(at + 1) || rest.shift()
        if (value === undefined) return failed(`xargs: option requires an argument -- '${flag}'\nTry 'xargs --help' for more information.\n`)
        at = arg.length
      } else if (ATTACHED.has(flag)) {
        value = arg.slice(at + 1)
        at = arg.length
      } else if (flag !== '0' && flag !== 'r' && flag !== 't' && flag !== 'x') return refused('xargs', flag, 1)
      const problem = set(flag, value)
      if (problem !== undefined) return problem
    }
  }
  return { choice, command: rest.length === 0 ? ['echo'] : rest }
}

/** The input as items, grouped by line: each line's items together, a line ending with a blank going on to the next. */
function quotedLines (input: string, whole: boolean, eof: string | undefined): { lines: string[][], error?: string } {
  const lines: string[][] = []
  let line: string[] = []
  let item: string | undefined
  let carries = false
  const end = (): boolean => {
    if (item === undefined) return false
    if (eof !== undefined && item === eof) return true
    line.push(item)
    item = undefined
    return false
  }
  const close = (): void => {
    if (line.length > 0) lines.push(line)
    line = []
  }
  for (let at = 0; at < input.length; at++) {
    const char = input[at] as string
    if (char === '\n') {
      if (end()) break
      if (!carries) close()
    } else if (!whole && (char === ' ' || char === '\t')) {
      if (end()) break
      carries = true
      continue
    } else if (char === "'" || char === '"') {
      const stop = input.indexOf(char, at + 1)
      const newline = input.indexOf('\n', at + 1)
      if (stop === -1 || (newline !== -1 && newline < stop)) {
        close()
        return { lines, error: `xargs: unmatched ${char === "'" ? 'single' : 'double'} quote; by default quotes are special to xargs unless you use the -0 option\n` }
      }
      item = (item ?? '') + input.slice(at + 1, stop)
      at = stop
    } else if (char === '\\') {
      if (at + 1 < input.length) item = (item ?? '') + (input[++at] as string)
    } else if (whole && item === undefined && (char === ' ' || char === '\t' || char === '\r' || char === '\f' || char === '\v')) {
      continue
    } else item = (item ?? '') + char
    carries = false
  }
  end()
  close()
  return { lines }
}

/** The items `-0` and `-d` give: each as it is, an end mark closing one. */
function delimited (input: string, delimiter: string): string[] {
  const items = input.split(delimiter)
  if (items.at(-1) === '') items.pop()
  return items
}

/** The command lines the choice makes of the input. */
function commands (choice: Choice, command: readonly string[], input: string): { runs: string[][], error?: string } {
  const text = (item: string): string => Buffer.from(item, 'latin1').toString('utf8')
  let lines: string[][]
  let error: string | undefined
  if (choice.delimiter !== undefined) {
    const mark = Buffer.from(choice.delimiter, 'utf8').toString('latin1')
    lines = delimited(input, mark).map((item) => [item])
  } else {
    const found = quotedLines(input, choice.replace !== undefined, choice.eof === undefined ? undefined : Buffer.from(choice.eof, 'utf8').toString('latin1'))
    lines = found.lines
    error = found.error
  }
  lines = lines.map((line) => line.map(text))
  const { replace } = choice
  if (replace !== undefined) {
    return { runs: lines.map((line) => command.map((word) => word.split(replace).join(line.join(' ')))), ...(error === undefined ? {} : { error }) }
  }
  const groups: string[][] = []
  if (choice.lines !== undefined) {
    for (let at = 0; at < lines.length; at += choice.lines) groups.push(lines.slice(at, at + choice.lines).flat())
  } else {
    const all = lines.flat()
    let group: string[] = []
    let length = command.join(' ').length
    const start = length
    for (const item of all) {
      const grown = length + Buffer.byteLength(item) + 1
      if (group.length > 0 && (group.length === choice.most || (choice.size !== undefined && grown >= choice.size))) {
        groups.push(group)
        group = []
        length = start
      }
      group.push(item)
      length += Buffer.byteLength(item) + 1
    }
    if (group.length > 0) groups.push(group)
  }
  if (groups.length === 0 && !choice.skipEmpty && error === undefined) groups.push([])
  return { runs: groups.map((group) => [...command, ...group]), ...(error === undefined ? {} : { error }) }
}

export async function xargs (args: string[], context: Executing, environment: Record<string, string>): Promise<ShellResult> {
  const chosen = choose(args)
  if (!('choice' in chosen)) return chosen
  const { choice, command } = chosen
  let input = context.stdin
  if (choice.file !== undefined) {
    const path = resolve(context.cwd, choice.file)
    const read = await fsp.readFile(path).then((data) => (data as Buffer).toString('latin1'), () => undefined)
    if (read === undefined) return failed(`xargs: Cannot open input file '${choice.file}': No such file or directory\n`)
    input = read
  }
  const { runs, error } = commands(choice, command, input)
  let stdout = ''
  let stderr = ''
  let status = 0
  let stopped = false
  const one = async (words: string[]): Promise<void> => {
    if (choice.trace) stderr += `${words.map((word) => /^[\w@%+=:,./-]+$/.test(word) ? word : quoted(word)).join(' ')}\n`
    // The command reads no input of its own: the items were it.
    const result = await subcommand(context, words, environment)
    stdout += result.stdout
    stderr += result.stderr
    const code = result.exitCode
    const name = words[0] as string
    if (code === 127 && /not found\n$/.test(result.stderr)) {
      stderr = `${stderr.slice(0, stderr.length - result.stderr.length)}xargs: ${name}: No such file or directory\n`
      status = 127
      stopped = true
    } else if (code === 255) {
      stderr += `xargs: ${name}: exited with status 255; aborting\n`
      status = 124
      stopped = true
    } else if (code === 126) {
      status = 126
      stopped = true
    } else if (code > 128) status = 125
    else if (code !== 0 && status === 0) status = 123
  }
  let next = 0
  const worker = async (): Promise<void> => {
    while (!stopped && next < runs.length && context.signal?.aborted !== true) await one(runs[next++] as string[])
  }
  await Promise.all(Array.from({ length: Math.min(choice.procs, runs.length) }, worker))
  if (error !== undefined) { stderr += error; status = 1 }
  return { stdout, stderr, exitCode: status, stdoutKind: 'bytes' }
}
