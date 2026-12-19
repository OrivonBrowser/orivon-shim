// `vm.compileFunction`: a function over the page's own context, as `new Function` makes one.

import { noContext } from './vm-context.js'

export function compileFunction (code: string, params: readonly string[] = [], options: { contextExtensions?: readonly unknown[], parsingContext?: unknown } = {}): (...args: unknown[]) => unknown {
  if ((options.contextExtensions?.length ?? 0) > 0 || options.parsingContext !== undefined) throw noContext('compileFunction with a context')
  return new Function(...params.map(String), String(code)) as (...args: unknown[]) => unknown
}
