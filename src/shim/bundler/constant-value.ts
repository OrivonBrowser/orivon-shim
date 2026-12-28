// What a name holds where it is used, read without running the program, for the step that finds child scripts
// (child-modules.ts). A value is answered only where the binding seen at that place is never given another; the other
// values it may hold are answered apart, so that each script can be bundled and none put in another's place. Like the
// plugin, this file is erasable TypeScript that imports only `node:` modules.

import { parameterBodies } from './program-identity.ts'
import { parseJavaScript } from './source-pass.ts'
import type { AnyNode } from './source-pass.ts'

export interface Held {
  /** The one value the name has there, as written. */
  readonly value?: string
  /** What it may hold, where no one value can be told. */
  readonly others: readonly string[]
}

interface Binding { readonly name: string, readonly scope: AnyNode, readonly fixed: boolean, readonly init?: AnyNode }
interface Assignment { readonly name: string, readonly at: number, readonly value?: AnyNode }
interface Bound { readonly bindings: Binding[], readonly assignments: Assignment[] }

const FUNCTIONS = /^(?:FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/
const BLOCKS = /^(?:BlockStatement|ForStatement|ForInStatement|ForOfStatement|SwitchStatement|CatchClause|StaticBlock|ClassExpression)$/

/** The names a pattern binds or assigns. */
function namesOf (pattern: AnyNode | null | undefined): string[] {
  if (pattern === null || pattern === undefined) return []
  if (pattern.type === 'Identifier') return [pattern.name as string]
  if (pattern.type === 'ObjectPattern') return (pattern.properties as AnyNode[]).flatMap((one) => namesOf((one.type === 'RestElement' ? one.argument : one.value) as AnyNode))
  if (pattern.type === 'ArrayPattern') return (pattern.elements as AnyNode[]).flatMap(namesOf)
  if (pattern.type === 'RestElement') return namesOf(pattern.argument as AnyNode)
  return pattern.type === 'AssignmentPattern' ? namesOf(pattern.left as AnyNode) : []
}

/** Every binding and assignment of `program`, each binding with the part of the text it is seen from. */
function collect (program: AnyNode): Bound {
  const bindings: Binding[] = []
  const assignments: Assignment[] = []
  const stack: Array<{ node: AnyNode, block: AnyNode, body: AnyNode }> = [{ node: program, block: program, body: program }]
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    const { node } = next
    let { block, body } = next
    const bind = (pattern: AnyNode | null | undefined, scope: AnyNode, fixed = false, init?: AnyNode): void => {
      for (const name of namesOf(pattern)) bindings.push({ name, scope, fixed, ...(init === undefined || pattern?.type !== 'Identifier' ? {} : { init }) })
    }
    if (node.type === 'VariableDeclaration') {
      for (const one of node.declarations as AnyNode[]) bind(one.id as AnyNode, node.kind === 'var' ? body : block, node.kind === 'const', one.init ?? undefined)
    } else if (node.type === 'FunctionDeclaration' || node.type === 'ClassDeclaration') bind(node.id as AnyNode, block)
    else if (node.type === 'ImportDeclaration') for (const one of node.specifiers as AnyNode[]) bind(one.local as AnyNode, program)
    else if (node.type === 'AssignmentExpression') {
      for (const name of namesOf(node.left as AnyNode)) assignments.push({ name, at: node.start, ...(node.operator === '=' && node.left.type === 'Identifier' ? { value: node.right as AnyNode } : {}) })
    } else if (node.type === 'UpdateExpression') for (const name of namesOf(node.argument as AnyNode)) assignments.push({ name, at: node.start })
    else if (node.type === 'ForInStatement' || node.type === 'ForOfStatement') for (const name of namesOf(node.left as AnyNode)) assignments.push({ name, at: node.start })
    if (FUNCTIONS.test(node.type)) {
      block = body = node
      for (const param of node.params as AnyNode[]) bind(param, node)
      if (node.type === 'FunctionExpression') bind(node.id as AnyNode, node)
    } else if (BLOCKS.test(node.type)) {
      block = node
      if (node.type === 'CatchClause') bind(node.param as AnyNode, node)
      if (node.type === 'ClassExpression') bind(node.id as AnyNode, node)
      if (node.type === 'StaticBlock') body = node
    }
    for (const key in node) {
      const value = node[key] as unknown
      for (const item of Array.isArray(value) ? value : [value]) {
        if (item !== null && typeof item === 'object' && typeof (item as AnyNode).type === 'string') stack.push({ node: item as AnyNode, block, body })
      }
    }
  }
  return { bindings, assignments }
}

function fromTree ({ bindings, assignments }: Bound, source: string, name: string, at: number): Held {
  const around = (binding: Binding, place: number): boolean => binding.scope.start <= place && binding.scope.end >= place
  /** The bindings of `name` seen at `place`: those of the innermost scope that has one. */
  const seen = (place: number): Binding[] => {
    const all = bindings.filter((one) => one.name === name && around(one, place))
    const size = Math.min(...all.map((one) => one.scope.end - one.scope.start))
    return all.filter((one) => one.scope.end - one.scope.start === size)
  }
  const found = seen(at)
  if (found.length === 0) return { others: [] }
  const given = assignments.filter((one) => one.name === name && seen(one.at)[0] === found[0])
  const values = [...found.map((one) => one.init), ...given.map((one) => one.value)].flatMap((node) => node === undefined ? [] : [source.slice(node.start, node.end)])
  const one = found.length === 1 && found[0]!.init !== undefined && (found[0]!.fixed || given.length === 0)
  return one ? { value: values[0] as string, others: [] } : { others: values }
}

/** The same for a file acorn cannot read (TypeScript, JSX): one value only where the file has one binding of the name. */
function fromText (source: string, mask: string, name: string): Held {
  const word = `(?<![\\w$.])${name.replace(/[\\$]/g, '\\$&')}(?![\\w$])`
  const values = [...mask.matchAll(new RegExp(`\\b(?:const|let|var)\\s+${word}\\s*(?::[^=\\n]*)?=\\s*`, 'g'))].map((found) => {
    const from = found.index + found[0].length
    const end = source.indexOf('\n', from)
    return source.slice(from, end === -1 ? undefined : end).replace(/;\s*$/, '').trim()
  })
  const assigned = [...mask.matchAll(new RegExp(`${word}\\s*(?:\\*\\*|<<|>>>?|&&|\\|\\||\\?\\?|[-+*/%&|^])?=(?![=>])`, 'g'))]
    .filter((found) => !/\b(?:const|let|var)\s+$/.test(mask.slice(0, found.index)))
  const elsewhere = new RegExp(`\\b(?:const|let|var)\\s*[{[][^=;]*${word}|\\b(?:function|class)\\s+${word}|${word}\\s*=>`)
  const one = values.length === 1 && assigned.length === 0 && !elsewhere.test(mask) && parameterBodies(mask, name)?.length === 0
  return one ? { value: values[0] as string, others: [] } : { others: values }
}

/** Reads names of `source`, parsing it once and only when a name is asked for. */
export function namesIn (source: string, mask: string): (name: string, at: number) => Held {
  let tree: Bound | null | undefined
  return (name, at) => {
    if (tree === undefined) {
      const program = parseJavaScript(source)
      tree = program === undefined ? null : collect(program as unknown as AnyNode)
    }
    return tree === null ? fromText(source, mask, name) : fromTree(tree, source, name, at)
  }
}
