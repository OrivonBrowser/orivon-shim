// The calls module-source-maps.test.ts makes on `module`, one function each, run by the shim's own `module` and by Node's
// (module-source-maps-node.cjs): the text of a call, the value or error it gave, and the state after it. A case's name is the
// text of its function body, so the list is the one place a call is written.

const CASES = [
  ({ getSourceMapsSupport }) => getSourceMapsSupport(),
  ({ setSourceMapsSupport }) => setSourceMapsSupport(),
  ({ setSourceMapsSupport }) => setSourceMapsSupport(1),
  ({ setSourceMapsSupport }) => setSourceMapsSupport('true'),
  ({ setSourceMapsSupport }) => setSourceMapsSupport(null),
  ({ setSourceMapsSupport }) => setSourceMapsSupport(true, null),
  ({ setSourceMapsSupport }) => setSourceMapsSupport(true, 1),
  ({ setSourceMapsSupport }) => setSourceMapsSupport(true, 'x'),
  ({ setSourceMapsSupport }) => setSourceMapsSupport(true, []),
  ({ setSourceMapsSupport }) => setSourceMapsSupport(true, () => {}),
  ({ setSourceMapsSupport }) => setSourceMapsSupport(true, function named () {}),
  ({ setSourceMapsSupport }) => setSourceMapsSupport(true, { nodeModules: 1 }),
  ({ setSourceMapsSupport }) => setSourceMapsSupport(true, { nodeModules: 'yes' }),
  ({ setSourceMapsSupport }) => setSourceMapsSupport(true, { nodeModules: null }),
  ({ setSourceMapsSupport }) => setSourceMapsSupport(true, { generatedCode: {} }),
  ({ setSourceMapsSupport }) => setSourceMapsSupport(true, { nodeModules: true, generatedCode: 5 }),
  ({ setSourceMapsSupport }) => setSourceMapsSupport(true, { nodeModules: undefined }),
  ({ setSourceMapsSupport }) => setSourceMapsSupport(true),
  ({ setSourceMapsSupport }) => setSourceMapsSupport(true, { nodeModules: true }),
  ({ setSourceMapsSupport }) => setSourceMapsSupport(true, { generatedCode: true, other: 1 }),
  ({ setSourceMapsSupport }) => setSourceMapsSupport(true, { nodeModules: true, generatedCode: true }),
  ({ setSourceMapsSupport }) => setSourceMapsSupport(false, { nodeModules: true }),
  ({ setSourceMapsSupport }) => setSourceMapsSupport(true, Object.create({ nodeModules: true })),
  ({ setSourceMapsSupport }) => setSourceMapsSupport(true, Object.create(null)),
  ({ setSourceMapsSupport }) => setSourceMapsSupport(true, new Map()),
  ({ setSourceMapsSupport }) => setSourceMapsSupport(false),
  ({ setSourceMapsSupport }) => setSourceMapsSupport(true, { get nodeModules () { return true } }),
  ({ setSourceMapsSupport }) => setSourceMapsSupport(false, undefined),
  ({ setSourceMapsSupport }) => setSourceMapsSupport(true, { nodeModules: true }, 3)
]

/** The text of a case: what its function returns, as written. */
const nameOf = (fn) => fn.toString().replace(/^[^=]*=> /, '')

/**
 * What each case answered, as plain data: the value it returned or the error it threw, and the state afterwards.
 * `extra()` adds what a side can say about itself after each call.
 */
function steps (target, extra = () => ({})) {
  return CASES.map((fn) => {
    let outcome
    try {
      const value = fn(target)
      outcome = { returned: value === undefined ? 'undefined' : JSON.parse(JSON.stringify(value)) }
    } catch (error) {
      outcome = { threw: [error.name, error.code, error.message] }
    }
    const state = target.getSourceMapsSupport()
    return { code: nameOf(fn), outcome, state: { ...state }, keys: Object.keys(state), prototype: Object.getPrototypeOf(state) === null, frozen: Object.isFrozen(state), same: state === target.getSourceMapsSupport(), ...extra() }
  })
}

module.exports = { steps }
