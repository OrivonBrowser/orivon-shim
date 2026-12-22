// The transform for a bundler that is not esbuild (vite.js, webpack.js): a module's text with the calls of `$oc$`,
// an import of the carrier that defines them, and the source map's mappings for the columns that moved.

import { createRequire } from 'node:module'
import { insert, mayCarry, ownMappings, shiftMappings, transform } from './context-transform.ts'
import type { Insertion, Notes } from './context-transform.ts'
import { loadAcorn } from './source-pass.ts'

export interface Mapped {
  readonly code: string
  /** Mappings from `code` to the text the map given in led to, or else to `source`. */
  readonly mappings: string
}

export interface MapOptions {
  /** The request the carrier is loaded by. */
  readonly carrier: string
  /** `'require'` where the bundler runs a module with no `import` as a script, which an `import` would make strict. */
  readonly scripts?: 'require'
  /** The mappings of the map that came with `source`. */
  readonly mappings?: string | undefined
  /** Told of each function that is left as it was written, by its line in `source` and why. */
  readonly left?: ((place: string) => void) | undefined
}

/** Where a statement can be added: after the hashbang line, and after a script's directives, which must stay first. */
function headOf (source: string): { at: number, module: boolean } {
  const acorn = loadAcorn()
  let program
  let module = false
  try {
    program = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true, allowReturnOutsideFunction: true })
  } catch {
    program = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true })
    module = true
  }
  let at = source.startsWith('#!') ? source.indexOf('\n') + 1 : 0
  if (!module) {
    for (const statement of program.body as unknown as Array<{ type: string, directive?: string, end: number }>) {
      if (statement.type !== 'ExpressionStatement' || statement.directive === undefined) break
      at = statement.end
    }
  }
  return { at, module }
}

/** Undefined where the file holds nothing to carry. Throws what the parser throws. */
export function carryMapped (source: string, options: MapOptions): Mapped | undefined {
  if (!mayCarry(source)) return undefined
  const notes: Notes = { left: [] }
  const done = transform(source, loadAcorn().parse, notes)
  for (const { position, why } of notes.left) options.left?.(`line ${source.slice(0, position).split('\n').length} ${why}`)
  if (done === undefined) return undefined
  const head = headOf(source)
  const request = JSON.stringify(options.carrier)
  const load: Insertion = head.module || options.scripts === undefined
    ? [head.at, `import ${request};`]
    : [head.at, head.at === 0 || source.startsWith('#!') ? `require(${request});` : `;require(${request});`]
  const after = done.insertions.findIndex(([pos]) => pos >= head.at)
  const insertions = after === -1 ? [...done.insertions, load] : [...done.insertions.slice(0, after), load, ...done.insertions.slice(after)]
  const mappings = options.mappings === undefined ? ownMappings(source, insertions) : shiftMappings(options.mappings, source, insertions)
  return { code: insert(source, insertions), mappings }
}
