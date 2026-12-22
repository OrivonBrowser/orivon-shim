// The child's half of a signal (child-signals.ts), imported by the modules a
// forked child is likely to hold (fs, net, child_process), so it works where the
// child host's runtime has none of its own: it tells the parent which signals
// the program listens for and hands it the ones the parent sends, so
// `process.on('SIGTERM')` stops a child gracefully. On a page and in a thread
// there is no `process.send`, and it does nothing.

import { installSignals } from './child-signals.js'
import { FORK_LIVENESS_SYMBOL } from './worker/symbols.js'

// A Node process that imports this package has a `process.send` of its own; only a forked child's realm carries the mark.
if ((globalThis as Record<symbol, unknown>)[FORK_LIVENESS_SYMBOL] !== undefined) installSignals((globalThis as { process?: unknown }).process)
