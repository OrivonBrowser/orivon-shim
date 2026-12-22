// What the shell reads from a parsed script before it runs it: which command names need another route (a path to a
// program), whether the script reads its standard input, and which commands may write their output as they run.
//
// just-bash answers a command's output when the whole script has ended. A command whose output is the shell's own
// (not piped, not redirected into a file, not inside `$( )`) is rewritten to the `__orivon_direct` command, which
// writes as it goes. Order must hold, so it is all or nothing: a script with something that writes to the shell's
// output and cannot be rewritten (a function, `eval`, a command named by a variable) keeps its output to the end.

import type { ShellNode } from './engine.generated.mjs'

export const DIRECT = '__orivon_direct'
export const PROGRAM = '__orivon_program'
export const BREATHE = '__orivon_breathe'

/** Builtins of the interpreter that write to standard output, or run text the rewrite cannot read. */
const WRITING_BUILTINS = new Set(['eval', 'source', '.', 'builtin', 'command', 'type', 'declare', 'typeset', 'export', 'set', 'trap', 'shopt', 'dirs', 'pushd', 'popd', 'alias', 'history', 'help'])
/** Builtins that write nothing to standard output: they need no rewrite. */
const SILENT_BUILTINS = new Set(['cd', ':', '[', 'test', 'exit', 'return', 'read', 'shift', 'unset', 'local', 'readonly', 'break', 'continue', 'wait', 'let', 'exec', 'ulimit', 'umask', 'getopts', 'hash', 'mapfile', 'readarray', '[['])

/** The utilities that read standard input when given no file, with how many of their operands are not files. */
const INPUT_READERS: Readonly<Record<string, number>> = {
  cat: 0, head: 0, tail: 0, wc: 0, sort: 0, uniq: 0, grep: 1, sed: 1, awk: 1, jq: 1, cut: 0, tr: 2, tee: 9, xargs: 9, read: 9,
  md5sum: 0, sha1sum: 0, sha256sum: 0, base64: 0, rev: 0, nl: 0, fold: 0, paste: 0, od: 0, gzip: 0, gunzip: 0, zcat: 0
}

/** The text of a word made of literal parts only. */
export function literal (word: ShellNode | null | undefined): string | undefined {
  if (word === null || word === undefined) return undefined
  let text = ''
  for (const part of word.parts as ShellNode[]) {
    if (part.type === 'Literal' || part.type === 'SingleQuoted' || part.type === 'Escaped') text += part.value as string
    else if (part.type === 'DoubleQuoted') {
      const inner = literal(part)
      if (inner === undefined) return undefined
      text += inner
    } else return undefined
  }
  return text
}

export const word = (value: string): ShellNode => ({ type: 'Word', parts: [{ type: 'SingleQuoted', value }] })

export function eachNode (value: unknown, visit: (node: ShellNode) => void): void {
  if (Array.isArray(value)) for (const item of value) eachNode(item, visit)
  else if (value !== null && typeof value === 'object') {
    if (typeof (value as ShellNode).type === 'string') visit(value as ShellNode)
    for (const item of Object.values(value)) eachNode(item, visit)
  }
}

/** A name with a slash is a program or a script by its path; `spawn` gives `/bin/ls` the utility where the app ships no program there. */
export function rewritePaths (ast: ShellNode): ShellNode {
  eachNode(ast, (node) => {
    if (node.type !== 'SimpleCommand') return
    const name = literal(node.name as ShellNode | null)
    if (name === undefined || !name.includes('/')) return
    node.args = [word(name), ...node.args as ShellNode[]]
    node.name = word(PROGRAM)
  })
  return ast
}

export function redirect (node: ShellNode): { fd: number, operator: string, target: string | undefined } {
  const operator = node.operator as string
  return { fd: (node.fd as number | null) ?? (operator.startsWith('<') ? 0 : 1), operator, target: node.target.type === 'Word' ? literal(node.target as ShellNode) : undefined }
}

/** Whether standard output leaves the shell's own under these redirects. */
function takesOutput (redirections: ShellNode[]): boolean {
  return redirections.map(redirect).some(({ fd, operator }) => operator === '&>' || operator === '&>>' || (fd === 1 && operator.includes('>')))
}

/** An `awk` program of `BEGIN` blocks alone reads no input. */
function onlyBegins (program: string | undefined): boolean {
  if (program === undefined || /\bgetline\b/.test(program)) return false
  let rest = program.replace(/"(\\.|[^"\\])*"/g, '""')
  for (let at = rest.search(/\bBEGIN\s*\{/); at !== -1; at = rest.search(/\bBEGIN\s*\{/)) {
    let depth = 0
    let end = rest.indexOf('{', at)
    do { depth += rest[end] === '{' ? 1 : rest[end] === '}' ? -1 : 0; end++ } while (depth > 0 && end < rest.length)
    rest = rest.slice(0, at) + rest.slice(end)
  }
  return /^[\s;]*$/.test(rest)
}

/** Whether `command`, with nothing piped or redirected into it, reads the script's standard input. */
export function reads (command: ShellNode): boolean {
  const name = literal(command.name as ShellNode | null)
  if (name === undefined) return false
  const args = command.args as ShellNode[]
  if (name === 'bash' || name === 'sh') return args.length === 0
  if (name === 'awk' && onlyBegins(args.map(literal).find((arg) => arg === undefined || !arg.startsWith('-')))) return false
  const free = Object.hasOwn(INPUT_READERS, name) ? INPUT_READERS[name] : undefined
  if (free === undefined) return false
  // `xargs -a file` takes its items from the file, and leaves the input alone.
  if (name === 'xargs' && args.some((arg) => /^(-a|--arg-file)/.test(literal(arg) ?? ''))) return false
  // `head` and `tail` take their count as a word of its own.
  const counted = name === 'head' || name === 'tail'
  const operands = args.map(literal).filter((arg, at) => !(counted && /^-[nc]$/.test(literal(args[at - 1]) ?? ''))).filter((arg) => arg === undefined || arg === '-' || !arg.startsWith('-'))
  return operands.includes('-') || operands.length <= free
}

/** The engine parses past a syntax error and runs what comes before it, keeping the error for that point. */
export function hasSyntaxError (ast: ShellNode): boolean {
  let found = false
  eachNode(ast, (node) => { found ||= node.deferredError !== undefined })
  return found
}

/** The commands that would read the caller's input; `call` of a function that does is one. */
export function inputReaders (ast: ShellNode): ShellNode[] {
  const reading = new Set<string>()
  const found: ShellNode[] = []
  const visit = (value: unknown, fed: boolean, into: ShellNode[]): void => {
    if (Array.isArray(value)) { for (const item of value) visit(item, fed, into); return }
    if (value === null || typeof value !== 'object') return
    const node = value as ShellNode
    if (node.type === 'FunctionDef') {
      const own: ShellNode[] = []
      visit(node.body, fed, own)
      if (own.length > 0) reading.add(node.name as string)
      return
    }
    const redirected = fed || ((node.redirections ?? []) as ShellNode[]).some((entry) => redirect(entry).fd === 0)
    if (node.type === 'Pipeline') {
      (node.commands as ShellNode[]).forEach((command, index) => { visit(command, fed || index > 0, into) })
      return
    }
    if (node.type === 'SimpleCommand' && !redirected && (reads(node) || reading.has(literal(node.name as ShellNode | null) ?? ''))) into.push(node)
    for (const item of Object.values(node)) visit(item, redirected, into)
  }
  visit(ast, false, found)
  // After `exec < file` what follows reads the file, not the caller.
  let moved = false
  eachNode(ast, (node) => {
    if (node.type === 'SimpleCommand' && literal(node.name as ShellNode | null) === 'exec' && (node.args as ShellNode[]).length === 0 && (node.redirections as ShellNode[]).some((entry) => redirect(entry).fd === 0)) moved = true
  })
  return moved ? [] : found
}

/** Rewrites the commands whose output is the shell's own, or nothing where one of them cannot be rewritten. */
function rewriteDirect (ast: ShellNode): void {
  const found: Array<{ node: ShellNode, name: string }> = []
  let safe = true
  eachNode(ast, (node) => { if (node.type === 'FunctionDef') safe = false })
  const statements = (list: ShellNode[] | null | undefined): void => {
    for (const statement of list ?? []) {
      for (const pipeline of statement.pipelines as ShellNode[]) command((pipeline.commands as ShellNode[]).at(-1) as ShellNode)
    }
  }
  const command = (node: ShellNode): void => {
    if (takesOutput((node.redirections ?? []) as ShellNode[])) {
      // Sent to standard error, it still leaves in its turn.
      if (node.type !== 'SimpleCommand' || !(node.redirections as ShellNode[]).map(redirect).every((r) => r.operator === '>&' && r.target === '2' && r.fd === 1)) return
    }
    if (node.type !== 'SimpleCommand') {
      // A group whose standard error is moved is left whole, for what is written in it to move with it.
      if (((node.redirections ?? []) as ShellNode[]).some((entry) => redirect(entry).fd === 2)) return
      for (const clause of (node.clauses ?? []) as ShellNode[]) { statements(clause.condition as ShellNode[]); statements(clause.body as ShellNode[]) }
      for (const item of (node.items ?? []) as ShellNode[]) statements(item.body as ShellNode[])
      statements(node.condition as ShellNode[] | undefined)
      statements(Array.isArray(node.body) ? node.body as ShellNode[] : undefined)
      statements(node.elseBody as ShellNode[] | null | undefined)
      return
    }
    if (node.name === null) return
    const name = literal(node.name as ShellNode)
    if (name === undefined) safe = false
    else if (WRITING_BUILTINS.has(name)) {
      const args = (node.args as ShellNode[]).map(literal)
      const silent = (name === 'export' && args.length > 0 && args.every((arg) => arg === undefined || !arg.startsWith('-'))) ||
        (name === 'set' && args.length > 0 && !(args.length === 1 && args[0]?.endsWith('o') === true))
      if (!silent) safe = false
    } else if (!SILENT_BUILTINS.has(name)) found.push({ node, name })
  }
  statements(ast.statements as ShellNode[])
  if (!safe) return
  for (const { node, name } of found) {
    const redirections = (node.redirections as ShellNode[]).map((entry) => ({ entry, ...redirect(entry) }))
    const merge = redirections.some((r) => r.fd === 2 && r.operator === '>&' && r.target === '1')
    const toError = redirections.some((r) => r.fd === 1 && r.operator === '>&' && r.target === '2')
    const kept = redirections.filter((r) => !(r.operator === '>&' && ((r.fd === 2 && r.target === '1') || (r.fd === 1 && r.target === '2'))))
    const flags = `${merge ? 'm' : ''}${toError ? 'e' : ''}${kept.some((r) => r.fd === 2) ? 'k' : ''}-`
    node.redirections = kept.map((r) => r.entry)
    node.args = [word(flags), word(name), ...node.args as ShellNode[]]
    node.name = word(DIRECT)
  }
}

/**
 * A turn for the page in each turn of a loop: a loop of builtins alone never leaves the microtask queue, so no timer,
 * `kill()` or `timeout` would be reached while it runs.
 */
export function paceLoops (ast: ShellNode): void {
  eachNode(ast, (node) => {
    if (node.type !== 'While' && node.type !== 'Until' && node.type !== 'For' && node.type !== 'CStyleFor') return
    const command = { type: 'SimpleCommand', name: word(BREATHE), args: [], assignments: [], redirections: [], line: 1 }
    ;(node.body as ShellNode[]).unshift({ type: 'Statement', pipelines: [{ type: 'Pipeline', commands: [command], negated: false }], operators: [], background: false })
  })
}

export function prepareScript (ast: ShellNode): ShellNode {
  rewritePaths(ast)
  rewriteDirect(ast)
  paceLoops(ast)
  return ast
}
