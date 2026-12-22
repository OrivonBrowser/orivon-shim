// An ES module's text as a function the page can run. A pinned site's policy refuses `import()` of a `blob:` URL and
// allows `eval`, so module-import.ts evaluates a module it loads at run time as a generator function: everything up to
// the first `yield` is the module's instantiation (its functions are hoisted and its export getters handed over, so an
// import cycle sees them), and everything after it is the module's body. The function is `async` only for a module with
// a top-level `await`, so a module without one is evaluated synchronously, in Node's order. `acorn` (MIT) reads the
// text; no edit adds or removes a line, so a stack frame names the line the module's author wrote.

import { Parser } from 'acorn'
import type { Node, Program } from 'acorn'

/** One `import` or `export ... from` of a module, in the order it first names each. */
export interface ModuleRequest {
  readonly specifier: string
  readonly attributes: Record<string, string>
}

/** A name a module takes from a request: `name` is `'*'` for the whole namespace. */
export interface ImportedName {
  readonly request: number
  readonly name: string
  /** The statement's braces as written, which Node's error for a name a CommonJS module lacks repeats. */
  readonly braces?: string
}

export interface TransformedModule {
  /** The text of a generator function expression taking the module's scope object, `__ov`. */
  readonly code: string
  readonly async: boolean
  readonly requests: readonly ModuleRequest[]
  /** Every name an import statement asks for, which must exist when the module is linked. */
  readonly imports: readonly ImportedName[]
  /** Exports whose value the module's own text holds; the function hands their getters to `__ov.exports`. */
  readonly localExports: readonly string[]
  /** Exports that are another module's: `export { a as b } from`, `export * as ns from`, and a re-exported import. */
  readonly indirectExports: ReadonlyArray<ImportedName & { readonly as: string }>
  /** The requests of `export * from`. */
  readonly starExports: readonly number[]
}

type AnyNode = Node & Record<string, any>

interface Edit { readonly start: number, readonly end: number, readonly text: string, readonly order: number }

class Edits {
  private readonly list: Edit[] = []
  constructor (private readonly source: string) {}

  replace (start: number, end: number, text: string): void {
    // The newlines of what is taken out stay, so no later line moves.
    const newlines = this.source.slice(start, end).replace(/[^\n]/g, '')
    this.list.push({ start, end, text: text + newlines, order: this.list.length })
  }

  insert (at: number, text: string): void {
    this.list.push({ start: at, end: at, text, order: this.list.length })
  }

  apply (): string {
    const sorted = this.list.slice().sort((a, b) => a.start - b.start || (a.end - a.start) - (b.end - b.start) || a.order - b.order)
    let out = ''
    let at = 0
    for (const edit of sorted) {
      out += this.source.slice(at, edit.start) + edit.text
      at = edit.end
    }
    return out + this.source.slice(at)
  }
}

function children (node: AnyNode): AnyNode[] {
  const found: AnyNode[] = []
  for (const key in node) {
    const value = node[key] as unknown
    if (Array.isArray(value)) {
      for (const item of value) if (item !== null && typeof item === 'object' && typeof item.type === 'string') found.push(item as AnyNode)
    } else if (value !== null && typeof value === 'object' && typeof (value as AnyNode).type === 'string') {
      found.push(value as AnyNode)
    }
  }
  return found
}

/** The names a binding pattern declares. */
export function patternNames (pattern: AnyNode | null | undefined, into: string[] = []): string[] {
  if (pattern === null || pattern === undefined) return into
  if (pattern.type === 'Identifier') into.push(pattern.name)
  else if (pattern.type === 'RestElement') patternNames(pattern.argument, into)
  else if (pattern.type === 'AssignmentPattern') patternNames(pattern.left, into)
  else if (pattern.type === 'ArrayPattern') for (const element of pattern.elements) patternNames(element, into)
  else if (pattern.type === 'ObjectPattern') for (const property of pattern.properties) patternNames(property.type === 'RestElement' ? property.argument : property.value, into)
  return into
}

const FUNCTIONS = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'])

/** The names `var` declares anywhere under `node`, short of another function. */
function varNames (node: AnyNode, into: string[]): void {
  if (FUNCTIONS.has(node.type) || node.type === 'StaticBlock') return
  if (node.type === 'VariableDeclaration' && node.kind === 'var') for (const one of node.declarations) patternNames(one.id, into)
  for (const child of children(node)) varNames(child, into)
}

/** The names a statement list declares for its own block: `let`, `const`, `class`, a function, `using`. */
function lexicalNames (statements: AnyNode[], into: string[]): void {
  for (const statement of statements) {
    if (statement.type === 'VariableDeclaration' && statement.kind !== 'var') for (const one of statement.declarations) patternNames(one.id, into)
    else if ((statement.type === 'FunctionDeclaration' || statement.type === 'ClassDeclaration') && statement.id !== null) into.push(statement.id.name)
  }
}

/** The names `node` declares in the scope it opens, or undefined when it opens none. */
function declared (node: AnyNode): string[] | undefined {
  const names: string[] = []
  if (FUNCTIONS.has(node.type)) {
    for (const parameter of node.params) patternNames(parameter, names)
    if (node.id !== null && node.id !== undefined) names.push(node.id.name)
    varNames(node.body, names)
  } else if (node.type === 'BlockStatement' || node.type === 'StaticBlock') {
    lexicalNames(node.body, names)
    if (node.type === 'StaticBlock') for (const child of node.body) varNames(child, names)
  } else if (node.type === 'SwitchStatement') {
    for (const one of node.cases) lexicalNames(one.consequent, names)
  } else if (node.type === 'ForStatement' || node.type === 'ForInStatement' || node.type === 'ForOfStatement') {
    const head = (node.type === 'ForStatement' ? node.init : node.left) as AnyNode | null
    if (head?.type === 'VariableDeclaration' && head.kind !== 'var') for (const one of head.declarations) patternNames(one.id, names)
  } else if (node.type === 'CatchClause') {
    patternNames(node.param, names)
  } else if ((node.type === 'ClassExpression' || node.type === 'ClassDeclaration') && node.id !== null) {
    names.push(node.id.name)
  } else {
    return undefined
  }
  return names
}

function nameOf (node: AnyNode): string {
  return node.type === 'Identifier' ? node.name : String(node.value)
}

function member (object: string, name: string): string {
  return /^[A-Za-z_$][\w$]*$/.test(name) ? `${object}.${name}` : `${object}[${JSON.stringify(name)}]`
}

function attributesOf (node: AnyNode): Record<string, string> {
  return Object.fromEntries(((node.attributes ?? []) as AnyNode[]).map((one) => [nameOf(one.key), String(one.value.value)]))
}

const OPTIONS = { ecmaVersion: 'latest', allowHashBang: true } as const

export function parseModule (source: string): Program {
  return Parser.parse(source, { ...OPTIONS, sourceType: 'module' })
}

// A block comment is spelled so that it ends at its first close: a lazy one can also span the next comment, and a run of
// comments before a mismatch then takes exponential time.

/** `export default` as far as the keyword `default`, whatever space and comments lie between. */
export const EXPORT_DEFAULT = /^export(?:\s|\/\*[^*]*\*+(?:[^/*][^*]*\*+)*\/|\/\/[^\n]*\n)*default/

/** A function declaration as far as the `(` of its parameters: a comment between may hold one too. */
export const PARAMETERS = /(?:async|function|\*|\s|\/\*[^*]*\*+(?:[^/*][^*]*\*+)*\/|\/\/[^\n]*\n)*(?=\()/y

/** The module rewritten. Throws acorn's `SyntaxError` for a text that is not an ES module. */
export function transformModule (source: string): TransformedModule {
  const program = parseModule(source) as unknown as AnyNode
  const edits = new Edits(source)
  const requests: ModuleRequest[] = []
  const imports: ImportedName[] = []
  const locals: Array<[string, string]> = []
  const indirect: Array<ImportedName & { as: string }> = []
  const stars: number[] = []
  /** Each imported binding, by its local name. */
  const bindings = new Map<string, ImportedName>()
  const requestKeys = new Map<string, number>()
  const hoisted: string[] = []
  let isAsync = false

  const request = (node: AnyNode): number => {
    const specifier = String(node.source.value)
    const attributes = attributesOf(node)
    const key = JSON.stringify([specifier, attributes])
    let index = requestKeys.get(key)
    if (index === undefined) {
      index = requests.push({ specifier, attributes }) - 1
      requestKeys.set(key, index)
    }
    return index
  }

  const body = program.body as AnyNode[]
  // Imports first: an `export { a }` may name a binding that a later line imports.
  for (const node of body) {
    if (node.type !== 'ImportDeclaration') continue
    const index = request(node)
    const braces = /\{[\s\S]*?\}/.exec(source.slice(node.start, node.source.start))?.[0].replace(/\s+as\s+/g, ': ')
    for (const spec of node.specifiers as AnyNode[]) {
      const name = spec.type === 'ImportDefaultSpecifier' ? 'default' : spec.type === 'ImportNamespaceSpecifier' ? '*' : nameOf(spec.imported)
      bindings.set(spec.local.name, { request: index, name })
      if (name !== '*') imports.push({ request: index, name, ...(braces === undefined ? {} : { braces }) })
    }
    edits.replace(node.start, node.end, ';')
  }

  for (const node of body) {
    if (node.type === 'ExportAllDeclaration') {
      const index = request(node)
      if (node.exported === null) stars.push(index)
      else indirect.push({ as: nameOf(node.exported), request: index, name: '*' })
      edits.replace(node.start, node.end, ';')
    } else if (node.type === 'ExportNamedDeclaration') {
      const declaration = node.declaration as AnyNode | null
      if (declaration !== null) {
        const names = declaration.type === 'VariableDeclaration' ? (declaration.declarations as AnyNode[]).flatMap((one) => patternNames(one.id)) : [declaration.id.name as string]
        for (const name of names) locals.push([name, name])
        edits.replace(node.start, declaration.start, '')
      } else {
        const index = node.source === null ? undefined : request(node)
        for (const spec of node.specifiers as AnyNode[]) {
          const exported = nameOf(spec.exported)
          const binding = index === undefined ? bindings.get(spec.local.name) : { request: index, name: nameOf(spec.local) }
          if (binding === undefined) locals.push([exported, spec.local.name])
          else indirect.push({ as: exported, ...binding })
        }
        edits.replace(node.start, node.end, ';')
      }
    } else if (node.type === 'ExportDefaultDeclaration') {
      const declaration = node.declaration as AnyNode
      const prefix = node.start + (EXPORT_DEFAULT.exec(source.slice(node.start, node.end)) as RegExpExecArray)[0].length
      if (declaration.type === 'FunctionDeclaration') {
        edits.replace(node.start, prefix, '')
        if (declaration.id === null) {
          // An anonymous function is hoisted and named `default`, so it is given a binding in place.
          PARAMETERS.lastIndex = declaration.start
          PARAMETERS.exec(source)
          edits.insert(PARAMETERS.lastIndex, ' __ovDefault')
          hoisted.push('Object.defineProperty(__ovDefault,"name",{value:"default",configurable:true});')
          locals.push(['default', '__ovDefault'])
        } else {
          locals.push(['default', declaration.id.name])
        }
      } else if (declaration.type === 'ClassDeclaration' && declaration.id !== null) {
        edits.replace(node.start, prefix, '')
        locals.push(['default', declaration.id.name])
      } else {
        // The property name `default` is the name an anonymous function or class takes, as in Node.
        const end = source[node.end - 1] === ';' ? node.end - 1 : node.end
        edits.replace(node.start, prefix, 'const{default:__ovDefault}={default:')
        edits.insert(end, '};')
        locals.push(['default', '__ovDefault'])
      }
    }
  }

  const reference = (id: AnyNode, shadowed: ReadonlySet<string>, form: 'plain' | 'callee' | 'shorthand'): void => {
    const binding = bindings.get(id.name)
    if (binding === undefined || shadowed.has(id.name)) return
    const target = binding.name === '*' ? `__ov${binding.request}` : member(`__ov${binding.request}`, binding.name)
    if (form === 'callee') edits.replace(id.start, id.end, `(0,${target})`)
    else if (form === 'shorthand') edits.replace(id.start, id.end, `${id.name as string}:${target}`)
    else edits.replace(id.start, id.end, target)
  }

  /** A semicolon after each item of a list that has none, since a rewritten call begins with `(`. */
  const separate = (items: AnyNode[]): void => {
    for (let i = 0; i < items.length - 1; i += 1) {
      const item = items[i] as AnyNode
      if (source[item.end - 1] !== ';' && !/Declaration$|^BlockStatement$|^MethodDefinition$|^StaticBlock$/.test(item.type as string)) edits.insert(item.end, ';')
      else if (item.type === 'VariableDeclaration' && source[item.end - 1] !== ';') edits.insert(item.end, ';')
      else if (item.type === 'ExportNamedDeclaration' && item.declaration?.type === 'VariableDeclaration' && source[item.end - 1] !== ';') edits.insert(item.end, ';')
    }
  }

  const visit = (node: AnyNode, shadowed: ReadonlySet<string>, inFunction: boolean): void => {
    const names = declared(node)
    if (names !== undefined && names.some((name) => bindings.has(name))) shadowed = new Set([...shadowed, ...names])
    switch (node.type as string) {
      case 'ImportDeclaration':
      case 'ExportAllDeclaration':
        return
      case 'ExportNamedDeclaration':
        if (node.declaration !== null) visit(node.declaration, shadowed, inFunction)
        return
      case 'Identifier':
        reference(node, shadowed, 'plain')
        return
      case 'MemberExpression':
        visit(node.object, shadowed, inFunction)
        if (node.computed === true) visit(node.property, shadowed, inFunction)
        return
      case 'MethodDefinition':
      case 'PropertyDefinition':
        if (node.computed === true) visit(node.key, shadowed, inFunction)
        // A field's initialiser runs in a function of its own.
        if (node.value !== null) visit(node.value, shadowed, true)
        return
      case 'Property':
        if (node.computed === true) visit(node.key, shadowed, inFunction)
        if (node.shorthand === true && node.value.type === 'Identifier') reference(node.value, shadowed, 'shorthand')
        else if (node.shorthand === true && node.value.type === 'AssignmentPattern') {
          if (bindings.has(node.value.left.name) && !shadowed.has(node.value.left.name)) edits.insert(node.start, `${node.value.left.name as string}:`)
          visit(node.value, shadowed, inFunction)
        } else visit(node.value, shadowed, inFunction)
        return
      case 'LabeledStatement':
        visit(node.body, shadowed, inFunction)
        return
      case 'BreakStatement':
      case 'ContinueStatement':
      case 'MetaProperty':
        if (node.type === 'MetaProperty' && node.meta.name === 'import') edits.replace(node.start, node.end, '__ov.meta')
        return
      case 'ImportExpression':
        edits.replace(node.start, node.start + 'import'.length, '__ov.import')
        break
      case 'CallExpression':
      case 'TaggedTemplateExpression': {
        const callee = (node.callee ?? node.tag) as AnyNode
        if (callee.type === 'Identifier') reference(callee, shadowed, 'callee')
        for (const child of children(node)) if (child !== callee) visit(child, shadowed, inFunction)
        if (callee.type !== 'Identifier') visit(callee, shadowed, inFunction)
        return
      }
      case 'AwaitExpression':
        if (!inFunction) isAsync = true
        break
      case 'ForOfStatement':
        if (node.await === true && !inFunction) isAsync = true
        break
      case 'VariableDeclaration':
        if (node.kind === 'await using' && !inFunction) isAsync = true
        break
      case 'Program':
      case 'BlockStatement':
      case 'StaticBlock':
      case 'ClassBody':
        separate(node.body)
        break
      case 'SwitchCase':
        separate(node.consequent)
        break
    }
    const inner = inFunction || FUNCTIONS.has(node.type)
    for (const child of children(node)) visit(child, shadowed, inner)
  }
  visit(program, new Set(), false)

  const scope = requests.map((_one, index) => `const __ov${index}=__ov.deps[${index}];`).join('')
  const getters = `__ov.exports({${locals.map(([as, local]) => `${as === '__proto__' ? '["__proto__"]' : JSON.stringify(as)}:()=>${local}`).join(',')}});`
  let text = edits.apply()
  if (text.startsWith('#!')) text = `//${text.slice(2)}`
  // The prologue shares the first line of the module's text.
  const code = `(${isAsync ? 'async ' : ''}function*(__ov){'use strict';${scope}${getters}${hoisted.join('')}yield;${text}\n})`
  return { code, async: isAsync, requests, imports, localExports: locals.map(([as]) => as), indirectExports: indirect, starExports: stars }
}

/**
 * A CommonJS module's text with each `import(...)` calling `__ovImport` in its place, or undefined when it holds none:
 * the engine's own `import()` knows none of the files this package's loader serves.
 */
export function rewriteDynamicImports (source: string): string | undefined {
  if (!/\bimport\b\s*[(/]/.test(source)) return undefined
  let program: AnyNode
  try {
    program = Parser.parse(source, { ...OPTIONS, sourceType: 'script', allowReturnOutsideFunction: true }) as unknown as AnyNode
  } catch {
    // The engine reports the text's own error when it compiles it.
    return undefined
  }
  const edits = new Edits(source)
  let found = false
  const visit = (node: AnyNode): void => {
    if (node.type === 'ImportExpression') {
      found = true
      edits.replace(node.start, node.start + 'import'.length, '__ovImport')
    }
    for (const child of children(node)) visit(child)
  }
  visit(program)
  return found ? edits.apply() : undefined
}

/** Whether a text is an ES module by its syntax alone, as Node asks of a `.js` file whose package names no type. */
export function looksLikeModule (source: string): boolean {
  if (!/\b(?:import|export|await)\b/.test(source)) return false
  try {
    Parser.parse(source, { ...OPTIONS, sourceType: 'script', allowReturnOutsideFunction: true })
    return false
  } catch {
    try {
      parseModule(source)
      return true
    } catch {
      return false
    }
  }
}
