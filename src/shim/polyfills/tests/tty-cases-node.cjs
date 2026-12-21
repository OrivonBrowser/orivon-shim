// Runs the cases of tty.test.ts under the Node that starts this file, with Node's own `tty`: `process.argv[2]` is a JSON file
// of case name to function body over `(tty, log)`. Writes to descriptor 3, as JSON, what each case logged and threw.

const { readFileSync, writeSync } = require('fs')
const tty = require('tty')

// The page answers as Node on Linux. Node's `getColorDepth` reads `process.platform` at each call and answers from the
// Windows build on win32, so on a Windows host this child answers as Linux (support/linux-host.ts does the same in a test's own process).
const platform = Object.getOwnPropertyDescriptor(process, 'platform')
if (process.platform === 'win32') Object.defineProperty(process, 'platform', { ...platform, value: 'linux' })

const bodies = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const show = (value) => typeof value === 'string' ? value : JSON.stringify(value) ?? String(value)
const describeError = (e) => ({
  name: e.name, code: e.code, message: e.message, header: String(e.stack).split('\n')[0], text: String(e), keys: Object.keys(e),
  info: e.info === undefined ? null : e.info, errno: e.errno, syscall: e.syscall, isError: e instanceof Error, isRange: e instanceof RangeError, isType: e instanceof TypeError
})
;(async () => {
  const out = {}
  for (const [name, body] of Object.entries(bodies)) {
    const result = { log: [], thrown: null }
    try {
      new Function('tty', 'log', body)(tty, (...args) => { result.log.push(args.map(show).join(' ')) })
    } catch (e) { result.thrown = describeError(e) }
    await new Promise((resolve) => setTimeout(resolve, 10))
    out[name] = result
  }
  writeSync(3, JSON.stringify(out))
})()
