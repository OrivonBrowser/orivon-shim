// A PAC script, run by walking its tree: it reaches the PAC functions it is handed, plain values of its own and
// nothing of the page. Whoever answers for a script is not the app, so it is never evaluated in the page. It reads the
// part of JavaScript such scripts are written in, and says so of anything else.

import { Parser } from 'acorn'
import { Endless, MAX_LENGTH, MAX_PATTERN_INPUT, MAX_TEXT, measure, sized, textLength, tooBig } from './pac-limits.js'

/** One node of acorn's tree, read by its `type`. */
type Node = any

/** More than any script needs to route one address: past it, a script that does not end fails the request. */
const MAX_STEPS = 2_000_000
type Callable = (...args: any[]) => unknown

interface Scope { readonly names: Map<string, unknown>, readonly parent: Scope | undefined }

class Returned { constructor (readonly value: unknown) {} }
class Broke { constructor (readonly loop: 'break' | 'continue', readonly label: string | undefined) {} }
const unsupported = (what: string): Error => new Error(`the PAC script uses ${what}, which is not run here`)

const record = (from: object = {}): Record<string, unknown> => Object.assign(Object.create(null) as Record<string, unknown>, from)

/** An object of the script's own: it inherits from others of its own at most, and every object of the page from `Object`. */
const isOwn = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !(value instanceof Object)

/** What a function of the script, or a standard one, holds beside its call: `prototype`, `Object.keys`. */
const members = new WeakMap<object, Record<string, unknown>>()

const withMembers = (made: Callable, held: Record<string, unknown>): Callable => {
  members.set(made, held)
  return made
}

const STRING_METHODS = new Set(['at', 'charAt', 'charCodeAt', 'concat', 'endsWith', 'includes', 'indexOf', 'lastIndexOf', 'localeCompare', 'match', 'replace', 'replaceAll', 'search', 'slice', 'split', 'startsWith', 'substr', 'substring', 'toLocaleLowerCase', 'toLocaleUpperCase', 'toLowerCase', 'toString', 'toUpperCase', 'trim', 'trimEnd', 'trimStart', 'valueOf'])
const ARRAY_METHODS = new Set(['concat', 'every', 'filter', 'find', 'findIndex', 'forEach', 'includes', 'indexOf', 'join', 'lastIndexOf', 'map', 'pop', 'push', 'reduce', 'reverse', 'shift', 'slice', 'some', 'sort', 'splice', 'toString', 'unshift'])
const REGEXP_METHODS = new Set(['exec', 'test', 'toString'])
const DATE_METHOD = /^(get(UTC)?(Date|Day|FullYear|Hours|Minutes|Month|Seconds)|getTime|getTimezoneOffset|toString|valueOf)$/

/** What `new` makes, and a plain call of the same name. */
const CONSTRUCTORS: Record<string, (args: any[]) => unknown> = {
  Array: (args) => args.length === 1 && typeof args[0] === 'number' ? new Array(Math.min(args[0], MAX_LENGTH)) : [...args],
  Object: (args) => args[0] ?? record(),
  RegExp: (args) => new RegExp(args[0] as string, args[1] as string | undefined),
  Date: (args) => args.length === 0 ? new Date() : new Date(...args as [number, number]),
  Error: (args) => record({ name: 'Error', message: String(args[0] ?? '') })
}

/** The standard functions `new` takes, by what each makes. */
const builders = new WeakMap<object, (args: any[]) => unknown>()

/** The names every script has beside the PAC functions: values and functions that reach nothing. */
function standard (): Record<string, unknown> {
  const math: Record<string, unknown> = { PI: Math.PI }
  for (const name of ['abs', 'ceil', 'floor', 'max', 'min', 'pow', 'random', 'round', 'sqrt', 'trunc']) math[name] = (...args: number[]) => (Math as unknown as Record<string, Callable>)[name]!(...args)
  const hasOwnProperty = function (this: unknown, key: unknown): boolean { return holds(this, String(key)) }
  const held: Record<string, Record<string, unknown>> = {
    Array: { isArray: (value: unknown) => Array.isArray(value) },
    Object: {
      keys: (value: unknown) => Object.keys(value as object),
      create: (from: unknown) => {
        if (from !== null && !isOwn(from)) throw unsupported('Object.create of such a value')
        return Object.create(from) as unknown
      },
      hasOwnProperty,
      prototype: record({ hasOwnProperty })
    }
  }
  const made: Record<string, unknown> = {}
  for (const [name, build] of Object.entries(CONSTRUCTORS)) {
    const call = withMembers((...args) => build(args), record(held[name]))
    builders.set(call, build)
    made[name] = call
  }
  return {
    ...made,
    undefined,
    NaN,
    Infinity,
    Math: record(math),
    String: withMembers((value: unknown = '') => String(sized(value)), record({ fromCharCode: (...codes: number[]) => String.fromCharCode(...codes) })),
    Number: (value: unknown = 0) => Number(value),
    Boolean: (value: unknown) => Boolean(value),
    parseInt: (text: unknown, radix?: number) => parseInt(String(text), radix),
    parseFloat: (text: unknown) => parseFloat(String(text)),
    isNaN: (value: unknown) => isNaN(Number(value)),
    isFinite: (value: unknown) => isFinite(Number(value)),
    encodeURIComponent: (text: unknown) => encodeURIComponent(String(text)),
    decodeURIComponent: (text: unknown) => decodeURIComponent(String(text))
  }
}

const isIndex = (key: string): boolean => /^(0|[1-9]\d*)$/.test(key)

/** A property of a value: only what the value holds itself, never anything inherited from the page's own objects. */
function read (object: unknown, key: string): unknown {
  if (object === null || object === undefined) throw new TypeError(`cannot read ${key} of ${String(object)}`)
  if (typeof object === 'string' || Array.isArray(object)) return key === 'length' || isIndex(key) ? (object as unknown as Record<string, unknown>)[key] : undefined
  if (object instanceof RegExp) return key === 'source' || key === 'flags' || key === 'lastIndex' || key === 'global' ? object[key] : undefined
  if (typeof object === 'function') return members.get(object)?.[key]
  return isOwn(object) ? object[key] : undefined
}

/** `object.hasOwnProperty(key)`. */
function holds (object: unknown, key: string): boolean {
  if (typeof object === 'string' || Array.isArray(object)) return key === 'length' || (isIndex(key) && Number(key) < object.length && read(object, key) !== undefined)
  const held = typeof object === 'function' ? members.get(object) : object
  return isOwn(held) && Object.hasOwn(held, key)
}

function write (object: unknown, key: string, value: unknown): void {
  if (Array.isArray(object) && (key === 'length' || isIndex(key)) && Number(key === 'length' ? value : key) <= MAX_LENGTH) (object as unknown as Record<string, unknown>)[key] = value
  else if (isOwn(object)) {
    if (key !== '__proto__') object[key] = value
    // Its own objects only: one of the page is never made reachable.
    else if (value === null || isOwn(value)) Object.setPrototypeOf(object, value)
  } else if (typeof object === 'function' && members.has(object)) members.get(object)![key] = value
  else throw unsupported(`an assignment to ${key} of ${typeof object}`)
}

/** `object.key(...args)`: the methods of each kind of value by name, or a function the script put there. */
function invoke (object: unknown, key: string, args: unknown[]): unknown {
  const method = (prototype: object): unknown => (prototype as Record<string, Callable>)[key]!.apply(object, args)
  const measured = (prototype: object): unknown => {
    measure(object as string | unknown[], key, args)
    if ((key === 'replace' || key === 'replaceAll') && typeof args[1] === 'function') {
      const replace = args[1] as Callable
      let built = 0
      args = [args[0], (...found: unknown[]) => {
        const text = String(sized(replace(...found)))
        if ((built += text.length) > MAX_TEXT) throw tooBig()
        return text
      }, ...args.slice(2)]
    }
    return sized(method(prototype))
  }
  if (typeof object === 'string' && STRING_METHODS.has(key)) return measured(String.prototype)
  if (Array.isArray(object) && ARRAY_METHODS.has(key)) return measured(Array.prototype)
  if (object instanceof RegExp && REGEXP_METHODS.has(key)) {
    if (textLength(args[0]) > MAX_PATTERN_INPUT) throw tooBig()
    return method(RegExp.prototype)
  }
  if (object instanceof Date && DATE_METHOD.test(key)) return method(Date.prototype)
  if ((typeof object === 'number' && (key === 'toString' || key === 'toFixed'))) return method(Number.prototype)
  if (typeof object === 'boolean' && key === 'toString') return method(Boolean.prototype)
  const held = read(object, key)
  if (typeof held === 'function') return (held as Callable).apply(object, args)
  if (key === 'hasOwnProperty' && held === undefined) return holds(object, String(args[0]))
  if (typeof object === 'function' && key === 'call') return (object as Callable).apply(args[0], args.slice(1))
  if (typeof object === 'function' && key === 'apply') return (object as Callable).apply(args[0], Array.isArray(args[1]) ? args[1] : [])
  throw new TypeError(`${key} is not a function`)
}

/** What `for (name in object)` goes through. */
function listed (object: unknown): string[] {
  if (!isOwn(object)) return typeof object === 'object' && object !== null ? Object.keys(object) : []
  const names: string[] = []
  for (const name in object) names.push(name)
  return names
}

function lookup (scope: Scope, name: string): Scope | undefined {
  for (let at: Scope | undefined = scope; at !== undefined; at = at.parent) if (at.names.has(name)) return at
  return undefined
}

function operate (operator: string, a: any, b: any): unknown {
  switch (operator) {
    case '+': {
      if (typeof a === 'object') sized(a)
      if (typeof b === 'object') sized(b)
      return sized(a + b)
    }
    case '-': return a - b
    case '*': return a * b
    case '/': return a / b
    case '%': return a % b
    case '**': return a ** b
    case '==': return a == b // eslint-disable-line eqeqeq
    case '!=': return a != b // eslint-disable-line eqeqeq
    case '===': return a === b
    case '!==': return a !== b
    case '<': return a < b
    case '<=': return a <= b
    case '>': return a > b
    case '>=': return a >= b
    case '&': return a & b
    case '|': return a | b
    case '^': return a ^ b
    case '<<': return a << b
    case '>>': return a >> b
    case '>>>': return a >>> b
    case 'in': return isOwn(b) ? String(a) in b : holds(b, String(a))
    case 'instanceof': {
      const from = typeof b === 'function' ? members.get(b)?.prototype : undefined
      if (isOwn(from)) return isOwn(a) && Object.prototype.isPrototypeOf.call(from, a)
      throw unsupported('instanceof of such a value')
    }
    default: throw unsupported(`the operator ${operator}`)
  }
}

/** A script read once, for every address it is asked about. */
export interface PacTree { readonly body: readonly unknown[] }

export const parsePac = (script: string): PacTree => Parser.parse(script, { ecmaVersion: 'latest', sourceType: 'script' }) as Node

/** Runs `script` and answers what its `FindProxyForURL(url, host)` answers, `functions` being the PAC functions. */
export function runPac (script: PacTree, functions: Record<string, unknown>, url: string, host: string): unknown {
  const program = script as Node
  let steps = 0
  const spend = (): void => { if (++steps > MAX_STEPS) throw new Endless('the PAC script does not end') }

  const child = (parent: Scope): Scope => ({ names: new Map(), parent })

  /** `var` and function declarations are there from the start of their function. */
  function hoist (statements: Node[], scope: Scope): void {
    const visit = (node: Node): void => {
      if (node === null || typeof node !== 'object') return
      if (Array.isArray(node)) { node.forEach(visit); return }
      if (node.type === 'VariableDeclaration' && node.kind === 'var') for (const { id } of node.declarations) if (!scope.names.has(id.name)) scope.names.set(id.name, undefined)
      if (/Function/.test(node.type ?? '')) return
      for (const inner of Object.values(node)) if (typeof inner === 'object') visit(inner)
    }
    visit(statements)
    for (const node of statements) if (node.type === 'FunctionDeclaration') scope.names.set(node.id.name, closure(node, scope))
  }

  function closure (node: Node, outer: Scope): Callable {
    const made = function (this: unknown, ...args: unknown[]): unknown {
      spend()
      const scope = child(outer)
      if (node.type === 'FunctionExpression' && node.id !== null) scope.names.set(node.id.name, made)
      if (node.type !== 'ArrowFunctionExpression') {
        // No name is spelled `this`, so it is kept among them.
        scope.names.set('this', this)
        scope.names.set('arguments', args)
      }
      node.params.forEach((param: Node, at: number) => {
        if (param.type !== 'Identifier') throw unsupported('a parameter that is no name')
        scope.names.set(param.name, args[at])
      })
      if (node.body.type !== 'BlockStatement') return evaluate(node.body, scope)
      hoist(node.body.body, scope)
      try {
        for (const statement of node.body.body) execute(statement, scope)
      } catch (signal) {
        if (signal instanceof Returned) return signal.value
        throw signal
      }
      return undefined
    }
    if (node.type === 'ArrowFunctionExpression') return made
    const prototype = record()
    // Not listed by `for (name in object)`, as nowhere in JavaScript.
    Object.defineProperty(prototype, 'constructor', { value: made, writable: true, enumerable: false, configurable: true })
    return withMembers(made, record({ prototype }))
  }

  /** `new made(...args)`. */
  function construct (made: unknown, args: unknown[]): unknown {
    const build = typeof made === 'function' ? builders.get(made) : undefined
    if (build !== undefined) return build(args)
    const held = typeof made === 'function' ? members.get(made) : undefined
    if (held === undefined || !('prototype' in held)) throw unsupported('new of what makes nothing')
    const object = isOwn(held.prototype) ? Object.create(held.prototype) as unknown : record()
    const answer = (made as Callable).apply(object, args)
    return (typeof answer === 'object' && answer !== null) || typeof answer === 'function' ? answer : object
  }

  /** Where an assignment or an update writes. */
  function place (node: Node, scope: Scope): { get: () => unknown, set: (value: unknown) => void } {
    if (node.type === 'Identifier') {
      let holder = lookup(scope, node.name)
      // A name nothing declares is the script's own global, as outside strict mode.
      if (holder === undefined) for (holder = scope; holder.parent?.parent !== undefined;) holder = holder.parent
      const names = holder.names
      return { get: () => names.get(node.name), set: (value) => { names.set(node.name, value) } }
    }
    if (node.type !== 'MemberExpression') throw unsupported('a destructuring assignment')
    const object = evaluate(node.object, scope)
    const key = node.computed === true ? String(evaluate(node.property, scope)) : node.property.name as string
    return { get: () => read(object, key), set: (value) => { write(object, key, value) } }
  }

  const list = (nodes: Node[], scope: Scope): unknown[] => nodes.map((node) => {
    if (node === null || node.type === 'SpreadElement') throw unsupported('a gap or a spread')
    return evaluate(node, scope)
  })

  function evaluate (node: Node, scope: Scope): any {
    spend()
    switch (node.type) {
      case 'Literal': return node.regex !== undefined ? new RegExp(node.regex.pattern, node.regex.flags) : node.value
      case 'TemplateLiteral': return node.quasis.reduce((text: string, quasi: Node, at: number) => sized(`${text}${quasi.value.cooked as string}${at < node.expressions.length ? String(sized(evaluate(node.expressions[at], scope))) : ''}`), '')
      case 'Identifier': {
        const holder = lookup(scope, node.name)
        if (holder === undefined) throw new ReferenceError(`${node.name as string} is not defined`)
        return holder.names.get(node.name)
      }
      case 'ArrayExpression': return list(node.elements, scope)
      case 'ObjectExpression': {
        const made = record()
        for (const property of node.properties) {
          if (property.type !== 'Property' || property.kind !== 'init') throw unsupported('a getter, a setter or a spread')
          const key = property.computed === true ? String(evaluate(property.key, scope)) : String(property.key.name ?? property.key.value)
          write(made, key, evaluate(property.value, scope))
        }
        return made
      }
      case 'FunctionExpression': case 'ArrowFunctionExpression': return closure(node, scope)
      case 'UnaryExpression': {
        if (node.operator === 'delete') {
          if (node.argument.type !== 'MemberExpression') throw unsupported('delete of a name')
          const object = evaluate(node.argument.object, scope)
          const key = node.argument.computed === true ? String(evaluate(node.argument.property, scope)) : node.argument.property.name as string
          if (isOwn(object)) delete object[key]
          return true
        }
        if (node.operator === 'typeof' && node.argument.type === 'Identifier' && lookup(scope, node.argument.name) === undefined) return 'undefined'
        const value = evaluate(node.argument, scope)
        switch (node.operator) {
          case '!': return !value
          case '-': return -value
          case '+': return +value
          case '~': return ~value
          case 'typeof': return typeof value
          default: return undefined
        }
      }
      case 'BinaryExpression': return operate(node.operator, evaluate(node.left, scope), evaluate(node.right, scope))
      case 'LogicalExpression': {
        const left = evaluate(node.left, scope)
        if (node.operator === '&&') return left !== false && Boolean(left) ? evaluate(node.right, scope) : left
        if (node.operator === '||') return Boolean(left) ? left : evaluate(node.right, scope)
        return left ?? evaluate(node.right, scope)
      }
      case 'ConditionalExpression': return evaluate(evaluate(node.test, scope) ? node.consequent : node.alternate, scope)
      case 'AssignmentExpression': {
        const at = place(node.left, scope)
        if (node.operator === '=') { const value = evaluate(node.right, scope); at.set(value); return value }
        const operator = node.operator.slice(0, -1) as string
        const before = at.get()
        if (operator === '||' || operator === '&&' || operator === '??') {
          const keeps = operator === '||' ? Boolean(before) : operator === '&&' ? !before : before !== null && before !== undefined
          if (keeps) return before
        }
        const value = operator === '||' || operator === '&&' || operator === '??' ? evaluate(node.right, scope) : operate(operator, before, evaluate(node.right, scope))
        at.set(value)
        return value
      }
      case 'UpdateExpression': {
        const at = place(node.argument, scope)
        const before = Number(at.get())
        const after = before + (node.operator === '++' ? 1 : -1)
        at.set(after)
        return node.prefix === true ? after : before
      }
      case 'SequenceExpression': return list(node.expressions, scope).at(-1)
      case 'MemberExpression': {
        const object = evaluate(node.object, scope)
        if (node.optional === true && (object === null || object === undefined)) return undefined
        return read(object, node.computed === true ? String(evaluate(node.property, scope)) : node.property.name)
      }
      case 'ChainExpression': return evaluate(node.expression, scope)
      case 'CallExpression': {
        if (node.callee.type === 'MemberExpression') {
          const object = evaluate(node.callee.object, scope)
          const key = node.callee.computed === true ? String(evaluate(node.callee.property, scope)) : node.callee.property.name as string
          return invoke(object, key, list(node.arguments, scope))
        }
        const callee = evaluate(node.callee, scope)
        if (typeof callee !== 'function') throw new TypeError(`${String(node.callee.name ?? 'the value')} is not a function`)
        return (callee as Callable)(...list(node.arguments, scope))
      }
      case 'NewExpression': {
        const made = evaluate(node.callee, scope)
        return construct(made, list(node.arguments, scope))
      }
      case 'ThisExpression': return lookup(scope, 'this')?.names.get('this')
      default: throw unsupported(node.type)
    }
  }

  /** A loop's body once: whether the loop goes on. */
  function turn (body: Node, scope: Scope, label: string | undefined): boolean {
    spend()
    try {
      execute(body, scope)
    } catch (signal) {
      if (signal instanceof Broke && (signal.label === undefined || signal.label === label)) return signal.loop === 'continue'
      throw signal
    }
    return true
  }

  /** `label` is the loop's own, which a jump from a loop inside it may name. */
  function execute (node: Node, scope: Scope, label?: string): void {
    spend()
    switch (node.type) {
      case 'EmptyStatement': case 'FunctionDeclaration': return
      case 'ExpressionStatement': evaluate(node.expression, scope); return
      case 'VariableDeclaration':
        for (const { id, init } of node.declarations) {
          if (id.type !== 'Identifier') throw unsupported('a destructuring declaration')
          if (node.kind !== 'var') scope.names.set(id.name, init === null ? undefined : evaluate(init, scope))
          else if (init !== null) place(id, scope).set(evaluate(init, scope))
        }
        return
      case 'BlockStatement': {
        const inner = child(scope)
        for (const statement of node.body) {
          if (statement.type === 'FunctionDeclaration') inner.names.set(statement.id.name, closure(statement, inner))
        }
        for (const statement of node.body) execute(statement, inner)
        return
      }
      case 'IfStatement':
        if (evaluate(node.test, scope)) execute(node.consequent, scope)
        else if (node.alternate !== null) execute(node.alternate, scope)
        return
      case 'ReturnStatement': throw new Returned(node.argument === null ? undefined : evaluate(node.argument, scope))
      case 'BreakStatement': case 'ContinueStatement':
        throw new Broke(node.type === 'BreakStatement' ? 'break' : 'continue', node.label?.name)
      case 'LabeledStatement':
        try {
          execute(node.body, scope, node.label.name)
        } catch (signal) {
          if (!(signal instanceof Broke) || signal.label !== node.label.name) throw signal
        }
        return
      case 'ForStatement': {
        const inner = child(scope)
        if (node.init !== null) { if (node.init.type === 'VariableDeclaration') execute(node.init, inner); else evaluate(node.init, inner) }
        while (node.test === null || Boolean(evaluate(node.test, inner))) {
          if (!turn(node.body, inner, label)) return
          if (node.update !== null) evaluate(node.update, inner)
        }
        return
      }
      case 'WhileStatement': while (evaluate(node.test, scope)) { if (!turn(node.body, scope, label)) return } return
      case 'DoWhileStatement': do { if (!turn(node.body, scope, label)) return } while (evaluate(node.test, scope)) return
      case 'ForInStatement': case 'ForOfStatement': {
        const source = evaluate(node.right, scope)
        const inner = child(scope)
        const target = node.left.type === 'VariableDeclaration' ? node.left.declarations[0].id : node.left
        if (node.left.type === 'VariableDeclaration' && node.left.kind !== 'var') inner.names.set(target.name, undefined)
        const items: unknown[] = node.type === 'ForInStatement'
          ? listed(source)
          : Array.isArray(source) || typeof source === 'string' ? [...source] : []
        for (const item of items) {
          place(target, inner).set(item)
          if (!turn(node.body, inner, label)) return
        }
        return
      }
      case 'SwitchStatement': {
        const value = evaluate(node.discriminant, scope)
        const inner = child(scope)
        let from = node.cases.findIndex((one: Node) => one.test !== null && evaluate(one.test, inner) === value)
        if (from === -1) from = node.cases.findIndex((one: Node) => one.test === null)
        if (from === -1) return
        try {
          for (const one of node.cases.slice(from)) for (const statement of one.consequent) execute(statement, inner)
        } catch (signal) {
          if (!(signal instanceof Broke) || signal.loop !== 'break' || signal.label !== undefined) throw signal
        }
        return
      }
      case 'ThrowStatement': throw evaluate(node.argument, scope) // eslint-disable-line no-throw-literal
      case 'TryStatement':
        try {
          execute(node.block, scope)
        } catch (error) {
          if (node.handler === null || error instanceof Returned || error instanceof Broke || error instanceof Endless) throw error
          const inner = child(scope)
          // The page's own error objects are handed on as their words.
          if (node.handler.param !== null) inner.names.set(node.handler.param.name, error instanceof Error ? record({ name: error.name, message: error.message }) : error)
          execute(node.handler.body, inner)
        } finally {
          if (node.finalizer !== null) execute(node.finalizer, scope)
        }
        return
      default: throw unsupported(node.type)
    }
  }

  // The functions handed in and the standard ones are one scope, the script's globals another inside it.
  const outer: Scope = { names: new Map(Object.entries({ ...standard(), ...functions })), parent: undefined }
  const globals = child(outer)
  hoist(program.body, globals)
  for (const statement of program.body) execute(statement, globals)
  const find = lookup(globals, 'FindProxyForURL')?.names.get('FindProxyForURL')
  if (typeof find !== 'function') throw new TypeError('the PAC script has no FindProxyForURL function')
  return (find as Callable)(url, host)
}
