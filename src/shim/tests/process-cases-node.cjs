// Runs one case of process-cases.cjs under the Node that starts this file, with Node's own `process`, and prints what it
// answered as JSON. `process.argv[2]` is the case's name, used only as a key; `process.argv[3]` is its arguments as a JSON
// array of data.

const cases = require('./process-cases.cjs')

const name = process.argv[2]
if (!Object.hasOwn(cases, name)) throw new Error(`no case named ${name}`)
Promise.resolve(cases[name](process, ...JSON.parse(process.argv[3] ?? '[]'))).then((value) => console.log(JSON.stringify(value)))
