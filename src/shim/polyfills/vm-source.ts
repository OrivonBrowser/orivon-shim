// The text side of a `vm` context: what a script declares at its top level, and the text the context engine
// (vm-context.ts) evaluates in its place. `acorn` (MIT, JavaScript, the parser Node itself vendors) reads the script;
// every change to the text keeps each line break and every character before it where it was, so a stack frame names
// the line and column the caller wrote. The one rewrite that adds characters puts them after a `let`, `const` or
// `class` declaration, where only text later on the same line moves.

import { Parser } from 'acorn'
import type { Program } from 'acorn'

/** The identifiers the engine adds to the text begin with this, so no name a script declares can meet one. */
export const RESERVED_PREFIX = '$ovm'

/** The three lists of names acorn 8.15.0 keeps for each scope, and the sets this parser keeps beside them. */
type NameList = 'var' | 'lexical' | 'functions'

interface ParserScope {
  readonly flags: number
  readonly var: string[]
  readonly lexical: string[]
  readonly functions: string[]
  index?: Partial<Record<NameList, Set<string>>>
}

/** acorn's binding kinds and scope flags that `declareName` reads. */
const BIND_LEXICAL = 2
const BIND_FUNCTION = 3
const BIND_SIMPLE_CATCH = 4
const SCOPE_SIMPLE_CATCH = 32
const SCOPE_VAR = 1 | 2 | 256

/** A list shorter than this is searched as acorn searches it; a longer one is searched through a set made at the first search. */
const INDEXED_FROM = 16

function isDeclared (scope: ParserScope, list: NameList, name: string): boolean {
  const names = scope[list]
  if (names.length < INDEXED_FROM) return names.includes(name)
  const index = scope.index ??= {}
  const set = index[list] ??= new Set(names)
  return set.has(name)
}

function declare (scope: ParserScope, list: NameList, name: string): void {
  scope[list].push(name)
  scope.index?.[list]?.add(name)
}

/**
 * acorn with the redeclaration check of its scopes made linear. acorn looks each `let`, `const`, `class` and function
 * name up in its scope's arrays with `indexOf`, so a source with tens of thousands of declarations in one scope took
 * seconds to read, where the engine reads the same text in milliseconds. This parser keeps a set beside each array a
 * search reaches (still pushing to the arrays the rest of acorn reads) and raises the errors acorn raises, with the same
 * messages and positions: a test holds the two against each other. Scripts only: acorn's module-only bookkeeping of
 * exports is left out.
 */
export const ScriptParser = Parser.extend((Base) => class extends Base {
  declare private readonly scopeStack: ParserScope[]
  declare private readonly treatFunctionsAsVar: boolean
  declare private currentScope: () => ParserScope
  declare private treatFunctionsAsVarInScope: (scope: ParserScope) => boolean
  declare private raiseRecoverable: (pos: number, message: string) => void

  declareName (name: string, bindingType: number, pos: number): void {
    let redeclared = false
    if (bindingType === BIND_LEXICAL) {
      const scope = this.currentScope()
      redeclared = isDeclared(scope, 'lexical', name) || isDeclared(scope, 'functions', name) || isDeclared(scope, 'var', name)
      declare(scope, 'lexical', name)
    } else if (bindingType === BIND_SIMPLE_CATCH) {
      declare(this.currentScope(), 'lexical', name)
    } else if (bindingType === BIND_FUNCTION) {
      const scope = this.currentScope()
      redeclared = isDeclared(scope, 'lexical', name) || (!this.treatFunctionsAsVar && isDeclared(scope, 'var', name))
      declare(scope, 'functions', name)
    } else {
      for (let depth = this.scopeStack.length - 1; depth >= 0; --depth) {
        const scope = this.scopeStack[depth] as ParserScope
        if ((isDeclared(scope, 'lexical', name) && !((scope.flags & SCOPE_SIMPLE_CATCH) !== 0 && scope.lexical[0] === name)) ||
            (!this.treatFunctionsAsVarInScope(scope) && isDeclared(scope, 'functions', name))) {
          redeclared = true
          break
        }
        declare(scope, 'var', name)
        if ((scope.flags & SCOPE_VAR) !== 0) break
      }
    }
    if (redeclared) this.raiseRecoverable(pos, `Identifier '${name}' has already been declared`)
  }
})

/** What the engine's evaluator needs to know about one script. */
export interface ScriptAnalysis {
  /** The text to evaluate: top-level function declarations blanked, a persisting call after each lexical declaration. */
  readonly code: string
  /** The top-level function declarations alone, every other character blank (empty when there are none). */
  readonly declarations: string
  /** The names of the top-level function declarations, in order. */
  readonly functions: readonly string[]
  /** The names the script declares with `var` or as functions, anywhere in its own scope. */
  readonly vars: readonly string[]
  /** The names the script declares with `let`, `const` or `class` at its top level. */
  readonly lexicals: readonly string[]
  /** The names the script assigns to, anywhere in its text: the ones an undeclared assignment may create. */
  readonly assigned: readonly string[]
  /** Whether the script begins with a `"use strict"` directive. */
  readonly strict: boolean
  /** The script's own `//# sourceURL=` and `//# sourceMappingURL=` comments, the last of each. */
  readonly sourceURL: string | undefined
  readonly sourceMapURL: string | undefined
}

interface AstNode { type: string, start: number, end: number, [key: string]: unknown }

interface Edit { start: number, end: number, text: string }

const LINE_BREAKS = /[^\n\r\u2028\u2029]/g

function isNode (value: unknown): value is AstNode {
  return typeof value === 'object' && value !== null && typeof (value as { type?: unknown }).type === 'string'
}

/** Every node below `node`, `node` first. */
function walk (node: AstNode, visit: (node: AstNode) => void): void {
  visit(node)
  for (const key of Object.keys(node)) {
    const child = node[key]
    if (Array.isArray(child)) {
      for (const item of child) if (isNode(item)) walk(item, visit)
    } else if (isNode(child)) {
      walk(child, visit)
    }
  }
}

/** The names a binding or assignment pattern puts a value into. */
function patternNames (pattern: unknown, into: string[]): void {
  if (!isNode(pattern)) return
  switch (pattern.type) {
    case 'Identifier': into.push(pattern.name as string); break
    case 'ObjectPattern':
      for (const property of pattern.properties as AstNode[]) patternNames(property.type === 'RestElement' ? property : property.value, into)
      break
    case 'ArrayPattern': for (const element of pattern.elements as unknown[]) patternNames(element, into); break
    case 'AssignmentPattern': patternNames(pattern.left, into); break
    case 'RestElement': patternNames(pattern.argument, into); break
    default: break
  }
}

/** The `var` declarations of a script's own scope: the statements below the top level that are not inside a function. */
function collectVarDeclarations (statement: unknown, into: AstNode[]): void {
  if (!isNode(statement)) return
  switch (statement.type) {
    case 'VariableDeclaration': if (statement.kind === 'var') into.push(statement); break
    case 'IfStatement': collectVarDeclarations(statement.consequent, into); collectVarDeclarations(statement.alternate, into); break
    case 'ForStatement': collectVarDeclarations(statement.init, into); collectVarDeclarations(statement.body, into); break
    case 'ForInStatement': case 'ForOfStatement': collectVarDeclarations(statement.left, into); collectVarDeclarations(statement.body, into); break
    case 'WhileStatement': case 'DoWhileStatement': case 'LabeledStatement': case 'WithStatement': collectVarDeclarations(statement.body, into); break
    case 'BlockStatement': for (const inner of statement.body as unknown[]) collectVarDeclarations(inner, into); break
    case 'TryStatement':
      collectVarDeclarations(statement.block, into)
      collectVarDeclarations((statement.handler as AstNode | null)?.body, into)
      collectVarDeclarations(statement.finalizer, into)
      break
    case 'SwitchStatement':
      for (const branch of statement.cases as AstNode[]) for (const inner of branch.consequent as unknown[]) collectVarDeclarations(inner, into)
      break
    default: break
  }
}

/** V8's own message for a text it refuses, from compiling it as a function body (nothing runs); `undefined` when it accepts. */
function engineSyntaxError (source: string): SyntaxError | undefined {
  try {
    new Function(source) // eslint-disable-line no-new, @typescript-eslint/no-implied-eval
  } catch (error) {
    if (error instanceof SyntaxError) return error
    throw error
  }
  return undefined
}

/** The SyntaxError a script that `acorn` refused raises: the engine's wording where it refuses the text too. */
function syntaxErrorFor (source: string, parseError: unknown): SyntaxError | undefined {
  const message = parseError instanceof Error ? parseError.message.replace(/ \(\d+:\d+\)$/, '') : String(parseError)
  // A function body admits these two where a script does not.
  if (/'return' outside of function/.test(message)) return new SyntaxError('Illegal return statement')
  if (/'new\.target' can only be used/.test(message)) return new SyntaxError('new.target expression is not allowed here')
  return engineSyntaxError(source)
}

/** `text` with every character but a line break blanked: the same layout, nothing in it. */
function blank (text: string): string {
  return text.replace(LINE_BREAKS, ' ')
}

function applyEdits (source: string, edits: readonly Edit[]): string {
  const ordered = [...edits].sort((a, b) => a.start - b.start)
  let out = ''
  let position = 0
  for (const edit of ordered) {
    out += source.slice(position, edit.start) + edit.text
    position = edit.end
  }
  return out + source.slice(position)
}

/** The call that records a lexical declaration's bindings with the context, as a statement that completes with nothing. */
function persistCall (names: readonly string[]): string {
  const bindings = names.map((name) => `[${JSON.stringify(name)},function(){return ${name}},function(${RESERVED_PREFIX}V){${name}=${RESERVED_PREFIX}V}]`)
  return `;var ${RESERVED_PREFIX}P=${RESERVED_PREFIX}Lex([${bindings.join(',')}]);`
}

/**
 * Reads a script: its declarations, the names it assigns to and the text to evaluate. Throws the SyntaxError a script
 * with a syntax error raises, worded as the engine words it; a script `acorn` cannot read and the engine accepts runs
 * as written, with nothing declared.
 */
export function analyseScript (source: string): ScriptAnalysis {
  let program: Program
  try {
    program = ScriptParser.parse(source, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true })
  } catch (error) {
    const syntaxError = syntaxErrorFor(source, error)
    if (syntaxError !== undefined) throw syntaxError
    return { code: source, declarations: '', functions: [], vars: [], lexicals: [], assigned: [], strict: false, ...magicComments(source) }
  }

  // A dynamic import() asks the page's module loader about the page's own modules: the engine names it instead, in
  // a name as long as the keyword so nothing moves.
  const importEdits: Edit[] = []
  const assigned = new Set<string>()
  walk(program as unknown as AstNode, (node) => {
    const names: string[] = []
    switch (node.type) {
      case 'AssignmentExpression': patternNames(node.left, names); break
      case 'UpdateExpression': patternNames(node.argument, names); break
      case 'ForInStatement': case 'ForOfStatement': if ((node.left as AstNode).type !== 'VariableDeclaration') patternNames(node.left, names); break
      case 'ImportExpression': importEdits.push({ start: node.start, end: node.start + 6, text: `${RESERVED_PREFIX}Im` }); break
      default: break
    }
    for (const name of names) assigned.add(name)
  })
  const text = applyEdits(source, importEdits)

  const body = program.body as unknown as AstNode[]
  const first = body[0]
  const strict = first !== undefined && first.type === 'ExpressionStatement' && first.directive === 'use strict'
  const edits: Edit[] = []
  const keep: Array<[number, number]> = []
  const functions: string[] = []
  const vars: string[] = []
  const lexicals: string[] = []

  for (const statement of body) {
    if (statement.type === 'ExpressionStatement' && typeof statement.directive === 'string') {
      keep.push([statement.start, statement.end])
    } else if (statement.type === 'FunctionDeclaration') {
      const name = (statement.id as AstNode).name as string
      functions.push(name)
      vars.push(name)
      keep.push([statement.start, statement.end])
      edits.push({ start: statement.start, end: statement.end, text: blank(text.slice(statement.start, statement.end)) })
    } else if (statement.type === 'ClassDeclaration') {
      const name = (statement.id as AstNode).name as string
      lexicals.push(name)
      edits.push({ start: statement.end, end: statement.end, text: persistCall([name]) })
    } else if (statement.type === 'VariableDeclaration' && (statement.kind === 'let' || statement.kind === 'const')) {
      const names: string[] = []
      for (const declarator of statement.declarations as AstNode[]) patternNames(declarator.id, names)
      lexicals.push(...names)
      edits.push({ start: statement.end, end: statement.end, text: persistCall(names) })
    }
  }

  const declarations: AstNode[] = []
  for (const statement of body) collectVarDeclarations(statement, declarations)
  // What a `for` declares is part of its head, and is no statement of its own.
  const heads = new Set<AstNode>()
  walk(program as unknown as AstNode, (node) => {
    const head = node.type === 'ForStatement' ? node.init : node.type === 'ForInStatement' || node.type === 'ForOfStatement' ? node.left : undefined
    if (isNode(head)) heads.add(head)
  })
  for (const declaration of declarations) {
    const names: string[] = []
    let simple = true
    for (const declarator of declaration.declarations as AstNode[]) {
      patternNames(declarator.id, names)
      if ((declarator.id as AstNode).type !== 'Identifier') simple = false
    }
    vars.push(...names)
    // A strict script's own `var` would stay local to its evaluation, so the keyword gives way to an assignment on the
    // context: in a `for`'s head by blanking it, and as a statement inside a declaration that completes with nothing.
    if (strict && heads.has(declaration)) {
      if (simple) edits.push({ start: declaration.start, end: declaration.start + 3, text: '   ' })
    } else if (strict) {
      const last = (declaration.declarations as AstNode[]).at(-1) as AstNode
      edits.push({ start: declaration.start, end: declaration.start + 3, text: `var ${RESERVED_PREFIX}D=void(` }, { start: last.end, end: last.end, text: ')' })
    }
  }
  for (const name of vars) assigned.add(name)

  return {
    code: applyEdits(text, edits),
    declarations: functions.length === 0 ? '' : blankExcept(text, keep),
    functions,
    vars,
    lexicals,
    // A strict script's undeclared assignment is a ReferenceError, so only the names it declares may be created.
    assigned: strict ? [...new Set(vars)] : [...assigned],
    strict,
    ...magicComments(source)
  }
}

/**
 * `source` with its top-level `let`, `const` and `class` declarations written as `var`, so a script of the page's own
 * context leaves them for the next one. A declaration of a name `keeps` refuses stays as written. `let` and `const`
 * give way to `var` in as many characters, so no column moves.
 */
export function lexicalsAsVars (source: string, keeps: (name: string) => boolean): string {
  const program = ScriptParser.parse(source, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true })
  const edits: Edit[] = []
  for (const statement of program.body as unknown as AstNode[]) {
    const names: string[] = []
    if (statement.type === 'ClassDeclaration') {
      patternNames(statement.id, names)
      if (names.every(keeps)) edits.push({ start: statement.start, end: statement.start, text: `var ${names[0] as string}=` }, { start: statement.end, end: statement.end, text: ';' })
    } else if (statement.type === 'VariableDeclaration' && (statement.kind === 'let' || statement.kind === 'const')) {
      for (const declarator of statement.declarations as AstNode[]) patternNames(declarator.id, names)
      const keyword = statement.kind === 'let' ? 'var' : 'var  '
      if (names.every(keeps)) edits.push({ start: statement.start, end: statement.start + keyword.length, text: keyword })
    }
  }
  return applyEdits(source, edits)
}

/** `source` with everything outside `ranges` blanked. */
function blankExcept (source: string, ranges: ReadonlyArray<[number, number]>): string {
  const ordered = [...ranges].sort((a, b) => a[0] - b[0])
  let out = ''
  let position = 0
  for (const [start, end] of ordered) {
    out += blank(source.slice(position, start)) + source.slice(start, end)
    position = end
  }
  return out + blank(source.slice(position))
}

/** What a function made in a context needs known about its text. */
export interface FunctionAnalysis {
  /** The names assigned to anywhere in the function's text. */
  readonly assigned: readonly string[]
  /** Whether `this` appears in the function's own scope (arrow functions inside it included): a plain call then needs the context's global. */
  readonly usesThis: boolean
  /** Whether the body begins with a `"use strict"` directive. */
  readonly strict: boolean
}

/** Reads a function made in a context (`new Function`, `compileFunction`); `undefined` when `acorn` cannot read it as one function. */
export function analyseFunction (params: readonly string[], body: string): FunctionAnalysis | undefined {
  let program: Program
  try {
    program = ScriptParser.parse(`(function (${params.join(',')}\n) {\n${body}\n})`, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: false })
  } catch {
    return undefined
  }
  const statements = program.body as unknown as AstNode[]
  const statement = statements[0]
  if (statements.length !== 1 || statement === undefined || statement.type !== 'ExpressionStatement') return undefined
  const assigned = new Set<string>()
  walk(program as unknown as AstNode, (node) => {
    const names: string[] = []
    if (node.type === 'AssignmentExpression') patternNames(node.left, names)
    else if (node.type === 'UpdateExpression') patternNames(node.argument, names)
    else if (node.type === 'ForInStatement' || node.type === 'ForOfStatement') { if ((node.left as AstNode).type !== 'VariableDeclaration') patternNames(node.left, names) }
    for (const name of names) assigned.add(name)
  })
  const fn = statement.expression as AstNode
  const firstInBody = ((fn.body as AstNode).body as AstNode[])[0]
  const strict = firstInBody !== undefined && firstInBody.type === 'ExpressionStatement' && firstInBody.directive === 'use strict'
  return { assigned: [...assigned], usesThis: usesThis(fn.body as AstNode), strict }
}

/** Whether `this` appears in the scope of `node`: below it, but not inside a nested function or class that has a `this` of its own. */
function usesThis (node: AstNode): boolean {
  let found = false
  const visit = (current: AstNode): void => {
    if (found) return
    if (current.type === 'ThisExpression') { found = true; return }
    if (current !== node && (current.type === 'FunctionDeclaration' || current.type === 'FunctionExpression' || current.type === 'ClassDeclaration' || current.type === 'ClassExpression')) return
    for (const key of Object.keys(current)) {
      const child = current[key]
      if (Array.isArray(child)) { for (const item of child) if (isNode(item)) visit(item) } else if (isNode(child)) visit(child)
    }
  }
  visit(node)
  return found
}

/**
 * The text of a script as the evaluator is given it: `lineOffset` line breaks and `columnOffset` spaces before it, which
 * the engine's stack frames count, and, where a file name was given, a `//# sourceURL=` comment after it that names the
 * file in them (a script's own comment stands). With no file name and no offset the text is the script's own.
 */
export function frameText (text: string, options: { readonly filename?: string | undefined, readonly lineOffset?: number | undefined, readonly columnOffset?: number | undefined }, hasSourceUrl: boolean): string {
  const prefix = '\n'.repeat(Math.max(0, options.lineOffset ?? 0)) + ' '.repeat(Math.max(0, options.columnOffset ?? 0))
  const url = hasSourceUrl || options.filename === undefined ? '' : `\n//# sourceURL=${options.filename.replace(/\s/g, '%20')}`
  return prefix + text + url
}

/** The `sourceURL` and `sourceMappingURL` comments of a script's text: the last of each, as the engine reads them. */
export function magicComments (source: string): { sourceURL: string | undefined, sourceMapURL: string | undefined } {
  const result: { sourceURL: string | undefined, sourceMapURL: string | undefined } = { sourceURL: undefined, sourceMapURL: undefined }
  for (const match of source.matchAll(/\/\/[#@][ \t]+(sourceURL|sourceMappingURL)=([^\s'"]*)/g)) {
    if (match[1] === 'sourceURL') result.sourceURL = match[2]
    else result.sourceMapURL = match[2]
  }
  return result
}
