// Runs module-source-maps-cases.cjs under the Node that starts this file, with Node's own `module`, and prints the answers
// as JSON. `process.argv[2]` is `steps` (every case, with `process.sourceMapsEnabled` after each) or `functions` (the name
// and length of each function).

const m = require('node:module')
const { steps } = require('./module-source-maps-cases.cjs')

if (process.argv[2] === 'steps') console.log(JSON.stringify(steps(m, () => ({ enabled: process.sourceMapsEnabled }))))
else if (process.argv[2] === 'functions') console.log(JSON.stringify([m.getSourceMapsSupport, m.setSourceMapsSupport].map((f) => [f.name, f.length])))
else throw new Error(`no answer named ${process.argv[2]}`)
