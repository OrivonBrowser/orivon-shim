// What a module exports, looked up by name: each export's kind, a function's type and the symbol flags its dylink section
// gives. Read from the module's own sections, because a JavaScript engine does not say what type an export has.

import type { ExportInfo, FunctionType, ImportInfo, ModuleInfo } from '../../module-info.js'

/** Symbol flags of the tool conventions' dynamic-linking section. */
export const Symbol = {
  WEAK: 0x01,
  HIDDEN: 0x04,
  TLS: 0x100
} as const

export class ModuleSymbols {
  readonly info: ModuleInfo
  /** Made for the first name asked: a thread of a large program often asks none. */
  #exports: Map<string, ExportInfo> | undefined

  constructor (info: ModuleInfo) {
    this.info = info
  }

  flags (name: string): number {
    return this.info.dynamic?.exportFlags[name] ?? 0
  }

  isWeakImport (module: string, name: string): boolean {
    const flags = this.info.dynamic?.importFlags
    return (((flags?.[`${module}.${name}`] ?? flags?.[`env.${name}`]) ?? 0) & Symbol.WEAK) !== 0
  }

  functionType (name: string): FunctionType | undefined {
    this.#exports ??= new Map(this.info.exports.map((entry) => [entry.name, entry]))
    const entry = this.#exports.get(name)
    if (entry === undefined || entry.kind !== 'function') return undefined
    return this.info.types[this.info.functions[entry.index] as number]
  }

  typeOfImport (entry: ImportInfo): FunctionType | undefined {
    return entry.kind === 'function' ? this.info.types[entry.type] : undefined
  }
}

export function sameType (a: FunctionType, b: FunctionType): boolean {
  return a.parameters.join() === b.parameters.join() && a.results.join() === b.results.join()
}
