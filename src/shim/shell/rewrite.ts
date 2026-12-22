// What just-bash does not do itself, taken out of a parsed script and handed to commands of the shell's own: a list
// run in the background, a pipeline whose left side may never end, `trap`, `kill`, `jobs`, `wait`, `$!`, and the two
// failures `sh` answers with status 2 (`cd`, `<`).

import type { ShellNode } from './engine.generated.mjs'
import type { Engine } from './engine.js'
import { parse } from './paced.js'
import { eachNode, literal, reads, redirect, word } from './script.js'

export const BACKGROUND = '__orivon_background'
export const PIPELINE = '__orivon_pipeline'
export const STATUS = '__orivon_status'
export const SNAPSHOT = '__orivon_snapshot'
export const CANNOT_OPEN = '__orivon_readable'
export const REPLACED = '__orivon_replaced'
export const RUN = '__orivon_run'
export const WRITABLE = '__orivon_writable'
/** The variable `$!` is read from: the engine keeps its own `$!` out of a command's reach. */
export const LAST_JOB = '__orivon_last'

const OWN: Readonly<Record<string, string>> = { trap: '__orivon_trap', kill: '__orivon_kill', jobs: '__orivon_jobs', wait: '__orivon_wait' }

export interface Job {
  readonly script: string
  /** Whether it writes into the shell's own output, which the caller then waits to see closed. */
  readonly holds: boolean
}

export interface Stage {
  readonly script: string
  /** The command's name and arguments where it is one plain command of literal words. */
  readonly words?: readonly string[]
  /** Whether its standard error goes down the pipe too (`|&`). */
  readonly errors: boolean
}

export interface Tables { readonly jobs: Job[], readonly pipes: Stage[][] }

const simple = (name: string, args: string[] = []): ShellNode => ({ type: 'SimpleCommand', name: word(name), args: args.map(word), assignments: [], redirections: [], line: 1 })

const pipelineOf = (command: ShellNode, from?: ShellNode): ShellNode => ({ type: 'Pipeline', negated: false, timed: false, timePosix: false, ...from, commands: [command] })

const statement = (pipelines: ShellNode[], operators: string[] = []): ShellNode => ({ type: 'Statement', pipelines, operators, background: false })

/** `statements` as a script of their own. */
export function serialize (engine: Engine, statements: readonly ShellNode[]): string {
  const bash = new engine.Bash({ defenseInDepth: false })
  bash.registerTransformPlugin({ name: 'serialize', transform: () => ({ ast: { type: 'Script', statements } }) })
  return (bash.transform('true') as { script: string }).script
}

/** The definitions of the functions `statements` call, to run ahead of them in a shell of their own. */
function definitions (ast: ShellNode, statements: readonly ShellNode[], engine: Engine): string {
  const defined = new Map<string, ShellNode>()
  eachNode(ast, (node) => { if (node.type === 'FunctionDef') defined.set(node.name as string, node) })
  const called = new Set<string>()
  const scan = (value: unknown): void => {
    eachNode(value, (node) => {
      const name = node.type === 'SimpleCommand' ? literal(node.name as ShellNode | null) : undefined
      const body = name === undefined || called.has(name) ? undefined : defined.get(name)
      if (body !== undefined) { called.add(name as string); scan(body.body) }
    })
  }
  scan(statements)
  return [...called].map((name) => `${serialize(engine, [statement([pipelineOf(defined.get(name) as ShellNode)])])}\n`).join('')
}

/** A `|` or `&&` with no command after it, which the engine takes as an empty one. */
export function endsOpen (ast: ShellNode): boolean {
  const empty = (command: ShellNode): boolean => command.type === 'SimpleCommand' && command.name === null &&
    (command.assignments as ShellNode[]).length === 0 && (command.redirections as ShellNode[]).length === 0
  let open = false
  eachNode(ast, (node) => {
    if (node.type === 'Statement') {
      const pipelines = node.pipelines as ShellNode[]
      open ||= pipelines.some((pipeline) => (pipelines.length > 1 || (pipeline.commands as ShellNode[]).length > 1) && (pipeline.commands as ShellNode[]).some(empty))
    }
  })
  return open
}

/** Whether the job leaves neither output to the shell's own. */
function holdsOutput (node: ShellNode): boolean {
  const last = ((node.pipelines as ShellNode[]).at(-1)?.commands as ShellNode[] | undefined)?.at(-1)
  const found = ((last?.redirections ?? []) as ShellNode[]).map(redirect)
  const out = found.some((r) => r.operator.startsWith('&>') || (r.fd === 1 && r.operator.includes('>') && !(r.operator === '>&' && r.target === '2')))
  const err = found.some((r) => r.operator.startsWith('&>') || (r.fd === 2 && r.operator.includes('>')))
  return !(out && err)
}

/** Whether a stage may run without end: a program of the app's, `yes`, `tail -f` or a loop. */
function endless (command: ShellNode, known: ReadonlySet<string>): boolean {
  let found = false
  eachNode(command, (node) => {
    if (node.type === 'While' || node.type === 'Until') found = true
    if (node.type !== 'SimpleCommand') return
    const name = literal(node.name as ShellNode | null)
    if (name === undefined) return
    found ||= name === 'yes' || name === 'node' || name === 'sh' || name === 'bash' || !known.has(name) || (name === 'tail' && (node.args as ShellNode[]).some((arg) => literal(arg)?.startsWith('-f') === true))
  })
  return found
}

function wordsOf (command: ShellNode): string[] | undefined {
  if (command.type !== 'SimpleCommand' || (command.assignments as ShellNode[]).length > 0 || (command.redirections as ShellNode[]).length > 0) return undefined
  const words = [command.name as ShellNode | null, ...command.args as ShellNode[]].map(literal)
  return words.every((entry) => entry !== undefined) ? words as string[] : undefined
}

export function rewriteShell (ast: ShellNode, engine: Engine, shell: 'sh' | 'bash', known: ReadonlySet<string>): Tables {
  const tables: Tables = { jobs: [], pipes: [] }
  const functions = new Set<string>()
  let atEnd = false
  eachNode(ast, (node) => {
    if (node.type === 'FunctionDef') functions.add(node.name as string)
    if (node.type === 'SimpleCommand' && literal(node.name as ShellNode | null) === 'trap') atEnd = true
  })
  const names = new Set([...known, ...functions])
  // Before a job or a stage is written out as text.
  eachNode(ast, (node) => {
    // `for x; do` walks the arguments as they are, and the engine walks `$@` split at blanks.
    if (node.type === 'For' && node.words === null) node.words = [{ type: 'Word', parts: [{ type: 'DoubleQuoted', parts: [{ type: 'ParameterExpansion', parameter: '@', operation: null }] }] }]
  })
  if (!functions.has('exec')) {
    replaceAll(ast, false)
    redirectRest(ast)
  }
  shareInput(ast, engine)
  // Outermost first: what a job or a stage holds is rewritten by the shell that runs it.
  // `captured` is set where the output is not the shell's own (`$( )`, a redirected group, the left of a pipe): a job
  // there runs in turn, since the reader waits for all of it either way.
  const visit = (value: unknown, captured: boolean): void => {
    if (Array.isArray(value)) { for (const item of value) visit(item, captured); return }
    if (value === null || typeof value !== 'object') return
    const node = value as ShellNode
    if (node.type === 'FunctionDef') { visit(node.body, captured); return }
    if (node.type === 'Statement' && node.background === true && !captured) {
      const job = statement(node.pipelines as ShellNode[], node.operators as string[])
      const id = tables.jobs.push({ script: definitions(ast, [job], engine) + serialize(engine, [job]), holds: holdsOutput(job) }) - 1
      Object.assign(node, statement([pipelineOf(simple(BACKGROUND, [String(id)]))]))
      return
    }
    if (node.type === 'Pipeline') {
      const commands = node.commands as ShellNode[]
      if (commands.length > 1 && commands.slice(0, -1).some((command) => endless(command, names))) {
        const stages = commands.map((command, index): Stage => {
          const alone = [statement([pipelineOf(command)])]
          const words = wordsOf(command)
          return { script: definitions(ast, alone, engine) + serialize(engine, alone), errors: (node.pipeStderr as boolean[] | undefined)?.[index] === true, ...(words === undefined ? {} : { words }) }
        })
        node.commands = [simple(PIPELINE, [String(tables.pipes.push(stages) - 1)])]
        node.pipeStderr = []
        return
      }
      // The inner commands first: what a guard adds is never visited.
      commands.forEach((command, index) => { visit(command, captured || index < commands.length - 1) })
      node.commands = commands.map((command, index) => guarded(command, shell, atEnd, index > 0))
      return
    }
    if (node.type === 'ParameterExpansion' && node.parameter === '!') node.parameter = LAST_JOB
    if (node.type === 'SimpleCommand') {
      const name = literal(node.name as ShellNode | null)
      if (name !== undefined && Object.hasOwn(OWN, name) && !functions.has(name)) node.name = word(OWN[name] as string)
    }
    const inside = captured || node.type === 'CommandSubstitution' || node.type === 'ProcessSubstitution' ||
      (node.type !== 'SimpleCommand' && ((node.redirections ?? []) as ShellNode[]).map(redirect).some((r) => r.fd === 1 && r.operator.includes('>')))
    for (const item of Object.values(node)) visit(item, inside)
  }
  visit(ast, false)
  return tables
}

/**
 * `exec cmd` as `cmd` and then the end of the shell, with its status. `exec` with redirections alone stays. `inner` is
 * set in a subshell, whose end is its own: the line's `trap` is not dropped there.
 */
function replaceAll (value: unknown, inner: boolean): void {
  if (Array.isArray(value)) { for (const item of value) replaceAll(item, inner); return }
  if (value === null || typeof value !== 'object') return
  const node = value as ShellNode
  const own = inner || node.type === 'Subshell' || node.type === 'CommandSubstitution' || (node.type === 'Pipeline' && (node.commands as ShellNode[]).length > 1)
  for (const item of Object.values(node)) replaceAll(item, own)
  if (node.type !== 'SimpleCommand' || literal(node.name as ShellNode | null) !== 'exec') return
  const [first, ...args] = node.args as ShellNode[]
  if (first === undefined || literal(first)?.startsWith('-') === true) return
  // A name the script makes (`exec "$@"`) is split into words first, and then run.
  const command = literal(first) === undefined ? { ...node, name: word(RUN), args: [first, ...args] } : { ...node, name: first, args }
  const before = inner ? [] : [statement([pipelineOf(simple(REPLACED))])]
  Object.assign(node, { type: 'Group', redirections: [], body: [...before, statement([pipelineOf(command)]), statement([pipelineOf(simple('exit'))])] })
}

/** The redirections of an `exec` that names no command, which are the shell's own from there on. */
function ownRedirections (node: ShellNode): ShellNode[] | undefined {
  if (node.type !== 'Statement' || node.background === true || (node.pipelines as ShellNode[]).length !== 1) return undefined
  const [command, ...others] = (node.pipelines as ShellNode[])[0]?.commands as ShellNode[]
  if (others.length > 0 || command?.type !== 'SimpleCommand' || literal(command.name as ShellNode | null) !== 'exec' || (command.args as ShellNode[]).length > 0) return undefined
  const redirections = command.redirections as ShellNode[]
  return redirections.length === 0 ? undefined : redirections
}

/** `statement` with `redirections` on each command of it, so that each one's output lands as it ends. */
function redirected (node: ShellNode, redirections: ShellNode[]): ShellNode {
  const [pipeline, ...more] = node.pipelines as ShellNode[]
  const commands = pipeline?.commands as ShellNode[] | undefined
  const only = more.length === 0 && commands?.length === 1 ? commands[0] : undefined
  if (only?.type === 'FunctionDef') return node
  if (only !== undefined && only.type !== 'SimpleCommand' && only.type !== 'Subshell' && ((only.redirections ?? []) as ShellNode[]).length === 0) {
    const each = (list: unknown): void => { if (Array.isArray(list)) list.forEach((item, at) => { list[at] = redirected(item as ShellNode, redirections) }) }
    for (const part of [...(only.clauses ?? []) as ShellNode[], ...(only.items ?? []) as ShellNode[], only]) { each(part.condition); each(part.body) }
    each(only.elseBody)
    return node
  }
  // A copy of one stream to another is put on the command itself, which keeps what it writes going out at once.
  const duplicates = redirections.every((entry) => (entry.operator as string) === '>&')
  if (duplicates) {
    for (const pipe of node.pipelines as ShellNode[]) {
      const last = (pipe.commands as ShellNode[]).at(-1) as ShellNode
      if (last.type !== 'SimpleCommand') continue
      const own = last.redirections as ShellNode[]
      // With standard error already on standard output, `>&2` sends there what goes there anyway.
      const to = (entry: ShellNode, fd: number, target: string): boolean => entry.operator === '>&' && redirect(entry).fd === fd && redirect(entry).target === target
      const back = redirections.some((entry) => to(entry, 2, '1')) && own.some((entry) => to(entry, 1, '2'))
      last.redirections = back ? own.filter((entry) => !to(entry, 1, '2')) : [...redirections, ...own]
    }
    return node
  }
  return statement([pipelineOf({ type: 'Group', redirections, body: [node] })])
}

/** `exec > log` and what follows it in the same list: each command of the rest writes there. */
function redirectRest (value: unknown): void {
  if (value === null || typeof value !== 'object') return
  if (Array.isArray(value)) {
    for (let at = 0; at < value.length; at++) {
      const redirections = ownRedirections(value[at] as ShellNode)
      if (redirections === undefined) continue
      const rest = value.splice(at + 1) as ShellNode[]
      redirectRest(rest)
      // Input, or a target the script makes, is opened once, around all that follows.
      const once = redirections.some((entry) => redirect(entry).fd === 0 || (entry.operator !== '>&' && redirect(entry).target === undefined))
      if (once) {
        const body = rest.length === 0 ? [statement([pipelineOf(simple(':'))])] : rest
        value[at] = statement([pipelineOf({ type: 'Group', redirections, body })])
        return
      }
      const append = redirections.map((entry) => ({ ...entry, operator: entry.operator === '>' || entry.operator === '>|' ? '>>' : entry.operator === '&>' ? '&>>' : entry.operator }))
      // The first opens the files, empty where `>` asks; the rest add to them.
      const open = statement([pipelineOf({ type: 'Group', redirections, body: [statement([pipelineOf(simple(':'))])] })])
      value.splice(at, 1, ...(redirections.every((entry) => entry.operator === '>&') ? [] : [open]), ...rest.map((item) => redirected(item, append)))
      return
    }
  }
  for (const item of Object.values(value)) redirectRest(item)
}

/** How a command that reads the shell's input leaves it: the lines or bytes `head` takes, or all of it. */
function taken (command: ShellNode): string {
  const args = (command.args as ShellNode[]).map(literal)
  if (literal(command.name as ShellNode) === 'head') {
    const found = /^(?:|-n ?(\d+)|-(\d+)|-c ?(\d+)|--lines=(\d+))$/.exec(args.join(' '))
    if (found?.[3] !== undefined) return `read -r -N ${found[3]} __orivon_void || :`
    const count = found === null ? undefined : Number(found[1] ?? found[2] ?? found[4] ?? 10)
    if (count !== undefined && count <= 100) return Array.from({ length: count }, () => 'read -r __orivon_void || :').join('\n') || ':'
  }
  return "read -r -d '' __orivon_void || :"
}

/**
 * The commands of a shell read one input, each what the others left. The engine hands every one the whole of it, so
 * where a script has more than one reader, each takes what it read out of the input after it ends.
 */
function shareInput (ast: ShellNode, engine: Engine): void {
  const readers: ShellNode[] = []
  let count = 0
  let repeats = false
  const visit = (value: unknown, fed: boolean, again: boolean): void => {
    if (Array.isArray(value)) { for (const item of value) visit(item, fed, again); return }
    if (value === null || typeof value !== 'object') return
    const node = value as ShellNode
    if (node.type === 'Pipeline') { (node.commands as ShellNode[]).forEach((command, index) => { visit(command, fed || (index > 0 && command.type === 'SimpleCommand'), again) }); return }
    if (node.type === 'SimpleCommand' && !fed && !((node.redirections ?? []) as ShellNode[]).some((entry) => redirect(entry).fd === 0)) {
      // `read` takes its line out itself.
      const builtin = literal(node.name as ShellNode | null) === 'read'
      const own = !builtin && reads(node)
      if (own || builtin) { count++; repeats ||= again }
      if (own) readers.push(node)
    }
    const loop = again || node.type === 'While' || node.type === 'Until' || node.type === 'For' || node.type === 'CStyleFor' || node.type === 'FunctionDef'
    for (const item of Object.values(node)) visit(item, fed, loop)
  }
  visit(ast, false, false)
  if (count < 2 && !repeats) return
  for (const node of readers) {
    const after = parse(engine, `__orivon_keep=$?\n${taken(node)}\n${STATUS} "$__orivon_keep"`)?.statements as ShellNode[]
    const command = { ...node }
    Object.assign(node, { type: 'Group', redirections: [], body: [statement([pipelineOf(command)]), ...after] })
  }
}

/** The command, with what `sh` would refuse tried first. */
function guarded (command: ShellNode, shell: 'sh' | 'bash', atEnd: boolean, piped: boolean): ShellNode {
  if (command.type !== 'SimpleCommand') return command
  const name = literal(command.name as ShellNode | null)
  const group = (first: ShellNode, operator: string, second: ShellNode): ShellNode =>
    ({ type: 'Group', body: [statement([pipelineOf(first), pipelineOf(second)], [operator])], redirections: [] })
  // `exit` leaves no variables behind for the command `trap` keeps for the end, so they are taken first.
  if (name === 'exit' && atEnd) return { type: 'Group', body: [statement([pipelineOf(simple(SNAPSHOT))]), statement([pipelineOf(command)])], redirections: [] }
  if (shell !== 'sh') return command
  // A file that cannot be written ends the command with `sh`'s status; `$?` in its words would read the check's.
  const written = (command.redirections as ShellNode[]).find((entry) => (entry.operator === '>' || entry.operator === '>>') && entry.target.type === 'Word')
  const target = written === undefined ? undefined : literal(written.target as ShellNode)
  let status = false
  eachNode(command.args, (node) => { status ||= node.type === 'ParameterExpansion' && node.parameter === '?' })
  // The engine hands a pipe's output to no compound command, so a command reading one is left alone.
  if (!piped && target !== undefined && target !== '/dev/null' && !status && name !== 'exec') {
    const clause = { condition: [statement([pipelineOf(simple(WRITABLE, [target]))])], body: [statement([pipelineOf(command)])] }
    return { type: 'If', clauses: [clause], elseBody: [statement([pipelineOf(simple(STATUS, ['2']))])], redirections: [] }
  }
  if (name === 'cd') return group(command, '||', simple(STATUS, ['2']))
  const input = (command.redirections as ShellNode[]).find((entry) => entry.operator === '<' && entry.target.type === 'Word')
  const path = input === undefined ? undefined : literal(input.target as ShellNode)
  return path === undefined || path === '/dev/null' ? command : group(simple(CANNOT_OPEN, [path]), '&&', command)
}
