// The cases of `process` that a test runs on both sides: against the shim's `process` in the test's own process, and
// against Node's in a child (process-cases-node.cjs). They are plain JavaScript, so both runtimes run the same text, and
// each answers JSON-able data. A case takes the `process` it runs against first and its arguments (data) after it. The file is
// not in strict mode, as a CommonJS script of Node is not, so a failed assignment is silent on both sides.

// A pid no process has.
const NONE = 99999999

module.exports = {
  // `process.kill` and `process._kill` given a wrong pid, a wrong signal and a pid nothing has.
  'kill-wrong-arguments': (process) => {
    const out = []
    const tries = [
      ['no argument', () => process.kill()],
      ['text pid', () => process.kill('abc')],
      ['float pid', () => process.kill(1.5)],
      ['null pid', () => process.kill(null)],
      ['pid too large', () => process.kill(2 ** 32 + NONE, 0)],
      ['nothing, signal 0', () => process.kill(NONE, 0)],
      ['nothing, default signal', () => process.kill(NONE)],
      ['nothing as text', () => process.kill(String(NONE), 0)],
      ['unknown name', () => process.kill(NONE, 'SIGFOO')],
      ['lower case name', () => process.kill(NONE, 'sigterm')],
      ['signal 999, nothing', () => process.kill(NONE, 999)],
      ['signal -1, nothing', () => process.kill(NONE, -1)],
      ['signal 64, nothing', () => process.kill(NONE, 64)],
      ['group nothing', () => process.kill(-NONE, 0)],
      ['float signal', () => process.kill(NONE, 1.5)],
      ['text number signal', () => process.kill(NONE, '9')],
      ['null signal', () => process.kill(NONE, null)],
      ['empty signal', () => process.kill(NONE, '')],
      ['symbol signal', () => process.kill(NONE, Symbol('x'))],
      ['_kill nothing', () => process._kill(NONE, 0)],
      ['_kill nothing, 999', () => process._kill(NONE, 999)],
      ['_kill group nothing', () => process._kill(-NONE, 15)],
      ['own, signal 0', () => process.kill(process.pid, 0)],
      ['own, 999', () => process.kill(process.pid, 999)],
      ['own, -1', () => process.kill(process.pid, -1)],
      ['own, 65', () => process.kill(process.pid, 65)],
      ['_kill own, 0', () => process._kill(process.pid, 0)],
      ['_kill own, 999', () => process._kill(process.pid, 999)],
      ['own group, signal 0', () => process.kill(0, 0)],
      ['kill returns', () => process.kill(process.pid, '0')]
    ]
    for (const [name, run] of tries) {
      try { out.push([name, 'returned', run()]) } catch (error) { out.push([name, error.name, error.code, error.errno, error.syscall, error.message]) }
    }
    return out
  },

  // A listener held for SIGUSR2 hears it later, with the signal's name and number, and `kill` reports success at once.
  'kill-reaches-a-listener': async (process) => {
    const heard = []
    process.on('SIGUSR2', (...args) => { heard.push(args) })
    const returned = process.kill(process.pid, 'SIGUSR2')
    const before = heard.length
    await new Promise((resolve) => setTimeout(resolve, 100))
    return [returned, before, heard]
  },

  // The signals a program ignores unless told otherwise: `kill` is true for each and nothing ends. Takes the names.
  'kill-ignored-signals': async (process, names) => {
    const out = []
    process.on('exit', () => out.push('exit'))
    for (const name of names) out.push(process.kill(process.pid, name))
    await new Promise((resolve) => setTimeout(resolve, 50))
    return out
  },

  // A signal that ends the program ends it at once with no 'exit' event, so nothing is written. Takes the name.
  'kill-ends-the-program': async (process, name) => {
    process.on('exit', () => console.log('exit event'))
    process.kill(process.pid, name)
    await new Promise((resolve) => setTimeout(resolve, 1000))
    return 'survived'
  },

  // `process.ref` and `process.unref` call the method an object marks itself with, else its own, and nothing else.
  'ref-and-unref': (process) => {
    const calls = []
    const refable = { [Symbol.for('nodejs.ref')] () { calls.push(['ref', this === refable, arguments.length]) }, [Symbol.for('nodejs.unref')] () { calls.push(['unref', this === refable, arguments.length]) } }
    const onlyRef = { [Symbol.for('nodejs.ref')] () { calls.push(['onlyRef']) } }
    const plain = { ref () { calls.push(['plain ref', this === plain]) }, unref () { calls.push(['plain unref']) } }
    const marked = { [Symbol.for('nodejs.ref')] () { calls.push(['marked']) }, ref () { calls.push(['plain, never called']) } }
    const notAFunction = { ref: 5, [Symbol.for('nodejs.unref')]: 'x' }
    const returned = [process.ref(refable), process.unref(refable), process.ref(), process.unref(), process.ref(5), process.unref('x'), process.ref({}), process.unref(null), process.unref(onlyRef), process.ref(onlyRef), process.ref(plain), process.unref(plain), process.ref(marked), process.ref(notAFunction), process.unref(notAFunction)]
    return [calls, returned.map((value) => String(value))]
  },

  // Assignments to `process.exitCode`: the value read back, or the error's name, code and message.
  'exit-code-assignments': (process) => {
    const attempts = [() => 2, () => '4', () => 1.5, () => 'x', () => -1, () => 2 ** 40, () => 2 ** 31, () => null, () => true, () => ({}), () => '', () => ' 7 ', () => 256, () => NaN, () => Infinity, () => '0x10', () => undefined, () => [3]]
    const out = []
    for (const attempt of attempts) {
      try { process.exitCode = attempt(); out.push(process.exitCode) } catch (error) { out.push(error.name + ' [' + error.code + ']: ' + error.message) }
    }
    process.exitCode = undefined
    return out
  }
}
