// Runs debuglog-scenario.cjs under the Node that starts this file, with Node's own util, and prints what it observed.

const util = require('node:util')
const debuglogScenario = require('./debuglog-scenario.cjs')

process.stdout.write(JSON.stringify(debuglogScenario(util)))
