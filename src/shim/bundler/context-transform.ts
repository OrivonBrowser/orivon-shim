// The build half of carrying context across `await`: an app's own JavaScript, rewritten to call `$oc$` (../async-context/carrier.ts)
// where an async function is suspended and resumed. No engine carries anything across a native `await`, so the code
// that awaits has to. It inserts text and nothing else, never a newline: no line moves, a source map only shifts
// columns, a native async function stays native, and no microtask is added or moved.
//
//   body of an async function that awaits   {const $os$=$oc$.n();try{ BODY }catch($oe$){throw $oc$.k($oe$,$os$)}finally{$oc$.e($os$)}}
//   await E                                 $oc$.r(await $oc$.a(E,$os$),$os$)
//   await import(E)                         $oc$[($oc$.a(0,$os$),'r')](await import(E),$os$)
//   catch {, finally {                      $oc$.c($os$); first
//   yield E, yield* E (async generator)     $oc$.y(yield $oc$.a(E,$os$),$os$), $oc$.r(yield* $oc$.f(E,$os$),$os$)
//   for await (x of E) B                    try{for await (x of $oc$.f(E,$os$)){$oc$.c($os$);B}}finally{$oc$.c($os$)}
//   return E (async function)               return $oc$.t(E)
//   new Promise(E)                          new Promise($oc$.x(E))
//   top-level await                         const $os$=$oc$.n(); ... $oc$.e($os$)
//
// `$os$` marks a file that has been through this. A function with `await using`, or one whose body declares a function
// under a name a `var` or another function declares too (which the added block would make a syntax error), is left as
// it is: it loses the store, and cannot leak one. This module imports nothing: it is handed a parser, so the plugin
// can load acorn from disk and code in a page can use the one it has.

import type { Node as AcornNode, Options, Program } from 'acorn'

type Parse = (code: string, options: Options) => Program

/** A position and the text inserted there. */
export type Insertion = readonly [number, string]

export interface Carried {
  readonly code: string
  /** In order of position. */
  readonly insertions: readonly Insertion[]
}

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

/** Whether a function's own code (not the functions inside it) suspends, and whether it holds an `await using`. */
function scan (node: Node, found: { waits?: boolean, using?: boolean }): void {
  if (isFunction(node)) return
  if (node.type === 'AwaitExpression' || node.type === 'YieldExpression' || (node.type === 'ForOfStatement' && node.await === true)) found.waits = true
  if (node.type === 'VariableDeclaration' && node.kind === 'await using') found.using = true
  for (const child of childrenOf(node)) scan(child, found)
}

function patternNames (pattern: Node | null, into: string[]): void {
  if (pattern === null) return
  if (pattern.type === 'Identifier') into.push(pattern.name)
  else if (pattern.type === 'RestElement') patternNames(pattern.argument, into)
  else if (pattern.type === 'AssignmentPattern') patternNames(pattern.left, into)
  else if (pattern.type === 'ArrayPattern') for (const element of pattern.elements) patternNames(element, into)
  else if (pattern.type === 'ObjectPattern') for (const property of pattern.properties) patternNames(property.type === 'RestElement' ? property : property.value, into)
}

function varNames (node: Node, into: string[]): void {
  if (isFunction(node)) return
  if (node.type === 'VariableDeclaration' && node.kind === 'var') for (const declaration of node.declarations) patternNames(declaration.id, into)
  for (const child of childrenOf(node)) varNames(child, into)
}

/** Whether putting `body`'s statements in a block would declare one name twice. */
function clashes (body: Node[]): boolean {
  const functions = body.filter((statement) => statement.type === 'FunctionDeclaration').map((statement) => statement.id.name as string)
  if (functions.length === 0) return false
  const vars: string[] = []
  for (const statement of body) varNames(statement, vars)
  return new Set(functions).size !== functions.length || functions.some((name) => vars.includes(name))
}

const PLAIN = new Set(['Literal', 'TemplateLiteral', 'ArrayExpression', 'UnaryExpression', 'BinaryExpression', 'UpdateExpression', 'ArrowFunctionExpression', 'AwaitExpression'])

const directivesEnd = (body: Node[], from: number): number => {
  let end = from
  for (const statement of body) {
    if (statement.type === 'ExpressionStatement' && statement.directive !== undefined) end = statement.end
    else break
  }
  return end
}

/** `code` with the calls added, or undefined where there is nothing to add. Throws what the parser throws. */
export function transform (code: string, parse: Parse): Carried | undefined {
  if (!mayCarry(code) || code.includes('$os$')) return undefined
  const options: Options = { ecmaVersion: 'latest', allowHashBang: true, allowReturnOutsideFunction: true }
  let ast: Node
  try {
    ast = parse(code, { ...options, sourceType: 'module' }) as unknown as Node
  } catch {
    ast = parse(code, { ...options, sourceType: 'script' }) as unknown as Node
  }
  /** At one position closers go before openers, an inner closer (pushed after its outer one) first. */
  const at: Array<{ pos: number, text: string, side: number, order: number }> = []
  const open = (pos: number, text: string): void => { at.push({ pos, text, side: 1, order: at.length }) }
  const close = (pos: number, text: string): void => { at.push({ pos, text, side: 0, order: -at.length }) }
  const loops = new Set<Node>()

  const walkChildren = (node: Node, fn: Scope): void => { for (const child of childrenOf(node)) walk(child, fn) }

  function walkFunction (node: Node): void {
    if (node.async !== true) {
      const inner = { state: false }
      walkChildren(node, inner)
      return
    }
    const found: { waits?: boolean, using?: boolean } = {}
    scan(node.body, found)
    const block = node.body.type === 'BlockStatement'
    // An empty body has nothing to carry, and its start and its end are one position.
    const empty = block && node.body.body.every((statement: Node) => statement.directive !== undefined)
    const unsafe = found.using === true || (block && clashes(node.body.body))
    const state = (found.waits === true || node.generator === true) && !unsafe && !empty
    const inner: Scope = { state, async: true, generator: node.generator === true, returns: !unsafe }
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
    const plain = PLAIN.has(node.body.type)
    const [before, after] = plain ? ['', ''] : ['$oc$.t(', ')']
    if (state) {
      open(arrow + 2, `{const $os$=$oc$.n();try{return ${before}`)
      close(node.end, `${after}}catch($oe$){throw $oc$.k($oe$,$os$)}finally{$oc$.e($os$)}}`)
    } else if (!plain && inner.returns === true) {
      open(arrow + 2, before)
      close(node.end, after)
    }
    walk(node.body, inner)
  }

  function walk (node: Node, fn: Scope): void {
    switch (node.type) {
      case 'FunctionDeclaration': case 'FunctionExpression': case 'ArrowFunctionExpression':
        walkFunction(node)
        return
      case 'PropertyDefinition': case 'StaticBlock': {
        if (node.computed === true) walk(node.key, fn)
        const inner = { state: false }
        if (node.type === 'StaticBlock') walkChildren(node, inner)
        else if (node.value !== null) walk(node.value, inner)
        return
      }
      case 'AwaitExpression':
        if (fn.state && node.argument.type === 'ImportExpression') {
          // The import() stays the await's own operand, which is how esbuild knows a try may answer for a package that
          // is not installed; the suspension is told of in the callee, which runs first.
          open(node.start, "$oc$[($oc$.a(0,$os$),'r')](")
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
          // A bare `yield` ends where its argument would start: what closes the call goes in with what opens it.
          if (node.argument === null) open(after, ' $oc$.a(void 0,$os$),$os$)')
          else {
            open(after, delegate ? ' $oc$.f(' : ' $oc$.a(')
            close(node.end, ',$os$),$os$)')
          }
        }
        break
      case 'ReturnStatement':
        if (node.argument !== null && fn.async === true && fn.returns === true && (fn.generator === true ? fn.state : !PLAIN.has(node.argument.type))) {
          const end = closers(code, node.argument.end, node.end)
          const many = node.argument.type === 'SequenceExpression' // `return a, b`: one argument, not two.
          open(node.start + 6, (fn.generator === true ? ' $oc$.a(' : ' $oc$.t(') + (many ? '(' : ''))
          close(end, (many ? ')' : '') + (fn.generator === true ? ',$os$)' : ')'))
        }
        break
      case 'NewExpression':
        if (node.callee.type === 'Identifier' && node.callee.name === 'Promise' && node.arguments.length === 1 && node.arguments[0].type !== 'SpreadElement') {
          open(node.arguments[0].start, '$oc$.x(')
          close(node.arguments[0].end, ')')
        }
        break
      case 'TryStatement':
        if (fn.state) {
          if (node.handler !== null) open(node.handler.body.start + 1, '$oc$.c($os$);')
          if (node.finalizer !== null) open(node.finalizer.start + 1, '$oc$.c($os$);')
        }
        break
      case 'LabeledStatement': case 'ForOfStatement': {
        let loop = node
        while (loop.type === 'LabeledStatement') loop = loop.body
        if (!fn.state || loop.type !== 'ForOfStatement' || loop.await !== true || loops.has(loop)) break
        loops.add(loop)
        // `continue outer` leaves without reaching what follows the loop, so the end is a finally.
        open(node.start, 'try{')
        close(node.end, '}finally{$oc$.c($os$)}')
        const of = skip(code, closers(code, loop.left.end, loop.right.start))
        open(of + 2, ' $oc$.f(')
        close(closers(code, loop.right.end, loop.body.start, 1), ',$os$)')
        if (loop.body.type === 'BlockStatement') open(loop.body.start + 1, '$oc$.c($os$);')
        else {
          open(loop.body.start, '{$oc$.c($os$);')
          close(loop.body.end, '}')
        }
        break
      }
    }
    walkChildren(node, fn)
  }

  const top: { waits?: boolean, using?: boolean } = {}
  for (const statement of ast.body) scan(statement, top)
  const module = ast.sourceType === 'module' && top.waits === true && top.using !== true
  if (module) {
    open(directivesEnd(ast.body, ast.body[0].start), ';const $os$=$oc$.n();')
    close(ast.body[ast.body.length - 1].end, ';$oc$.e($os$);')
  }
  for (const statement of ast.body) walk(statement, { state: module })
  if (at.length === 0) return undefined
  at.sort((a, b) => a.pos - b.pos || a.side - b.side || a.order - b.order)
  const insertions = at.map(({ pos, text }): Insertion => [pos, text])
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
