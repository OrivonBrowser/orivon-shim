// What `util.inspect` writes for the values an error message of this folder quotes (`The property 'options.family' is
// invalid. Received 'test'`): a primitive, a string with Node's quote rule, a function, an array, a plain object, an
// object with its own `nodejs.util.inspect.custom`. The shim's `util.inspect` is a package that runs no custom
// inspector and breaks lines elsewhere, so a message could not be worded as Node words it through it. Held to
// Node's own `util.inspect` by tests/inspect-value.test.ts for these shapes; anything else (a Map, an error, an array
// of more than six entries, a string with newlines past a line's width) reads the way `Object.prototype.toString` says.

export const kInspect = Symbol.for('nodejs.util.inspect.custom')

export interface InspectOptions {
  depth?: number | null
  [key: string]: unknown
}

export type Inspect = (value: unknown, options?: InspectOptions) => string

const BREAK_LENGTH = 80
const COMPACT = 3
const KEY = /^[a-zA-Z_][a-zA-Z_0-9]*$/
const ESCAPED = /[\x00-\x1f\x27\x5c\x7f-\x9f]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g
const ESCAPED_NO_QUOTE = /[\x00-\x1f\x5c\x7f-\x9f]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g
const NAMED_ESCAPES: Readonly<Record<number, string>> = { 8: '\\b', 9: '\\t', 10: '\\n', 12: '\\f', 13: '\\r', 39: "\\'", 92: '\\\\' }

/** A string as a literal, in single quotes unless it holds one and no double quote (then double, or back ticks). */
function quote (text: string): string {
  let mark = "'"
  let pattern = ESCAPED
  if (text.includes("'")) {
    if (!text.includes('"')) mark = '"'
    else if (!text.includes('`') && !text.includes('${')) mark = '`'
    if (mark !== "'") pattern = ESCAPED_NO_QUOTE
  }
  const escaped = text.replace(pattern, (char) => {
    const code = char.charCodeAt(0)
    if (code >= 0xd800 && code <= 0xdfff) return `\\u${code.toString(16)}`
    return NAMED_ESCAPES[code] ?? `\\x${code.toString(16).toUpperCase().padStart(2, '0')}`
  })
  return `${mark}${escaped}${mark}`
}

interface Context {
  readonly depth: number
  indentation: number
  currentDepth: number
}

function functionText (value: Function): string {
  const name = value.name
  if (/^class\b/.test(Function.prototype.toString.call(value))) {
    const parent = Object.getPrototypeOf(value) as { name?: string } | null
    const extended = typeof parent === 'function' && parent !== Function.prototype && parent.name !== undefined && parent.name !== '' ? ` extends ${parent.name}` : ''
    return `[class ${name === '' ? '(anonymous)' : name}${extended}]`
  }
  return name === '' ? '[Function (anonymous)]' : `[Function: ${name}]`
}

function primitiveText (value: unknown): string | undefined {
  if (typeof value === 'string') return quote(value)
  if (typeof value === 'number') return Object.is(value, -0) ? '-0' : String(value)
  if (typeof value === 'bigint') return `${String(value)}n`
  if (typeof value === 'symbol') return value.toString()
  if (value === undefined || value === null || typeof value === 'boolean') return String(value)
  return undefined
}

/** Node's `reduceToSingleString` for a list of entries: one line when it fits and nothing inside nests deeply, else one entry a line. */
function join (entries: string[], open: string, close: string, base: string, context: Context, level: number): string {
  if (context.currentDepth - level < COMPACT) {
    const start = entries.length + context.indentation + open.length + base.length + 10
    let total = entries.length + start
    let fits = total + entries.length <= BREAK_LENGTH
    for (let index = 0; fits && index < entries.length; index++) {
      total += entries[index]!.length
      if (total > BREAK_LENGTH) fits = false
    }
    if (fits) {
      const line = entries.join(', ')
      if (!line.includes('\n')) return `${base === '' ? '' : `${base} `}${open} ${line} ${close}`
    }
  }
  const indentation = `\n${' '.repeat(context.indentation)}`
  return `${base === '' ? '' : `${base} `}${open}${indentation}  ${entries.join(`,${indentation}  `)}${indentation}${close}`
}

function format (value: unknown, context: Context, level: number): string {
  const primitive = primitiveText(value)
  if (primitive !== undefined) return primitive
  if (typeof value === 'function') return functionText(value)
  const object = value as Record<string | symbol, unknown>
  const custom = object[kInspect]
  if (typeof custom === 'function') {
    const options: InspectOptions = { depth: context.depth }
    const shown: unknown = Reflect.apply(custom, object, [context.depth - level, options, inspectValue])
    if (shown !== object) {
      return typeof shown === 'string' ? shown.replaceAll('\n', `\n${' '.repeat(context.indentation)}`) : format(shown, context, level)
    }
  }
  const isArray = Array.isArray(object)
  const prototype = Object.getPrototypeOf(object) as { constructor?: { name?: string } } | null
  const name = prototype === null ? '[Object: null prototype]' : (prototype.constructor?.name ?? '')
  const base = isArray ? (name === 'Array' ? '' : `${name}(${String(object.length)})`) : (name === 'Object' ? '' : name)
  const tag = isArray ? 'Array' : (name === '' ? 'Object' : name)
  if (level > context.depth) return `[${tag}]`
  const keys = isArray ? [] : Object.keys(object)
  if (!isArray && Object.prototype.toString.call(object) !== '[object Object]') return Object.prototype.toString.call(object)
  context.currentDepth = level
  const entries: string[] = []
  context.indentation += 2
  if (isArray) {
    for (let index = 0; index < object.length; index++) entries.push(index in object ? format(object[index], context, level + 1) : '<1 empty item>')
  } else {
    for (const key of keys) entries.push(`${KEY.test(key) ? key : quote(key)}: ${format(object[key], context, level + 1)}`)
  }
  context.indentation -= 2
  const [open, close] = isArray ? ['[', ']'] : ['{', '}']
  if (entries.length === 0) return `${base === '' ? '' : `${base} `}${open}${close}`
  return join(entries, open, close, base, context, level)
}

/** `util.inspect(value)` for the shapes above. */
export const inspectValue: Inspect = (value, options = {}) => {
  const depth = options.depth === null ? Infinity : (options.depth ?? 2)
  return format(value, { depth, indentation: 0, currentDepth: 0 }, 0)
}
