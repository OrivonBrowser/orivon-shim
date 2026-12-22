// `process` module target (module-map.ts): the process global itself, as
// Node's `require('process') === process`. The function members are named
// exports that forward to the global at call time, so a process the runtime
// or the app has patched answers; the data members are the objects the global
// holds when this module loads, which the runtime has set up by then.

import type { ProcessControlMembers } from '../globals-types.js'
import { pinNames } from '../pin-names.js'

type Call = (...args: unknown[]) => unknown
const current = (): Record<string, Call> => globalThis.process as unknown as Record<string, Call>
/** A forwarder named as the member it forwards to: a bundle renames the binding an anonymous function takes its name from. */
function forward (name: string): Call {
  const call: Call = (...args) => current()[name]!(...args)
  return pinNames({ call }, { call: name }).call
}

const proc = globalThis.process

// The emitter's layout, ending the program, signals and the working directory.
export const { _events, _eventsCount, _maxListeners, _exiting, exitCode } = proc as unknown as ProcessControlMembers
export const chdir = forward('chdir')
export const kill = forward('kill')
export const _kill = forward('_kill')
export const abort = forward('abort')
export const reallyExit = forward('reallyExit')
export const ref = forward('ref')
export const unref = forward('unref')

// Node's build, its user and its diagnostic report.
// `domain`, `_preload_modules` and `moduleLoadList` are Node's own members, which its type for the process leaves out.
const described = proc as typeof proc & { domain: null, _preload_modules: string[], moduleLoadList: string[] }
export const { execPath, release, versions, argv0, domain, _preload_modules, config, features, moduleLoadList, allowedNodeEnvironmentFlags, finalization, report } = described
export const setSourceMapsEnabled = forward('setSourceMapsEnabled')
export const getuid = forward('getuid')
export const geteuid = forward('geteuid')
export const getgid = forward('getgid')
export const getegid = forward('getegid')
export const getgroups = forward('getgroups')
export const setuid = forward('setuid')
export const seteuid = forward('seteuid')
export const setgid = forward('setgid')
export const setegid = forward('setegid')
export const setgroups = forward('setgroups')
export const initgroups = forward('initgroups')

// The standard streams, warnings, the clock and uncaught errors.
export const { stdout, stderr, stdin } = proc
export const emitWarning = forward('emitWarning')
export const uptime = forward('uptime')
export const hrtime = Object.assign(forward('hrtime'), { bigint: () => (current().hrtime as unknown as { bigint: () => bigint }).bigint() })
export const openStdin = forward('openStdin')
export const setUncaughtExceptionCaptureCallback = forward('setUncaughtExceptionCaptureCallback')
export const hasUncaughtExceptionCaptureCallback = forward('hasUncaughtExceptionCaptureCallback')
export const _fatalException = forward('_fatalException')
export const _rawDebug = forward('_rawDebug')

// CPU time and memory, what is pending, the module system's lookups and Node's internals.
export const cpuUsage = forward('cpuUsage')
export const threadCpuUsage = forward('threadCpuUsage')
export const resourceUsage = forward('resourceUsage')
export const availableMemory = forward('availableMemory')
export const constrainedMemory = forward('constrainedMemory')
export const getActiveResourcesInfo = forward('getActiveResourcesInfo')
export const _getActiveHandles = forward('_getActiveHandles')
export const _getActiveRequests = forward('_getActiveRequests')
export const binding = forward('binding')
// Set by the addon loader (addon/index.ts), which a bundle whose code names `dlopen` holds.
export const dlopen = forward('dlopen')
export const getBuiltinModule = forward('getBuiltinModule')
export const loadEnvFile = forward('loadEnvFile')
export const _linkedBinding = forward('_linkedBinding')
export const _debugProcess = forward('_debugProcess')
export const _debugEnd = forward('_debugEnd')
export const _startProfilerIdleNotifier = forward('_startProfilerIdleNotifier')
export const _stopProfilerIdleNotifier = forward('_stopProfilerIdleNotifier')
export const _tickCallback = forward('_tickCallback')

// The process's identity and the emitter's methods.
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

// Node builds `chdir` as an anonymous or a `wrappedChdir` function depending on how the process starts, so it takes the name of its key.
export default pinNames(proc, { chdir: 'chdir' })
