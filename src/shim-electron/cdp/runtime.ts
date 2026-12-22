// `Runtime.evaluate` and `Runtime.callFunctionOn`, by value: there is no object to hold a reference to, so a result
// that is an object answers its description and, where `returnByValue` asks, its JSON copy.

import type { CdpEnv, Command, Params } from './types.js'

function remote (value: unknown, byValue: boolean): Record<string, unknown> {
  const type = typeof value
  if (value === null) return { type: 'object', subtype: 'null', value: null }
  if (type === 'undefined') return { type }
  if (type === 'bigint') return { type, unserializableValue: `${String(value)}n`, description: `${String(value)}n` }
  if (type === 'number') {
    return Number.isFinite(value) && !Object.is(value, -0)
      ? { type, value, description: String(value) }
      : { type, unserializableValue: Object.is(value, -0) ? '-0' : String(value), description: String(value) }
  }
  if (type === 'string' || type === 'boolean') return { type, value }
  const array = Array.isArray(value)
  const className = (value as { constructor?: { name?: string } }).constructor?.name ?? 'Object'
  const described: Record<string, unknown> = {
    type,
    ...(array ? { subtype: 'array' } : value instanceof Error ? { subtype: 'error' } : {}),
    className,
    description: type === 'function' ? String(value) : value instanceof Error ? String((value as Error).stack ?? value) : array ? `Array(${String((value as unknown[]).length)})` : className
  }
  if (byValue) {
    const json = JSON.stringify(value) as string | undefined
    described.value = json === undefined ? {} : JSON.parse(json)
  }
  return described
}

function thrown (error: unknown): Record<string, unknown> {
  const result = remote(error, false)
  return { result, exceptionDetails: { exceptionId: 1, text: 'Uncaught', lineNumber: 0, columnNumber: 0, exception: result } }
}

export function runtimeCommands (env: CdpEnv): Record<string, Command> {
  const run = async (params: Params, code: () => unknown): Promise<unknown> => {
    try {
      let value = code()
      if (params.awaitPromise === true) value = await value
      return { result: remote(value, params.returnByValue === true) }
    } catch (error) {
      return thrown(error)
    }
  }
  const evaluate = (source: string): unknown => {
    const page = env.page() as { eval?: (code: string) => unknown } | undefined
    if (typeof page?.eval !== 'function') throw new Error('the page has no eval to run the code with')
    return page.eval(source)
  }
  return {
    'Runtime.evaluate': async (params) => await run(params, () => evaluate(String(params.expression))),
    'Runtime.callFunctionOn': async (params) => await run(params, () => {
      if (params.objectId !== undefined) throw new Error('no object is held by reference: call a function with its arguments by value')
      const declaration = evaluate(`(${String(params.functionDeclaration)}\n)`) as (...args: unknown[]) => unknown
      return declaration.apply(env.page(), ((params.arguments ?? []) as Array<{ value?: unknown }>).map((each) => each.value))
    })
  }
}
