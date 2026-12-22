// `repl` module target (module-map.ts): `start` and `REPLServer` (repl-server.ts), the default `writer`, the two modes,
// `Recoverable` and `isValidSyntax`, as Node 24.11.1's `repl` exports them, and `builtinModules` and `_builtinLibs`, which
// Node defines as accessors that do not enumerate. Evaluating the module reads nothing and starts nothing: the list of
// builtin names is read when the first REPL is made or when one of those two is.
//
// A REPL runs the app's own input and output: `repl.start({ input, output })` takes the two streams it is given and
// never `process.stdin`, since a page has no terminal.

import { registerBuiltin } from '../polyfills/cjs-builtins.js'
import { REPLServer, ensureLibs, replExports, start, writer } from './repl-server.js'
import { REPL_MODE_SLOPPY, REPL_MODE_STRICT, Recoverable, isValidSyntax, libs } from './utils.js'

replExports.start = start
replExports.writer = writer
replExports.REPLServer = REPLServer
replExports.REPL_MODE_SLOPPY = REPL_MODE_SLOPPY
replExports.REPL_MODE_STRICT = REPL_MODE_STRICT
replExports.Recoverable = Recoverable
replExports.isValidSyntax = isValidSyntax

function builtinList (): string[] {
  ensureLibs()
  return libs.builtin
}

for (const name of ['builtinModules', '_builtinLibs']) {
  // orivon:locked-global -- the target is the module's own export object, never a page global
  Object.defineProperty(replExports, name, {
    get: builtinList,
    set: (value: string[]) => { ensureLibs(); libs.builtin = value },
    enumerable: false,
    configurable: true
  })
}

registerBuiltin('repl', replExports)

export { start, writer, REPLServer, REPL_MODE_SLOPPY, REPL_MODE_STRICT, Recoverable, isValidSyntax }

export default replExports
