# async-context

The running code's execution context (`AsyncLocalStorage`'s stores and the async ids), and how it follows an `await`.

| File | What it is |
|---|---|
| `carrier.ts` | The one frame of a realm, on `globalThis.$oc$`, and the methods the rewritten code calls. Imports nothing |
| `replacements.ts` | What replaces the promise functions and an async generator's methods while something needs the context |
| `held.ts` | `held(type)`: what a handle of the shim's I/O keeps, to run its callbacks in the context it was made in |
| `handle-frame.ts` | The same for a module that does not import the carrier: it asks the realm for it |
| `run-time.ts` | The same rewriting for text no build reads: what `require`, `import()` and `vm` run |

The build half is in [`../bundler/`](../bundler/README.md): `context-transform.ts` rewrites, `context-step.ts`
decides when and feeds it files. `tests/` runs both halves beside Node: named programs
([`cases.mjs`](tests/fixtures/cases.mjs)), and random ones over every form an async function can take
([`wide-programs.mjs`](tests/fixtures/wide-programs.mjs)), whose events are compared with the turn each falls in.

## Design notes

**The frame is the root whenever the stack is empty.** A scope restores what it found, a resumed function does so at
its next suspension or end, and `enterWith` queues a microtask that restores the root. So nothing that starts later
reads a store it was not given. A callback of the event loop is a scope of its own (`../uncaught.ts`).

**`enterWith` in code that no scope holds is the one exception.** Past a native `await` in a function or file that was
not rewritten, or in the page's own `eval`, no engine says where the running continuation ends: the entered store stays
until that microtask runs, so continuations of other unrewritten code already queued in the same turn read it, and what
they schedule keeps it. Rewritten functions and callbacks restore their own frame and are not affected. An app that
keeps per-request state in a store is served by `run`, which puts the frame back when its function returns, or by having
its code rewritten.

**A rewritten program does what the written one does.** The calls are text put between the author's, on the author's
lines, and add no turn to the microtask queue. Where no text can be put without changing what a function does, the
function stays as it was written: it loses the store at its first `await`, and leaves none behind for another request
(but see `enterWith` above). The build prints a warning that names it, by file and line. Such a function

- declares a function under a name that a `var`, a parameter or another declaration of it shares, or, in sloppy code,
  calls `eval` beside one: the added block would change which one the name means;
- holds a `with`, or stands in one: the object may answer `$oc$` itself;
- holds an `await using`, whose disposers the engine awaits out of reach. The esbuild plugin compiles these to a `try`
  first, and carries them; text read by Vite, webpack or at run time stays as written.

**What else is lost** (in this build), with no error:

- a file another esbuild plugin loaded, unless that plugin calls `carryContext`: the build names it;
- the page's own `eval` and `new Function`, past an `await`;
- a callback the page's own objects make later, such as a `ReadableStream`'s `pull` or a `MessagePort`'s `onmessage`;
- the mapper of `Array.fromAsync`, and the `then` of an object that is no promise where a `finally` callback,
  `Promise.try`, `Promise.withResolvers` or the `return()` of a generator not at a `yield` takes it, or where it is
  returned out of a `try` with a `finally` and `then` is a getter: reading it early would run the getter early;
- the yields of an async generator below an ES2018 build target, which rewrites it after this pass: they keep the first
  caller's store.

**Text no esbuild build reads** goes through the same transform by two other doors. [`run-time.ts`](run-time.ts) is what
`vm` calls on each script, function and context text before the engine sees it, which covers `require`, `import()` and
`Module.prototype._compile`; the page's own `eval` and `new Function` are not rewritten. Vite and webpack sites add
[`orivon-shim/vite`](../bundler/vite.js) or [`orivon-shim/webpack`](../bundler/webpack.js), which have each rewritten
module import [`carrier.generated.js`](../bundler/carrier.generated.js) first. The classic scripts of `dist/` and the
Worker runtime are built with `asyncContext: true`; `dist/node/` is not rewritten, so that a site's plugin does it.
A column in a stack is that of the rewritten line, where no source map is read.

**A rewritten function is text in another realm.** A program may send one to a Worker, a frame or another process as
`String(fn)`, where nothing is called `$oc$`. The carrier replaces `Function.prototype.toString`, once for a realm: in a
text that holds the calls, `$oc$` reads as an expression that answers the carrier, or calls that hand back what they are
given where the realm has none. The text still shows the calls. Every other function's is the engine's.
