// `process` module target (module-map.ts): the process global itself, as
// Node's `require('process') === process`. The function members are named
// exports that forward to the global at call time, so a process the runtime
// or the app has patched answers; the data members are the objects the global
// holds when this module loads, which the runtime has set up by then.

type Call = (...args: unknown[]) => unknown
const current = (): Record<string, Call> => globalThis.process as unknown as Record<string, Call>
const forward = (name: string): Call => (...args) => current()[name]!(...args)

const proc = globalThis.process

// process-a
export const {} = proc

// process-b
export const { release, versions } = proc

// process-c
export const { stdout, stderr, stdin } = proc
export const emitWarning = forward('emitWarning')
export const uptime = forward('uptime')
export const hrtime = Object.assign(forward('hrtime'), { bigint: () => (current().hrtime as unknown as { bigint: () => bigint }).bigint() })
export const openStdin = forward('openStdin')
export const setUncaughtExceptionCaptureCallback = forward('setUncaughtExceptionCaptureCallback')
export const hasUncaughtExceptionCaptureCallback = forward('hasUncaughtExceptionCaptureCallback')
export const _fatalException = forward('_fatalException')
export const _rawDebug = forward('_rawDebug')

// process-d
export const {} = proc

// shared
export const { env, argv, execArgv, platform, version, pid, ppid, title, arch } = proc
export const nextTick = forward('nextTick')
export const cwd = forward('cwd')
export const memoryUsage = forward('memoryUsage')
export const umask = forward('umask')
export const exit = forward('exit')
export const on = forward('on')
export const addListener = forward('addListener')
export const once = forward('once')
export const off = forward('off')
export const removeListener = forward('removeListener')
export const removeAllListeners = forward('removeAllListeners')
export const emit = forward('emit')
export const listeners = forward('listeners')
export const listenerCount = forward('listenerCount')

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/process.js'

export default proc
