// Loaded by a file that names `networkInterfaces` (bundler/named-features.ts), so the browser is asked for the
// computer's addresses as the program starts: `os.networkInterfaces()` answers at once, and the browser later. `os` is
// reached by `require`, so under a shared runtime the question fills the runtime's own `os`.

const os = require('os') as { networkInterfaces: () => unknown }
os.networkInterfaces()
