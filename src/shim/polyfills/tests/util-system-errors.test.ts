// `util.getSystemErrorName`, `getSystemErrorMessage`, `getSystemErrorMap`, `_errnoException` and `_exceptionWithHostPort`
// of the shim, held to Node 24.11.1's. The table is Linux x64's whatever host runs the tests, so Node's own is the oracle
// only where it is Linux x64 (`os.constants` and libuv number errors differently on macOS and Windows); the same table is
// written out below for the host that cannot vouch for it, and Node is the oracle for every error's wording everywhere.

import * as nodeUtil from 'node:util'
import { describe, expect, it } from 'vitest'
import { SYSTEM_ERRORS } from '../util-system-errors-table.js'
import { _errnoException, _exceptionWithHostPort, getSystemErrorMap, getSystemErrorMessage, getSystemErrorName } from '../util-system-errors.js'
import util from '../util.js'

const HOST_IS_LINUX_X64 = process.platform === 'linux' && process.arch === 'x64'

/** An error as two implementations can be compared: its text, its own properties and what it reports as its constructor, never its stack. */
function described (value: unknown): unknown {
  if (!(value instanceof Error)) return value
  return {
    name: value.name,
    message: value.message,
    constructor: value.constructor === Error ? 'Error' : value.constructor.name,
    prototypeIsError: Object.getPrototypeOf(value) === Error.prototype,
    own: Object.fromEntries(Object.entries(value)),
    ownNames: Object.getOwnPropertyNames(value).filter((key) => key !== 'stack').sort(),
    ownDescriptors: Object.fromEntries(Object.entries(Object.getOwnPropertyDescriptors(value)).filter(([key]) => key !== 'stack').map(([key, { enumerable, writable, configurable }]) => [key, { enumerable, writable, configurable }]))
  }
}

function outcome (action: () => unknown): unknown {
  try {
    return { returned: described(action()) }
  } catch (error) {
    return { threw: described(error) }
  }
}

/** Values of every kind `err` can be: a good one, a positive, zero, both zeros, a fraction, a huge number and what is no number. */
const ERRS: unknown[] = [-1, -2, -111, -3001, -4095, -4094, -9999, -(2 ** 31), -(2 ** 53 - 1), 1, 0, -0, 1.5, -1.5, NaN, Infinity, -Infinity, 2 ** 40, -(2 ** 53), '-1', 'a', undefined, null, {}, [], true, 1n, Symbol('s'), () => {}]

describe('the system error table', () => {
  it('has the 85 entries of libuv on Linux x64, each errno once, as negative integers, in Node\'s order', () => {
    expect(SYSTEM_ERRORS).toHaveLength(85)
    expect(new Set(SYSTEM_ERRORS.map(([errno]) => errno)).size).toBe(85)
    expect(new Set(SYSTEM_ERRORS.map(([, name]) => name)).size).toBe(85)
    expect(SYSTEM_ERRORS.every(([errno, name, message]) => Number.isInteger(errno) && errno < 0 && /^[A-Z][A-Z0-9_]*$/.test(name) && message !== '')).toBe(true)
  })

  it('numbers the errors as the platform this package reports does, whatever host runs the tests', () => {
    // Linux x86-64 values, written out: the host's Node cannot vouch for them anywhere else.
    expect([-1, -2, -9, -13, -17, -22, -98, -104, -110, -111, -3001, -3008, -4095, -4094].map((errno) => getSystemErrorName(errno))).toEqual([
      'EPERM', 'ENOENT', 'EBADF', 'EACCES', 'EEXIST', 'EINVAL', 'EADDRINUSE', 'ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', 'EAI_AGAIN', 'EAI_NONAME', 'EOF', 'UNKNOWN'
    ])
    expect([-1, -2, -98, -111, -4095].map((errno) => getSystemErrorMessage(errno))).toEqual([
      'operation not permitted', 'no such file or directory', 'address already in use', 'connection refused', 'end of file'
    ])
  })

  it.skipIf(!HOST_IS_LINUX_X64)('is Node\'s own, name and message of each entry and the order they come in', () => {
    expect([...getSystemErrorMap()]).toEqual([...nodeUtil.getSystemErrorMap()])
    expect([...nodeUtil.getSystemErrorMap()].map(([errno, [name, message]]) => [errno, name, message])).toEqual(SYSTEM_ERRORS.map((entry) => [...entry]))
  })
})

describe('getSystemErrorName and getSystemErrorMessage', () => {
  it('are named, and members of the module, as Node\'s are', () => {
    expect([getSystemErrorName.name, getSystemErrorName.length, getSystemErrorMessage.name, getSystemErrorMessage.length]).toEqual(['getSystemErrorName', 1, 'getSystemErrorMessage', 1])
    expect(util.getSystemErrorName).toBe(getSystemErrorName)
    expect(util.getSystemErrorMessage).toBe(getSystemErrorMessage)
    expect(util.getSystemErrorMap).toBe(getSystemErrorMap)
  })

  it.each(ERRS.map((err) => [`${typeof err} ${Object.is(err, -0) ? '-0' : typeof err === 'string' ? JSON.stringify(err) : Array.isArray(err) ? '[]' : String(err)}`, err] as const))('answer %s as Node does, whatever it is', (_label, err) => {
    // An errno the host's libuv numbers differently is not compared: what a name or a sentence is, is the table's.
    const known = SYSTEM_ERRORS.some(([errno]) => errno === err)
    if (known && !HOST_IS_LINUX_X64) return
    expect(outcome(() => getSystemErrorName(err as number))).toEqual(outcome(() => nodeUtil.getSystemErrorName(err as number)))
    expect(outcome(() => getSystemErrorMessage(err as number))).toEqual(outcome(() => nodeUtil.getSystemErrorMessage(err as number)))
  })

  it('name every one of the 85, and answer an errno that is none with `Unknown system error <errno>`', () => {
    for (const [errno, name, message] of SYSTEM_ERRORS) {
      expect(getSystemErrorName(errno)).toBe(name)
      expect(getSystemErrorMessage(errno)).toBe(message)
    }
    expect(getSystemErrorName(-9999)).toBe('Unknown system error -9999')
    expect(getSystemErrorMessage(-9999)).toBe('Unknown system error -9999')
  })

  it('refuse a positive number, zero, a fraction and a number that is not safe, with the sentence Node words them in, including the sign of zero', () => {
    expect(() => getSystemErrorName(1)).toThrow(expect.objectContaining({ name: 'RangeError', code: 'ERR_OUT_OF_RANGE', message: 'The value of "err" is out of range. It must be a negative integer. Received 1' }))
    expect(() => getSystemErrorName(-0)).toThrow('Received -0')
    expect(() => getSystemErrorName(0)).toThrow('Received 0')
    expect(() => getSystemErrorMessage(2 ** 40)).toThrow('Received 1_099_511_627_776')
    expect(() => getSystemErrorName('a' as unknown as number)).toThrow(expect.objectContaining({ name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE', message: 'The "err" argument must be of type number. Received type string (\'a\')' }))
  })
})

describe('getSystemErrorMap', () => {
  it('answers a new Map at every call, with a new pair for each errno, so what a caller changes is not read by the next', () => {
    const first = getSystemErrorMap()
    expect(first).toBeInstanceOf(Map)
    expect(first.size).toBe(85)
    first.set(1, ['X', 'y'])
    first.get(-1)![0] = 'CHANGED'
    const second = getSystemErrorMap()
    expect(second).not.toBe(first)
    expect(second.has(1)).toBe(false)
    expect(second.get(-1)).toEqual(['EPERM', 'operation not permitted'])
    expect(getSystemErrorName(-1)).toBe('EPERM')
    expect(Array.isArray(second.get(-1))).toBe(true)
    expect(Object.isFrozen(second.get(-1))).toBe(false)
  })

  it('is named and measured as Node\'s function is', () => {
    expect([getSystemErrorMap.name, getSystemErrorMap.length]).toEqual([nodeUtil.getSystemErrorMap.name, nodeUtil.getSystemErrorMap.length])
    expect(nodeUtil.getSystemErrorMap()).not.toBe(nodeUtil.getSystemErrorMap())
  })
})

describe('_errnoException', () => {
  const CASES: Array<[number, string, string?]> = [[-111, 'connect'], [-111, 'connect', 'extra'], [-2, 'open', 'path'], [-9999, 'x'], [-3001, 'getaddrinfo'], [-1, '', 'text'], [-2, 'open', '']]

  it.each(CASES)('builds what Node builds for (%i, %s, %s)', (...args) => {
    const shim = outcome(() => _errnoException(...args))
    if (!HOST_IS_LINUX_X64 && SYSTEM_ERRORS.some(([errno]) => errno === args[0])) {
      expect(shim).toMatchObject({ returned: { name: 'Error', constructor: 'Error', own: { errno: args[0], syscall: args[1] } } })
      return
    }
    expect(shim).toEqual(outcome(() => (nodeUtil as unknown as { _errnoException: typeof _errnoException })._errnoException(...args)))
  })

  it('reads the message `<syscall> <code>` and keeps errno, code and syscall as own properties, in that order, with `Error` for its constructor', () => {
    const error = _errnoException(-111, 'connect')
    expect(error.message).toBe('connect ECONNREFUSED')
    expect(Object.keys(error)).toEqual(['errno', 'code', 'syscall'])
    expect([error.errno, error.code, error.syscall]).toEqual([-111, 'ECONNREFUSED', 'connect'])
    expect(error.constructor).toBe(Error)
    expect(error.name).toBe('Error')
    expect(error instanceof Error).toBe(true)
    expect(_errnoException(-111, 'connect', 'extra').message).toBe('connect ECONNREFUSED extra')
  })

  it('starts its stack where it was called, not inside the module', () => {
    function caller (): Error { return _errnoException(-111, 'connect') }
    const lines = (caller().stack ?? '').split('\n')
    expect(lines[0]).toBe('Error: connect ECONNREFUSED')
    expect(lines[1]).toMatch(/\bcaller\b/)
  })

  it.each([[1, 'x'], ['a', 'x'], [undefined, 'x'], [null, 'x'], [-1.5, 'x'], [NaN, 'x']])('refuses %s for the errno as getSystemErrorName does', (err, syscall) => {
    expect(outcome(() => _errnoException(err as number, syscall))).toEqual(outcome(() => (nodeUtil as unknown as { _errnoException: typeof _errnoException })._errnoException(err as number, syscall)))
  })

  it('is named and measured as Node\'s function is', () => {
    const node = (nodeUtil as unknown as { _errnoException: { name: string, length: number } })._errnoException
    expect([_errnoException.name, _errnoException.length]).toEqual([node.name, node.length])
    expect(util._errnoException).toBe(_errnoException)
  })
})

describe('_exceptionWithHostPort', () => {
  const CASES: Array<[number, string, (string | undefined)?, (number | undefined)?, (string | undefined)?]> = [
    [-111, 'connect', '127.0.0.1', 80, 'x'], [-111, 'connect', '127.0.0.1'], [-111, 'connect', '127.0.0.1', 0], [-111, 'connect', '127.0.0.1', -1],
    [-111, 'connect', undefined, 80], [-111, 'connect', '', 80], [-111, 'connect', 'h', 80, 'loc'], [-111, 'connect', 'h', undefined, 'loc'],
    [-98, 'listen', '::', 8080], [-2, 'open', 'path'], [-9999, 'bind', 'h', 1], [-111, 'connect', 'h', 65535, '']
  ]

  it.each(CASES)('builds what Node builds for (%i, %s, %s, %s, %s)', (...args) => {
    const shim = outcome(() => _exceptionWithHostPort(...args))
    if (!HOST_IS_LINUX_X64 && SYSTEM_ERRORS.some(([errno]) => errno === args[0])) {
      expect(shim).toMatchObject({ returned: { name: 'Error', constructor: 'Error', own: { errno: args[0], syscall: args[1] } } })
      return
    }
    expect(shim).toEqual(outcome(() => (nodeUtil as unknown as { _exceptionWithHostPort: typeof _exceptionWithHostPort })._exceptionWithHostPort(...args)))
  })

  it('reads the message of the example, and gives the port only when it is set', () => {
    const error = _exceptionWithHostPort(-111, 'connect', '127.0.0.1', 80, 'x')
    expect(error.message).toBe('connect ECONNREFUSED 127.0.0.1:80 - Local (x)')
    expect(Object.keys(error)).toEqual(['errno', 'code', 'syscall', 'address', 'port'])
    expect([error.errno, error.code, error.syscall, error.address, error.port]).toEqual([-111, 'ECONNREFUSED', 'connect', '127.0.0.1', 80])
    const noPort = _exceptionWithHostPort(-111, 'connect', '127.0.0.1')
    expect(noPort.message).toBe('connect ECONNREFUSED 127.0.0.1')
    expect(Object.keys(noPort)).toEqual(['errno', 'code', 'syscall', 'address'])
    expect(error.constructor).toBe(Error)
  })

  it('refuses an errno that is not a negative integer as getSystemErrorName does', () => {
    for (const err of [1, 'a', undefined, null, 1.5]) {
      expect(outcome(() => _exceptionWithHostPort(err as number, 'x', 'y'))).toEqual(outcome(() => (nodeUtil as unknown as { _exceptionWithHostPort: typeof _exceptionWithHostPort })._exceptionWithHostPort(err as number, 'x', 'y')))
    }
  })

  it('is a member of the module, named and measured as Node\'s function is', () => {
    const node = (nodeUtil as unknown as { _exceptionWithHostPort: { name: string, length: number } })._exceptionWithHostPort
    expect([_exceptionWithHostPort.name, _exceptionWithHostPort.length]).toEqual([node.name, node.length])
    expect(util._exceptionWithHostPort).toBe(_exceptionWithHostPort)
  })
})
