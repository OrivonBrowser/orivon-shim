// `module.register`: Node 24.11.1's asynchronous `resolve` and `load` chain (lib/internal/modules/esm/hooks.js), over
// the loader of module-import.ts. Node runs these hooks on a thread of its own; here they run in the page's realm, in a
// loader instance of their own, so what a hook module imports meets only the hooks registered before it.
//
// Derived from Node, copyright Joyent, Inc. and other Node contributors.
//
// Permission is hereby granted, free of charge, to any person obtaining a
// copy of this software and associated documentation files (the
// "Software"), to deal in the Software without restriction, including
// without limitation the rights to use, copy, modify, merge, publish,
// distribute, sublicense, and/or sell copies of the Software, and to permit
// persons to whom the Software is furnished to do so, subject to the
// following conditions:
//
// The above copyright notice and this permission notice shall be included
// in all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
// OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
// MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN
// NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
// DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
// OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE
// USE OR OTHER DEALINGS IN THE SOFTWARE.

import { invalidArgType } from '../arg-errors.js'
import { codedError } from '../node-errors.js'
import { invalidReturnProperty, specificType } from './module-customization.js'
import { isAnyArrayBuffer, isArrayBufferView } from './util-types.js'

export interface ResolveContext {
  conditions: readonly string[]
  importAttributes: Record<string, string>
  parentURL: string | undefined
}

export interface LoadContext {
  conditions: readonly string[]
  format: string | null | undefined
  importAttributes: Record<string, string>
}

export interface Resolved { url: string, format?: string | null | undefined, importAttributes?: Record<string, string> | undefined, shortCircuit?: boolean }
export interface Loaded { format: string, source: unknown, responseURL?: string, shortCircuit?: boolean }

type Hook = (specifier: string, context: any, next: (specifier?: string, context?: object) => Promise<any>) => unknown

/** One `register` call whose module has been evaluated. */
export interface LoaderHooks {
  readonly name: string
  readonly resolve: Hook | undefined
  readonly load: Hook | undefined
}

/** The steps of a chain: the default first, then each hook with the one before it as its `next`, the last registered run first. */
async function runChain<T extends { shortCircuit?: unknown }> (
  hooks: readonly LoaderHooks[],
  kind: 'resolve' | 'load',
  first: string,
  context: Record<string, unknown>,
  defaultStep: (specifier: string, context: any) => Promise<T>
): Promise<T> {
  const chain = hooks.filter((hook) => hook[kind] !== undefined)
  let shortCircuited = false
  let reachedDefault = false
  const step = async (index: number, specifier: string, given: object | undefined): Promise<T> => {
    if (given !== undefined && given !== null) Object.assign(context, given)
    if (index < 0) {
      reachedDefault = true
      return await defaultStep(specifier, context)
    }
    const hook = chain[index] as LoaderHooks
    const where = `${hook.name} '${kind}'`
    let calledNext = false
    const next = async (nextSpecifier: string = specifier, nextContext?: object): Promise<T> => {
      if (typeof nextSpecifier !== 'string') throw invalidArgType(kind === 'resolve' ? 'specifier' : 'url', 'of type string', nextSpecifier)
      if (nextContext !== undefined && (nextContext === null || typeof nextContext !== 'object')) throw invalidArgType('context', 'of type object', nextContext)
      calledNext = true
      return await step(index - 1, nextSpecifier, nextContext)
    }
    const output = await (hook[kind] as Hook)(specifier, context, next) as T
    if (output === null || typeof output !== 'object') {
      throw codedError(TypeError, 'ERR_INVALID_RETURN_VALUE', `Expected an object to be returned from the "${where} hook's ${kind === 'resolve' ? 'nextResolve' : 'nextLoad'}()" function but got ${specificType(output)}.`)
    }
    if (output.shortCircuit === true) shortCircuited = true
    else if (!calledNext) throw codedError(Error, 'ERR_LOADER_CHAIN_INCOMPLETE', `"${where}" did not call the next hook in its chain and did not explicitly signal a short circuit. If this is intentional, include \`shortCircuit: true\` in the hook's return.`)
    return output
  }
  const result = await step(chain.length - 1, first, undefined)
  if (!reachedDefault && !shortCircuited) throw codedError(Error, 'ERR_LOADER_CHAIN_INCOMPLETE', `The ${kind} hook chain did not complete.`)
  return result
}

export async function resolveChain (
  hooks: readonly LoaderHooks[],
  specifier: string,
  context: ResolveContext,
  defaultStep: (specifier: string, context: ResolveContext) => Promise<Resolved>
): Promise<Resolved> {
  const result = await runChain(hooks, 'resolve', specifier, context as unknown as Record<string, unknown>, defaultStep)
  const name = `${(hooks.find((hook) => hook.resolve !== undefined) as LoaderHooks).name} 'resolve'`
  const { url, format, importAttributes } = result
  if (typeof url !== 'string' || !URL.canParse(url)) throw invalidReturnProperty('a URL string', name, 'url', url)
  if (importAttributes !== undefined && importAttributes !== null && typeof importAttributes !== 'object') throw invalidReturnProperty('an object', name, 'importAttributes', importAttributes)
  if (format !== undefined && format !== null && typeof format !== 'string') throw invalidReturnProperty('a string', name, 'format', format)
  return { url, format, importAttributes }
}

export async function loadChain (
  hooks: readonly LoaderHooks[],
  url: string,
  context: LoadContext,
  defaultStep: (url: string, context: LoadContext) => Promise<Loaded>
): Promise<Loaded> {
  const result = await runChain(hooks, 'load', url, context as unknown as Record<string, unknown>, defaultStep)
  const { format, source } = result
  // A format left out is refused when the module is made, as an unknown one.
  if (format !== undefined && format !== null && typeof format !== 'string') throw invalidReturnProperty('a string', 'load', 'format', format)
  // A builtin has no text, and a CommonJS module with none is read from its file.
  const optional = format === 'builtin' || format === 'commonjs' || format === 'addon'
  if (source === null || source === undefined) {
    if (!optional) throw codedError(TypeError, 'ERR_INVALID_RETURN_PROPERTY_VALUE', `Expected string, array buffer, or typed array to be returned for the "source" from the "load" hook but got ${String(source)}.`)
  } else if (typeof source !== 'string' && !isAnyArrayBuffer(source) && !isArrayBufferView(source)) {
    const name = `${(hooks.find((hook) => hook.load !== undefined) as LoaderHooks).name} 'load'`
    throw invalidReturnProperty('a string, an ArrayBuffer, or a TypedArray', name, 'source', source)
  }
  return result
}
