// Runs at the start of every bundle (esbuild-plugin.ts). In a forked child it
// tells the parent which signals the program listens for and hands it the ones
// the parent sends (signals.ts), so `process.on('SIGTERM')` stops a child
// gracefully. On a page and in a thread there is no `process.send`, and it does
// nothing.

import { installSignals } from './signals.js'

installSignals((globalThis as { process?: unknown }).process)
