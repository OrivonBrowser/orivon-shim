// Runs module-compile-cache-cases.cjs under the Node that starts this file, with Node's own `module`, and prints the answers
// as JSON: every case, the shape of `constants`, and the name and length of each function.

const m = require('node:module')
const { run, constantsOf } = require('./module-compile-cache-cases.cjs')

console.log(JSON.stringify({
  calls: run(m),
  constants: constantsOf(m.constants),
  functions: ['enableCompileCache', 'getCompileCacheDir', 'flushCompileCache'].map((n) => [n, m[n].name, m[n].length])
}))
