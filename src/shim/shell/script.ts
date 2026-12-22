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

const word = (value: string): ShellNode => ({ type: 'Word', parts: [{ type: 'SingleQuoted', value }] })

function eachNode (value: unknown, visit: (node: ShellNode) => void): void {
  if (Array.isArray(value)) for (const item of value) eachNode(item, visit)
  else if (value !== null && typeof value === 'object') {
    if (typeof (value as ShellNode).type === 'string') visit(value as ShellNode)
    for (const item of Object.values(value)) eachNode(item, visit)
  }
}

/** `/bin/ls` and `/usr/bin/ls` are the utility `ls`; any other name with a slash is a program or a script by its path. */
function rewritePaths (ast: ShellNode, isUtility: (name: string) => boolean): void {
  eachNode(ast, (node) => {
    if (node.type !== 'SimpleCommand') return
    const name = literal(node.name as ShellNode | null)
    if (name === undefined || !name.includes('/')) return
    const tool = /^\/(?:usr\/)?bin\/([^/]+)$/.exec(name)?.[1]
    if (tool !== undefined && isUtility(tool)) node.name = word(tool)
    else {
      node.args = [word(name), ...node.args as ShellNode[]]
      node.name = word(PROGRAM)
    }
  })
}

function redirect (node: ShellNode): { fd: number, operator: string, target: string | undefined } {
  const operator = node.operator as string
  return { fd: (node.fd as number | null) ?? (operator.startsWith('<') ? 0 : 1), operator, target: node.target.type === 'Word' ? literal(node.target as ShellNode) : undefined }
}

/** Whether standard output leaves the shell's own under these redirects. */
function takesOutput (redirections: ShellNode[]): boolean {
  return redirections.map(redirect).some(({ fd, operator }) => operator === '&>' || operator === '&>>' || (fd === 1 && operator.includes('>')))
}

export function needsInput (ast: ShellNode): boolean {
  let needs = false
  eachNode(ast, (node) => {
    if (node.type !== 'Pipeline') return
    const first = node.commands[0] as ShellNode
    // `while read line; do ...; done` reads the script's input.
    const command = first.type === 'While' || first.type === 'Until' ? first.condition[0]?.pipelines[0]?.commands[0] as ShellNode | undefined : first
    if (command?.type !== 'SimpleCommand') return
    if ((first.redirections as ShellNode[]).some((entry) => redirect(entry).fd === 0)) return
    const name = literal(command.name as ShellNode | null)
    if (name === undefined) return
    if (name === 'bash' || name === 'sh') { needs ||= (command.args as ShellNode[]).length === 0; return }
    const free = Object.hasOwn(INPUT_READERS, name) ? INPUT_READERS[name] : undefined
    if (free === undefined) return
    const operands = (command.args as ShellNode[]).map(literal).filter((arg) => arg === undefined || arg === '-' || !arg.startsWith('-'))
    if (operands.includes('-') || operands.length <= free) needs = true
  })
  return needs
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

export function prepareScript (ast: ShellNode, isUtility: (name: string) => boolean): ShellNode {
  rewritePaths(ast, isUtility)
  rewriteDirect(ast)
  return ast
}
