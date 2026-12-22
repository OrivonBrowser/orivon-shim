// Run under Node by support-claims-module-debug.test.ts with NODE_DEBUG=module: `Module._debug` called with the arguments of
// `process.argv[2]` (a JSON array), and the codes of the warnings Node emitted for it, printed as JSON.

const warnings = []
process.on('warning', (warning) => warnings.push(warning.code))
require('node:module')._debug(...JSON.parse(process.argv[2]))
setImmediate(() => process.stdout.write(JSON.stringify(warnings)))
