// The build half of carrying context across `await`: an app's own JavaScript, rewritten to call `$oc$` (../async-context/carrier.ts)
// where an async function is suspended and resumed. No engine carries anything across a native `await`, so the code
// that awaits has to. It inserts text and nothing else, never a newline: no line moves, a source map only shifts
// columns, a native async function stays native, and no microtask of the app's is added or moved.
//
//   body of an async function that awaits   {const $os$=$oc$.n();try{ BODY }catch($oe$){throw $oc$.k($oe$,$os$)}finally{$oc$.e($os$)}}
//   await E                                 $oc$.r(await $oc$.a(E,$os$),$os$)
//   await import('m')                       $oc$[($oc$.a(0,$os$),'r')](await import('m'),$os$)
//   await import(E)                         $oc$.r(await import($oc$.s(E,$os$)),$os$)
//   catch {, finally {                      $oc$.c($os$); first
//   a default in a catch or loop pattern    ($oc$.c($os$),E)
//   yield E (async generator)               $oc$.y(yield $oc$.a(E,$os$,1),$os$)
//   yield* E (async generator)              $oc$.r(yield* $oc$.f(E,$os$,1),$os$)
//   for await (x of E) B                    try{for await (x of $oc$.f(E,$os$)){$oc$.c($os$);B}}finally{$oc$.c($os$)}
//   for (x of E) B, where B awaits          for (x of E){try{B}finally{$oc$.c($os$)}}
//   using x = E;                            using x = E;using $ou0$=$oc$.u($os$);
//   return E (async function)               return $oc$.t(E), or $oc$.t(E,1) where a finally or an iterator's return() runs after it
//   new Promise(E)                          new Promise($oc$.x(E,Promise))
//   top-level await                         const $os$=$oc$.n(); ... $oc$.e($os$)
//
// A statement the author ended with a newline gets its `;` where a call now ends it: `yield` and `() => {}` cannot go
// on in the next line, and a call can.
//
// `$os$` marks a file that has been through this. A function no insertion can be right in is left as it is, and told
// to the caller (`Notes`): it loses the store, and cannot leak one. That is one with `await using`, whose disposers the
// engine awaits out of reach; one whose body declares a function under a name that would mean something else in the
// added block; and one in or around a `with`, which may answer `$oc$` itself. This module imports nothing: it is handed
// a parser, so the plugin can load acorn from disk and code in a page can use the one it has.

import type { Node as AcornNode, Options, Program } from 'acorn'

type Parse = (code: string, options: Options) => Program

/** A position and the text inserted there. */
export type Insertion = readonly [number, string]

export interface Carried {
  readonly code: string
  /** In order of position. */
  readonly insertions: readonly Insertion[]
}

/** A function that waits and was left as it was written. */
export interface Left {
  readonly position: number
  readonly why: string
}

/** What a caller that can do better, or can tell somebody, wants to know. */
export interface Notes {
  readonly left: Left[]
}

/** The reason a build can take away: it has a compiler that rewrites `await using` into code this reads. */
export const AWAIT_USING = 'holds an `await using`'
const CLASHING = 'declares a function whose name something else in it has too'
const IN_WITH = 'holds a `with` statement, or is in one'

/** True for text the transform has anything to do with: what a build tests before it parses. */
export function mayCarry (code: string): boolean { return /\b(?:async|await)\b|\bnew Promise\b/.test(code) }

interface Node extends AcornNode {
  [key: string]: any
}

interface Scope {
  /** The function has a `$os$` to hand the calls. */
  state: boolean
  async?: boolean
  generator?: boolean
  returns?: boolean
}

/** Skips blanks and comments from `i`. */
function skip (code: string, i: number): number {
  for (;;) {
    const ch = code[i]
    if (ch !== undefined && /\s/.test(ch)) i++
    else if (ch === '/' && code[i + 1] === '*') i = code.indexOf('*/', i + 2) + 2
    else if (ch === '/' && code[i + 1] === '/') { while (i < code.length && !/[\n\r\u2028\u2029]/.test(code[i]!)) i++ } else return i
  }
}

/** Past the last `)` between `i` and `stop`, where only blanks, comments and `)` are, leaving `keep` of them outside. */
function closers (code: string, i: number, stop: number, keep = 0): number {
  let last = i
  const ends: number[] = []
  while ((i = skip(code, i)) < stop && code[i] === ')') ends.push(++i)
  if (ends.length > keep) last = ends[ends.length - 1 - keep]!
  return last
}

const isFunction = (node: Node): boolean => node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression'

const childrenOf = (node: Node): Node[] => {
  const out: Node[] = []
  for (const key in node) {
    if (key === 'type' || key === 'start' || key === 'end') continue
    const value = node[key]
    if (Array.isArray(value)) { for (const item of value) if (typeof item?.type === 'string') out.push(item) } else if (typeof value?.type === 'string') out.push(value)
  }
  return out
}

interface Found { waits?: boolean, answers?: boolean, using?: boolean, with?: boolean, evals?: boolean }

/** What a function's own code (not the functions inside it) holds: a suspension, a `return` with a value, an `await using`, a `with`, a direct `eval`. */
function scan (node: Node, found: Found): Found {
  if (isFunction(node)) return found
  if (node.type === 'AwaitExpression' || node.type === 'YieldExpression' || (node.type === 'ForOfStatement' && node.await === true)) found.waits = true
  if (node.type === 'VariableDeclaration' && node.kind === 'await using') found.waits = found.using = true
  if (node.type === 'ReturnStatement' && node.argument !== null) found.answers = true
  if (node.type === 'WithStatement') found.with = true
  if (node.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === 'eval') found.evals = true
  for (const child of childrenOf(node)) scan(child, found)
  return found
}

/** An async generator awaits what it returns, too. */
function waitsIn (node: Node, fn: Scope): boolean {
  const found = scan(node, {})
  return found.waits === true || (fn.generator === true && found.answers === true)
}

function patternNames (pattern: Node | null, into: string[]): void {
  if (pattern === null) return
  if (pattern.type === 'Identifier') into.push(pattern.name)
  else if (pattern.type === 'RestElement') patternNames(pattern.argument, into)
  else if (pattern.type === 'AssignmentPattern') patternNames(pattern.left, into)
  else if (pattern.type === 'ArrayPattern') for (const element of pattern.elements) patternNames(element, into)
  else if (pattern.type === 'ObjectPattern') for (const property of pattern.properties) patternNames(property.type === 'RestElement' ? property : property.value, into)
}

/** The names a function's own code declares with `var`, and those of the functions declared in a block of it. */
function declaredBelow (node: Node, vars: string[], inBlocks: string[]): void {
  if (node.type === 'FunctionDeclaration') inBlocks.push(node.id.name)
  if (isFunction(node)) return
  if (node.type === 'VariableDeclaration' && node.kind === 'var') for (const declaration of node.declarations) patternNames(declaration.id, vars)
  for (const child of childrenOf(node)) declaredBelow(child, vars, inBlocks)
}

/** The function a statement declares, through its labels. */
function declaredBy (statement: Node): string | undefined {
  while (statement.type === 'LabeledStatement') statement = statement.body
  return statement.type === 'FunctionDeclaration' ? statement.id.name : undefined
}

/**
 * Whether the functions `body` declares would mean something else in a block. A name declared twice is an error there.
 * In sloppy code a function of the body also takes its parameter's place, one of an inner block replaces it, and a
 * direct `eval` can declare it again; none of the three reaches a function of a block.
 */
function clashes (node: Node, strict: boolean, evals: boolean): boolean {
  const functions = (node.body.body as Node[]).map(declaredBy).filter((name) => name !== undefined)
  if (functions.length === 0) return false
  const vars: string[] = []
  const inBlocks: string[] = []
  for (const statement of node.body.body as Node[]) if (declaredBy(statement) === undefined) declaredBelow(statement, vars, inBlocks)
  if (new Set(functions).size !== functions.length || functions.some((name) => vars.includes(name))) return true
  if (strict) return false
  const parameters: string[] = []
  for (const parameter of node.params) patternNames(parameter, parameters)
  return evals || functions.some((name) => inBlocks.includes(name) || parameters.includes(name))
}

/** What cannot be a thenable. */
const PLAIN = new Set(['Literal', 'TemplateLiteral', 'ArrayExpression', 'UnaryExpression', 'BinaryExpression', 'UpdateExpression', 'ArrowFunctionExpression', 'AwaitExpression'])

/** The specifiers of an `import()` that run no code of the app. */
const STILL = new Set(['Literal', 'Identifier', 'ThisExpression', 'MetaProperty'])

const directivesEnd = (body: Node[], from: number): number => {
  let end = from
  for (const statement of body) {
    if (statement.type === 'ExpressionStatement' && statement.directive !== undefined) end = statement.end
    else break
  }
  return end
}

const isStrict = (body: Node[]): boolean => body.some((statement) => statement.type === 'ExpressionStatement' && statement.directive === 'use strict')

/** A function or a class with no name of its own takes the name of what it is the default of, only while it stands there alone. */
const takesName = (node: Node): boolean => node.type === 'ArrowFunctionExpression' || ((node.type === 'FunctionExpression' || node.type === 'ClassExpression') && node.id === null)

/** `code` with the calls added, or undefined where there is nothing to add. Throws what the parser throws. */
export function transform (code: string, parse: Parse, notes?: Notes): Carried | undefined {
  if (!mayCarry(code) || code.includes('$os$')) return undefined
  const options: Options = { ecmaVersion: 'latest', allowHashBang: true, allowReturnOutsideFunction: true }
  let ast: Node
  try {
    ast = parse(code, { ...options, sourceType: 'module' }) as unknown as Node
  } catch {
    ast = parse(code, { ...options, sourceType: 'script' }) as unknown as Node
  }
  /** At one position closers go before openers, an inner closer (pushed after its outer one) first. */
  const at: Array<{ pos: number, text: string, side: number, order: number, end?: boolean }> = []
  const open = (pos: number, text: string): void => { at.push({ pos, text, side: 1, order: at.length }) }
  const close = (pos: number, text: string): void => { at.push({ pos, text, side: 0, order: -at.length }) }
  /** The `;` of a statement that has none, kept only where a call now ends it. */
  const ended = (node: Node): void => { if (code[node.end - 1] !== ';') at.push({ pos: node.end, text: ';', side: 0, order: -at.length, end: true }) }
  const loops = new Set<Node>()
  /** The declarations in the head of a loop, which are no statement. */
  const heads = new Set<Node>()
  // A script that reads as a module is taken to be sloppy: nothing in it says which it is.
  let strict = isStrict(ast.body) || ast.body.some((statement: Node) => /^(?:Import|Export)/.test(statement.type))
  /** How many `with` statements are around, and how many statements that run code of the app after a `return` in them. */
  let withs = 0
  let unwinds = 0
  let disposers = 0

  const walkChildren = (node: Node, fn: Scope): void => { for (const child of childrenOf(node)) walk(child, fn) }

  function walkFunction (node: Node): void {
    const outer = { strict, unwinds }
    const block = node.body.type === 'BlockStatement'
    strict ||= block && isStrict(node.body.body)
    unwinds = 0
    if (node.async === true) walkAsync(node, block)
    else walkChildren(node, { state: false })
    ;({ strict, unwinds } = outer)
  }

  function walkAsync (node: Node, block: boolean): void {
    const found = scan(node.body, {})
    const waits = found.waits === true || node.generator === true
    // An empty body has nothing to carry, and its start and its end are one position.
    const empty = block && node.body.body.every((statement: Node) => statement.directive !== undefined)
    const unsafe = found.using === true
      ? AWAIT_USING
      : found.with === true || withs > 0 ? IN_WITH : block && clashes(node, strict, found.evals === true) ? CLASHING : undefined
    if (unsafe !== undefined && waits && !empty) notes?.left.push({ position: node.start, why: unsafe })
    const state = waits && unsafe === undefined && !empty
    const inner: Scope = { state, async: true, generator: node.generator === true, returns: unsafe === undefined }
    for (const param of node.params) walk(param, { state: false })
    if (block) {
      if (state) {
        const from = directivesEnd(node.body.body, node.body.start + 1)
        open(from, (from > node.body.start + 1 ? ';' : '') + 'const $os$=$oc$.n();try{')
        close(node.body.end - 1, '}catch($oe$){throw $oc$.k($oe$,$os$)}finally{$oc$.e($os$)}')
      }
      walk(node.body, inner)
      return
    }
    // The `=>`, found by skipping blanks, comments and `(` up to the body.
    let arrow = node.params.length > 0 ? node.params[node.params.length - 1].end : node.start
    for (arrow = code.indexOf('=>', arrow); ; arrow = code.indexOf('=>', arrow + 2)) {
      if (arrow === -1) throw new Error('no arrow')
      let i = skip(code, arrow + 2)
      while (i < node.body.start && code[i] === '(') i = skip(code, i + 1)
      if (i === node.body.start) break
    }
    // The body may start on the next line, where a bare `return` would have ended.
    const before = PLAIN.has(node.body.type) ? '(' : '$oc$.t('
    if (state) {
      open(arrow + 2, `{const $os$=$oc$.n();try{return ${before}`)
      close(node.end, ')}catch($oe$){throw $oc$.k($oe$,$os$)}finally{$oc$.e($os$)}}')
    } else if (before !== '(' && inner.returns === true) {
      open(arrow + 2, before)
      close(node.end, ')')
    }
    walk(node.body, inner)
  }

  /** `pattern`, whose code runs before the first statement of its block: each part of it that calls into the app resumes the run first. */
  function resumeIn (pattern: Node | null): void {
    const resuming = (node: Node): void => {
      open(node.start, '($oc$.c($os$),')
      close(node.end, ')')
    }
    if (pattern === null) return
    if (pattern.type === 'AssignmentPattern') {
      if (!takesName(pattern.right)) resuming(pattern.right)
      else if (pattern.right.type === 'ClassExpression') {
        // It runs its heritage, then its computed keys, then its static parts.
        const { superClass, body } = pattern.right
        if (superClass !== null) resuming(superClass)
        for (const member of body.body) if (member.computed === true) resuming(member.key)
        if (body.body.some((member: Node) => member.type === 'StaticBlock' || member.static === true)) open(body.start + 1, 'static{$oc$.c($os$)}')
      }
      resumeIn(pattern.left)
    } else if (pattern.type === 'RestElement') resumeIn(pattern.argument)
    else if (pattern.type === 'ArrayPattern') for (const element of pattern.elements) resumeIn(element)
    else if (pattern.type === 'ObjectPattern') {
      for (const property of pattern.properties) {
        if (property.computed === true) resuming(property.key)
        resumeIn(property.type === 'RestElement' ? property : property.value)
      }
    } else if (pattern.type === 'MemberExpression') {
      if (pattern.object.type !== 'Super') resuming(pattern.object)
      else if (pattern.computed === true) resuming(pattern.property)
    }
  }

  /** `call` around an expression: one argument, so two expressions get parentheses of their own. */
  function around (node: Node, before: string, after: string): void {
    const many = node.type === 'SequenceExpression'
    open(node.start, before + (many ? '(' : ''))
    close(node.end, (many ? ')' : '') + after)
  }

  /**
   * Suspends in the last expression `node` runs, and answers false where it runs none. A string built of parts and a
   * choice of two keep their shape: a bundler reads both to know which files an `import()` may load.
   */
  function suspendIn (node: Node): boolean {
    if (STILL.has(node.type)) return false
    if (node.type === 'TemplateLiteral') return (node.expressions as Node[]).toReversed().some(suspendIn)
    if (node.type === 'BinaryExpression' && node.operator === '+') return suspendIn(node.right) || suspendIn(node.left)
    if (node.type === 'ConditionalExpression') {
      const [one, other] = [suspendIn(node.consequent), suspendIn(node.alternate)]
      if (one === other) return one || suspendIn(node.test)
      around(node.test, '$oc$.s(', ',$os$)')
      return true
    }
    around(node, '$oc$.s(', ',$os$)')
    return true
  }

  function walk (node: Node, fn: Scope): void {
    switch (node.type) {
      case 'FunctionDeclaration': case 'FunctionExpression': case 'ArrowFunctionExpression':
        walkFunction(node)
        return
      case 'ClassDeclaration': case 'ClassExpression': {
        const outer = strict
        strict = true
        walkChildren(node, fn)
        strict = outer
        return
      }
      case 'WithStatement':
        walk(node.object, fn)
        withs++
        walk(node.body, fn)
        withs--
        return
      case 'PropertyDefinition': case 'StaticBlock': {
        if (node.computed === true) walk(node.key, fn)
        const inner = { state: false }
        if (node.type === 'StaticBlock') walkChildren(node, inner)
        else if (node.value !== null) {
          ended(node)
          walk(node.value, inner)
        }
        return
      }
      case 'ExpressionStatement': case 'ThrowStatement': case 'ExportDefaultDeclaration':
        ended(node)
        break
      case 'VariableDeclaration':
        if (heads.has(node)) break
        if (node.kind === 'using' && fn.state) {
          // The last resource of a block is the first one disposed of: this one resumes the run for the others.
          close(node.end, `${code[node.end - 1] === ';' ? '' : ';'}using $ou${disposers++}$=$oc$.u($os$);`)
        } else ended(node)
        break
      case 'ForStatement':
        heads.add(node.init)
        break
      case 'ForInStatement':
        heads.add(node.left)
        break
      case 'AwaitExpression':
        if (fn.state && node.argument.type === 'ImportExpression') {
          // The import() stays the await's own operand, which is how esbuild knows a try may answer for a package that
          // is not installed. Where its operands run no code, the suspension is told of in the callee, which runs first.
          const { source, options: given } = node.argument
          const inside = given !== null && given !== undefined && (given.type !== 'ObjectExpression' || waitsIn(given, fn))
            ? (around(given, '$oc$.s(', ',$os$)'), true)
            : suspendIn(source)
          open(node.start, inside ? '$oc$.r(' : "$oc$[($oc$.a(0,$os$),'r')](")
          close(node.end, ',$os$)')
        } else if (fn.state) {
          open(node.start, '$oc$.r(')
          open(node.start + 5, ' $oc$.a(')
          close(node.end, ',$os$),$os$)')
        }
        break
      case 'YieldExpression':
        if (fn.state) {
          const delegate = node.delegate === true
          const after = delegate ? skip(code, node.start + 5) + 1 : node.start + 5
          open(node.start, delegate ? '$oc$.r(' : '$oc$.y(')
          // A bare `yield` ends where its argument would start, and what closes the calls around it goes there too.
          if (node.argument === null) close(after, ' $oc$.a(void 0,$os$,1),$os$)')
          else {
            open(after, delegate ? ' $oc$.f(' : ' $oc$.a(')
            close(node.end, ',$os$,1),$os$)')
          }
        }
        break
      case 'ReturnStatement':
        ended(node)
        if (node.argument !== null && fn.async === true && fn.returns === true && (fn.generator === true ? fn.state : !PLAIN.has(node.argument.type))) {
          const end = closers(code, node.argument.end, node.end)
          const many = node.argument.type === 'SequenceExpression' // `return a, b`: one argument, not two.
          open(node.start + 6, (fn.generator === true ? ' $oc$.a(' : ' $oc$.t(') + (many ? '(' : ''))
          close(end, (many ? ')' : '') + (fn.generator === true ? ',$os$)' : unwinds > 0 ? ',1)' : ')'))
        }
        break
      case 'NewExpression':
        if (withs === 0 && node.callee.type === 'Identifier' && node.callee.name === 'Promise' && node.arguments.length === 1 && node.arguments[0].type !== 'SpreadElement') {
          around(node.arguments[0], '$oc$.x(', ',Promise)')
        }
        break
      case 'CatchClause':
        if (fn.state) resumeIn(node.param)
        break
      case 'TryStatement':
        if (fn.state) {
          if (node.handler !== null) open(node.handler.body.start + 1, '$oc$.c($os$);')
          if (node.finalizer !== null) open(node.finalizer.start + 1, '$oc$.c($os$);')
        }
        if (node.finalizer !== null) {
          unwinds++
          walk(node.block, fn)
          if (node.handler !== null) walk(node.handler, fn)
          unwinds--
          walk(node.finalizer, fn)
          return
        }
        break
      case 'BlockStatement':
        if (node.body.some((statement: Node) => statement.type === 'VariableDeclaration' && statement.kind === 'using')) {
          unwinds++
          walkChildren(node, fn)
          unwinds--
          return
        }
        break
      case 'LabeledStatement': case 'ForOfStatement': {
        let loop = node
        while (loop.type === 'LabeledStatement') loop = loop.body
        if (loop.type === 'ForOfStatement') {
          heads.add(loop.left)
          if (fn.state && !loops.has(loop)) {
            loops.add(loop)
            if (loop.await === true) walkForAwait(node, loop)
            else if (waitsIn(loop.body, fn)) {
              // The iterator's return() runs as the loop is left, before any catch of the function.
              const braced = loop.body.type === 'BlockStatement'
              open(braced ? loop.body.start + 1 : loop.body.start, braced ? 'try{' : '{try{')
              close(braced ? loop.body.end - 1 : loop.body.end, `}finally{$oc$.c($os$)}${braced ? '' : '}'}`)
            }
          }
        }
        if (node.type === 'ForOfStatement') {
          unwinds++
          walkChildren(node, fn)
          unwinds--
          return
        }
        break
      }
    }
    walkChildren(node, fn)
  }

  /** `node` is the loop, or the first of its labels. */
  function walkForAwait (node: Node, loop: Node): void {
    // `continue outer` leaves without reaching what follows the loop, so the end is a finally.
    open(node.start, 'try{')
    close(node.end, '}finally{$oc$.c($os$)}')
    const of = skip(code, closers(code, loop.left.end, loop.right.start))
    open(of + 2, ' $oc$.f(')
    close(closers(code, loop.right.end, loop.body.start, 1), ',$os$)')
    resumeIn(loop.left.type === 'VariableDeclaration' ? loop.left.declarations[0].id : loop.left)
    if (loop.body.type === 'BlockStatement') open(loop.body.start + 1, '$oc$.c($os$);')
    else {
      open(loop.body.start, '{$oc$.c($os$);')
      close(loop.body.end, '}')
    }
  }

  const top: Found = {}
  for (const statement of ast.body) scan(statement, top)
  const waits = ast.sourceType === 'module' && top.waits === true
  if (waits && top.using === true) notes?.left.push({ position: ast.body[0].start, why: AWAIT_USING })
  const module = waits && top.using !== true
  if (module) {
    open(directivesEnd(ast.body, ast.body[0].start), ';const $os$=$oc$.n();')
    close(ast.body[ast.body.length - 1].end, ';$oc$.e($os$);')
  }
  for (const statement of ast.body) walk(statement, { state: module })
  at.sort((a, b) => a.pos - b.pos || a.side - b.side || a.order - b.order)
  // What sorts before a statement's end at its position is what was put there inside the statement.
  const kept = at.filter(({ pos, end }, i) => end !== true || (at[i - 1]?.pos === pos && at[i - 1]!.side === 0))
  if (kept.length === 0) return undefined
  const insertions = kept.map(({ pos, text }): Insertion => [pos, text])
  return { code: insert(code, insertions), insertions }
}

/** `text` with the insertions made: also how the calls go into TypeScript whose blanked form was the text parsed. */
export function insert (text: string, insertions: readonly Insertion[]): string {
  const parts: string[] = []
  let from = 0
  for (const [pos, added] of insertions) {
    parts.push(text.slice(from, pos), added)
    from = pos
  }
  parts.push(text.slice(from))
  return parts.join('')
}

// ---- source maps

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function encode (value: number): string {
  let rest = value < 0 ? (-value << 1) | 1 : value << 1
  let out = ''
  do {
    let digit = rest & 31
    rest >>>= 5
    if (rest > 0) digit |= 32
    out += BASE64[digit]
  } while (rest > 0)
  return out
}

/** A segment's first field, the generated column, and the text after it. */
function column (segment: string): [number, string] {
  let i = 0
  let shift = 0
  let value = 0
  let digit: number
  do {
    digit = BASE64.indexOf(segment[i++]!)
    value |= (digit & 31) << shift
    shift += 5
  } while ((digit & 32) !== 0)
  return [(value & 1) !== 0 ? -(value >>> 1) : value >>> 1, segment.slice(i)]
}

/** Where each line of `text` starts. */
function lineStarts (text: string): number[] {
  const starts = [0]
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) starts.push(i + 1)
  return starts
}

/** The insertions of each line, as columns of the text they went into. */
function byLine (text: string, insertions: readonly Insertion[]): Array<Array<[number, number]>> {
  const starts = lineStarts(text)
  const lines: Array<Array<[number, number]>> = starts.map(() => [])
  let line = 0
  for (const [pos, added] of insertions) {
    while (line + 1 < starts.length && starts[line + 1]! <= pos) line++
    lines[line]!.push([pos - starts[line]!, added.length])
  }
  return lines
}

/** `mappings` of a map whose generated text had `insertions` made into it: every column moves right by what went in before it on its line. */
export function shiftMappings (mappings: string, text: string, insertions: readonly Insertion[]): string {
  const lines = byLine(text, insertions)
  return mappings.split(';').map((line, n) => {
    const here = lines[n] ?? []
    if (here.length === 0 || line === '') return line
    let old = 0
    let made = 0
    let j = 0
    let moved = 0
    return line.split(',').map((segment) => {
      const [delta, rest] = column(segment)
      old += delta
      while (j < here.length && here[j]![0] <= old) moved += here[j++]![1]
      const out = encode(old + moved - made) + rest
      made = old + moved
      return out
    }).join(',')
  }).join(';')
}

/**
 * The mappings of a map from the transformed text to `text` itself: a segment at every word and mark, since a bundler
 * that reads this map places a name by the segment before it.
 */
export function ownMappings (text: string, insertions: readonly Insertion[]): string {
  const lines = byLine(text, insertions)
  const sources = text.split('\n')
  let sourceLine = 0
  let sourceColumn = 0
  return lines.map((here, n) => {
    let generated = 0
    let added = 0
    let next = 0
    const out: string[] = []
    for (const token of sources[n]!.matchAll(/[\p{ID_Continue}$]+|\S/gu)) {
      const at = token.index
      while (next < here.length && here[next]![0] <= at) added += here[next++]![1]
      const mapped = at + added
      out.push(`${encode(mapped - generated)}A${encode(n - sourceLine)}${encode(at - sourceColumn)}`)
      generated = mapped
      sourceLine = n
      sourceColumn = at
    }
    return out.join(',')
  }).join(';')
}
