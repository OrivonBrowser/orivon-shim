// Says that the program names a call that only asks what is there (bundler/sync-agent.ts, `LOOK_NAMES`), so a file
// dialog reads a picked folder's names and stats before it answers (shim-electron/dialog.ts). The plugin puts it before
// such an entry. It imports nothing.

;(globalThis as Record<symbol, unknown>)[Symbol.for('orivon.shim.sync-looks')] = true

export {}
