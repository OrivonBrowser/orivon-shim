# `src/shim/repl/`: the `repl` module

Durable (JavaScript over `readline.Interface` and `vm`; nothing here is tied to Electron). The module `require('repl')` answers
with: `start` and `REPLServer`, the default `writer`, `REPL_MODE_SLOPPY` and `REPL_MODE_STRICT`, `Recoverable` and
`isValidSyntax`, and the two accessors `builtinModules` and `_builtinLibs`. Each file is a port of Node 24.11.1's `lib/repl.js`
or of a file `lib/internal/repl/` holds, with Node's notice at its top and its primordials written as the methods they call.

| File | What is in it |
|---|---|
| [`repl.ts`](repl.ts) | The module: the seven names in Node's order, the two accessors, and `registerBuiltin('repl', ...)`. Evaluating it reads nothing and starts nothing |
| [`repl-server.ts`](repl-server.ts) | `REPLServer` (`Interface.call(this, ...)` and the same prototype chain as Node's), `start`, the default `eval`, the domain that takes an evaluation's errors, the context, `_` and `_error`, `defineCommand` and the key handler of the editor mode |
| [`page-errors.ts`](page-errors.ts) | What a line throws from a timer or a promise, taken from the page's events |
| [`commands.ts`](commands.ts) | `.break`, `.clear`, `.exit`, `.help`, `.save`, `.load`, `.editor`, and the editor mode they share |
| [`await.ts`](await.ts) | Top-level `await`: the line is wrapped, parsed by acorn and rewritten by an acorn-walk pass |
| [`utils.ts`](utils.ts) | `isRecoverableError` (an acorn parser that notes where the input ended), `Recoverable`, `isValidSyntax`, the reverse search of a terminal, tab completion, and the symbols the files share |

## What it may depend on

`../polyfills/readline-interface.js` (the `Interface` and its symbols), `readline-history.js`, `readline-callbacks.js`,
`readline-utils.js`, `events-validate.js` (Node's error shapes), `tty.js` and `cjs-builtins.js`; the shim's own modules by their
names (`readline`, `vm`, `domain`, `fs`, `path`, `util`, `console`, `module`), which a page build aliases as every other shim
folder's imports are; `acorn` and `acorn-walk`. `acorn` is pinned exactly to the version Node vendors (`process.versions.acorn`):
what `isValidSyntax` and `isRecoverableError` accept is that parser's grammar, and a later release refuses inputs Node accepts.

## What it must never import

Anything outside `src/shim/`, `process.stdin` or `process.stdout` (a REPL takes the streams it is given: `repl.start({ input,
output })`; a page has no terminal), and the inspector.

## What a page cannot do, and what is done instead

Code runs in the page's realm through `vm`. A context (`useGlobal` false, the default) is a scope in front of that realm,
so declarations, `_`, `_error`, `console`, `global`, `.clear` and `context` behave as in Node, with these exceptions:

- With `useGlobal`, a `let`, `const` or `class` is kept as a property of the global object, so a `const` can be assigned
  to, and in strict mode it does not reach the next line (`../polyfills/vm-page-lexicals.ts`).
- What a line throws later reaches the page as an event, which the REPL takes and prints when the value's stack names the
  line ([`page-errors.ts`](page-errors.ts)). A rejected value with no stack is left to the page.

The inspector is absent, so a REPL has no preview of an input and a completion has no global lexical names, which is what
Node does without one. The engine does not say where a syntax error is, so the line and caret Node prints above its message
are left out. A frame reads `Proxy.eval (REPL1:1:1)` where Node's reads `REPL1:1:1`. `support.json`'s row of `start` and
`REPLServer` says the same, as a build's user reads it.

`tests/` runs each scenario in Node's own `repl` and in this one beside it (`repl-support.ts`), over a `PassThrough` pair.
