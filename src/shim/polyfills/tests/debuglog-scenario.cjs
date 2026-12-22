// The scenario util-debuglog.test.ts runs under Node 24.11.1 in a child process (debuglog-scenario-node.cjs) and under the
// shim in the test's own process: plain JavaScript, so both runtimes run the same text. It returns what it observed.

module.exports = function debuglogScenario (util) {
  const written = []
  const realWrite = process.stderr.write
  const realWarning = process.emitWarning
  process.stderr.write = (chunk) => { written.push(String(chunk).replace(/^(\S+) \d+: /, '$1 PID: ')); return true }
  process.emitWarning = (message) => { written.push('WARNING ' + message) }
  const seen = []
  const results = {}
  try {
    const loggers = ['foo', 'Bar', 'baz-one', 'other', 'http', 'a.b'].map((name) => util.debuglog(name))
    results.enabled = loggers.map((logger) => logger.enabled)
    results.keys = Object.keys(loggers[0])
    results.descriptor = (({ enumerable, configurable }) => ({ enumerable, configurable }))(Object.getOwnPropertyDescriptor(loggers[0], 'enabled'))
    loggers[0]('hello %s %d', 'world', 3)
    loggers[1]({ x: [1, { y: 2 }] })
    loggers[2]('several', ['a'], 1n, Symbol('s'))
    loggers[3]('never')
    loggers[4]('over http')
    loggers[4]('again')
    loggers[5]('dotted')
    const withCallback = util.debuglog('foo', (replaced) => { seen.push([typeof replaced, replaced.enabled]) })
    withCallback('first')
    withCallback('second')
    results.callbackCalls = seen
    const disabledCallback = util.debuglog('nope', (replaced) => { seen.push(['nope', typeof replaced]) })
    disabledCallback('x')
    results.afterDisabled = seen.length
    results.same = util.debug === util.debuglog
    results.shape = [util.debuglog.name, util.debuglog.length, util.debug.name, typeof util.debuglog('foo')]
    results.distinct = util.debuglog('foo') !== util.debuglog('foo')
    process.env.NODE_DEBUG = 'bar'
    results.afterChange = util.debuglog('bar').enabled
    for (const bad of [undefined, 1, null]) {
      try { util.debuglog(bad)('x'); results['bad' + String(bad)] = 'ok' } catch (error) { results['bad' + String(bad)] = error.name }
    }
  } finally {
    process.stderr.write = realWrite
    process.emitWarning = realWarning
  }
  return { results, written }
}
