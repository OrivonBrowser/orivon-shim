// What `vm.runInThisContext` keeps between scripts. Node's scripts share one global scope, so a `let`, `const` or
// `class` of one is there for the next and cannot be declared again. An indirect eval keeps them to itself, so they are
// declared as `var` instead (vm-source.ts), and the names declared are remembered. It differs from Node in that the name
// is a property of the global object and a `const` can be assigned to. A name the global object already has is left as
// written, so no script writes over it, and so is a strict script's, whose `var` is its own.

import { lexicalsAsVars, type ScriptAnalysis } from './vm-source.js'

const lexicals = new Set<string>()
const vars = new Set<string>()

/** Runs a script of the page's own context with `run`: refuses a redeclaration, and keeps what it declares lexically. */
export function evaluateInPage (analysis: ScriptAnalysis, source: string, run: (text: string) => unknown): unknown {
  const taken = analysis.lexicals.find((name) => lexicals.has(name) || vars.has(name)) ?? analysis.vars.find((name) => lexicals.has(name))
  if (taken !== undefined) throw new SyntaxError(`Identifier '${taken}' has already been declared`)
  for (const name of analysis.vars) vars.add(name)
  if (analysis.lexicals.length === 0) return run(source)
  for (const name of analysis.lexicals) lexicals.add(name)
  return run(lexicalsAsVars(source, (name) => !(name in globalThis)))
}
