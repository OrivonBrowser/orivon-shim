# async-context

The running code's execution context (`AsyncLocalStorage`'s stores and the async ids), and how it follows an `await`.

| File | What it is |
|---|---|
| `carrier.ts` | The one frame of a realm, on `globalThis.$oc$`, and the methods the rewritten code calls. Imports nothing |
| `replacements.ts` | What replaces the promise functions and an async generator's methods while something needs the context |
| `held.ts` | `held(type)`: what a handle of the shim's I/O keeps, to run its callbacks in the context it was made in |

The build half is in [`../bundler/`](../bundler/README.md): `context-transform.ts` rewrites, `context-step.ts`
decides when and feeds it files. `tests/` runs both halves beside Node.

## Design notes

**The frame is the root whenever the stack is empty.** A scope restores what it found, a resumed function does so at
its next suspension or end, and `enterWith` queues a microtask that restores the root. So nothing that starts later
reads a store it was not given. A callback of the event loop is a scope of its own (`../uncaught.ts`).

**What is lost** (in this build): a synchronous iterator's `return()` and a `using` disposer reached by a rejected
`await` run at the root; a function with `await using`, or with a function declaration whose name a `var` or another
declaration shares, is left as written; a file another esbuild plugin loaded is not rewritten unless that plugin calls
`carryContext`, and the build names it. A build target below ES2018 rewrites async generators after
this pass, and their yields then keep the first caller's store.
