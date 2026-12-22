// The loops of text that is run later (`eval`, `source`) take their turns as the line's own do (script.ts): the text is
// parsed, paced and written out again. Text with no loop, or that does not parse, is left as it is.

import type { ShellNode } from './engine.generated.mjs'
import type { Engine } from './engine.js'
import { eachNode, hasSyntaxError, literal, paceLoops, word } from './script.js'

export const PACED = '__orivon_paced'
export const SOURCING = '__orivon_sourcing'

export function parse (engine: Engine, script: string): ShellNode | undefined {
  let found: ShellNode | undefined
  const parser = new engine.Bash({ defenseInDepth: false })
  parser.registerTransformPlugin({ name: 'parse', transform: ({ ast }) => { found = ast; return { ast: { type: 'Script', statements: [] } } } })
  try {
    parser.transform(script)
  } catch {
    return undefined
  }
  return found === undefined || hasSyntaxError(found) ? undefined : found
}

export function write (engine: Engine, statements: unknown): string {
  const bash = new engine.Bash({ defenseInDepth: false })
  bash.registerTransformPlugin({ name: 'write', transform: () => ({ ast: { type: 'Script', statements } }) })
  return (bash.transform('true') as { script: string }).script
}

export function pacedText (engine: Engine, text: string): string {
  if (!/\b(while|until|for|eval|source)\b|(^|[\s;])\.\s/.test(text)) return text
  const ast = parse(engine, text)
  if (ast === undefined) return text
  paceLater(engine, ast)
  paceLoops(ast)
  return write(engine, ast.statements)
}

/** Rewrites each `eval` and `source` so that what it runs is paced too. */
export function paceLater (engine: Engine, ast: ShellNode): void {
  const found: ShellNode[] = []
  eachNode(ast, (node) => { if (node.type === 'SimpleCommand') found.push(node) })
  for (const node of found) {
    const name = literal(node.name as ShellNode | null)
    const args = node.args as ShellNode[]
    if (args.length === 0) continue
    if (name === 'eval') {
      const texts = args.map(literal)
      if (texts.every((text) => text !== undefined)) node.args = [word(pacedText(engine, texts.join(' ')))]
      else {
        // Made by the script, so read when it runs.
        const sample = (parse(engine, `eval "$(${PACED})"`)?.statements as ShellNode[])[0]!.pipelines[0].commands[0] as ShellNode
        const made = (sample.args as ShellNode[])[0]!
        eachNode(made, (inner) => { if (inner.type === 'SimpleCommand') inner.args = args })
        node.args = [made]
      }
    } else if (name === 'source' || name === '.') {
      const command = { ...node }
      const statement = (inner: ShellNode): ShellNode => ({ type: 'Statement', pipelines: [{ type: 'Pipeline', commands: [inner], negated: false }], operators: [], background: false })
      const mark = { type: 'SimpleCommand', name: word(SOURCING), args: [args[0]], assignments: [], redirections: [], line: node.line }
      Object.assign(node, { type: 'Group', redirections: [], body: [statement(mark), statement(command)] })
    }
  }
}
