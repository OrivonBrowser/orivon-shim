// What the DevTools protocol calls a RemoteObject: how `Runtime.evaluate` and `Runtime.consoleAPICalled` describe a
// value, in the shapes V8's inspector gives (measured against Node 24.11.1). A primitive is described by its value;
// an object by its class and a one-line description, with an `objectId` that names nothing the session can read back,
// since no `Runtime` method that reads an object is answered.

export interface RemoteObject {
  readonly type: string
  readonly subtype?: string
  readonly className?: string
  readonly value?: unknown
  readonly unserializableValue?: string
  readonly description?: string
  readonly objectId?: string
}

/** A failure the protocol answers with `{ error: { code, message } }`: `Session#post` turns it into ERR_INSPECTOR_COMMAND. */
export class ProtocolError extends Error {
  readonly protocolCode: number

  constructor (protocolCode: number, message: string) {
    super(message)
    this.protocolCode = protocolCode
  }
}

let nextObjectId = 1

function objectId (): string {
  return `orivon.1.${nextObjectId++}`
}

function subtypeOf (value: object): string | undefined {
  if (Array.isArray(value)) return 'array'
  if (value instanceof Error) return 'error'
  if (value instanceof Promise) return 'promise'
  if (value instanceof RegExp) return 'regexp'
  if (value instanceof Date) return 'date'
  if (value instanceof Map) return 'map'
  if (value instanceof Set) return 'set'
  if (value instanceof WeakMap) return 'weakmap'
  if (value instanceof WeakSet) return 'weakset'
  if (ArrayBuffer.isView(value) && !(value instanceof DataView)) return 'typedarray'
  if (value instanceof ArrayBuffer) return 'arraybuffer'
  if (value instanceof DataView) return 'dataview'
  return undefined
}

function classNameOf (value: object): string {
  const constructor = (value as { constructor?: unknown }).constructor
  return typeof constructor === 'function' && constructor.name !== '' ? constructor.name : 'Object'
}

function descriptionOf (value: object, subtype: string | undefined, className: string): string {
  try {
    if (subtype === 'error') return String((value as Error).stack ?? value)
    if (subtype === 'array') return `Array(${(value as unknown[]).length})`
    if (subtype === 'map') return `Map(${(value as Map<unknown, unknown>).size})`
    if (subtype === 'set') return `Set(${(value as Set<unknown>).size})`
    if (subtype === 'regexp') return String(value)
    if (subtype === 'date') return String(value)
    if (subtype === 'typedarray') return `${className}(${(value as { length: number }).length})`
    if (subtype === 'arraybuffer') return `ArrayBuffer(${(value as ArrayBuffer).byteLength})`
  } catch {
    // A getter that throws leaves the class name.
  }
  return className
}

const DEPTH_LIMIT = 1000

/** What `returnByValue` makes of a value: own enumerable string keys, recursively, as V8's serializer does (no `toJSON`). */
function byValue (value: unknown, depth: number): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'symbol' || typeof value === 'bigint') throw new ProtocolError(-32000, "Object couldn't be returned by value")
  if (typeof value === 'undefined') return undefined
  if (depth > DEPTH_LIMIT) throw new ProtocolError(-32000, 'Object reference chain is too long')
  const object = value as Record<string, unknown>
  if (Array.isArray(value)) return value.map((item) => byValue(item, depth + 1) ?? null)
  const copy: Record<string, unknown> = {}
  for (const key of Object.keys(object)) {
    const item = byValue(object[key], depth + 1)
    if (item !== undefined) copy[key] = item
  }
  return copy
}

/** The RemoteObject for `value`. With `asValue`, an object is returned by value and not by reference. */
export function remoteObject (value: unknown, asValue = false): RemoteObject {
  switch (typeof value) {
    case 'undefined': return { type: 'undefined' }
    case 'string': return { type: 'string', value }
    case 'boolean': return { type: 'boolean', value }
    case 'number':
      return Number.isFinite(value) && !Object.is(value, -0)
        ? { type: 'number', value, description: String(value) }
        : { type: 'number', unserializableValue: Object.is(value, -0) ? '-0' : String(value), description: Object.is(value, -0) ? '-0' : String(value) }
    case 'bigint': return { type: 'bigint', unserializableValue: `${value}n`, description: `${value}n` }
    case 'symbol':
      if (asValue) throw new ProtocolError(-32000, "Object couldn't be returned by value")
      return { type: 'symbol', description: String(value), objectId: objectId() }
    default:
  }
  if (value === null) return { type: 'object', subtype: 'null', value: null }
  const isFunction = typeof value === 'function'
  if (asValue) return { type: isFunction ? 'function' : 'object', value: byValue(value, 0) }
  const subtype = isFunction ? undefined : subtypeOf(value as object)
  const className = isFunction ? 'Function' : classNameOf(value as object)
  return {
    type: isFunction ? 'function' : 'object',
    ...(subtype === undefined ? {} : { subtype }),
    className,
    description: isFunction ? Function.prototype.toString.call(value) : descriptionOf(value as object, subtype, className),
    objectId: objectId()
  }
}
