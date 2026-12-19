// `vm.compileFunction`: a function over the page's own context, as `new Function` makes one.

import { refuseShim } from '../errors.js'

function noContext (): Error {
  return refuseShim('vm.compileFunction with a context', 'unimplemented',
    'vm.compileFunction with contextExtensions or a parsingContext is not built: without them it runs in the page\'s own context')
}

export function compileFunction (code: string, params: readonly string[] = [], options: { contextExtensions?: readonly unknown[], parsingContext?: unknown } = {}): (...args: unknown[]) => unknown {
  if ((options.contextExtensions?.length ?? 0) > 0 || options.parsingContext !== undefined) throw noContext()
  return new Function(...params.map(String), String(code)) as (...args: unknown[]) => unknown
}
