/// <reference path="../polyfill-packages.d.ts" />
// `os` module target (module-map.ts): os-browserify's answers, with platform(),
// type() and arch() agreeing with `process` (node-identity.ts), homedir()
// and tmpdir() moved to the virtual root every other Node-shaped path agrees
// on (virtual-root.ts), and cpus() sized from the browser's own core count
// rather than os-browserify's empty array, since `os.cpus().length` is how
// Node code sizes a worker pool. userInfo(), version() and machine() answer
// fixed Linux x64 placeholders that agree with those; getPriority() and
// setPriority() check their arguments as Node does and keep no priority;
// `constants` and `devNull` are Node 24's Linux x64 values (os-constants.ts).

import browserOs from 'os-browserify/browser.js'
import { nodeModule } from './module-proxy.js'
import { NODE_IDENTITY } from '../node-identity.js'
import { VIRTUAL_ROOT, VIRTUAL_TMPDIR } from '../virtual-root.js'
import { invalidArgType, outOfRangeError } from '../arg-errors.js'
import { Buffer } from './buffer.js'
import { constants, devNull, type OsConstants } from './os-constants.js'
import { registerPart } from './process-slots.js'
import { orivonIfAny } from '../orivon-global.js'
import type { LookupAddress } from '../../contracts/handles.js'
import { pinNames } from '../pin-names.js'
import { USER } from '../user.js'

export const EOL = browserOs.EOL
export function arch (): 'x64' { return NODE_IDENTITY.arch }
export const endianness = browserOs.endianness
export const hostname = browserOs.hostname
export function platform (): 'linux' { return NODE_IDENTITY.platform }
export function type (): 'Linux' { return NODE_IDENTITY.osType }
/** Seconds since the page or Worker started, as `process.uptime()` counts them: a page cannot read the computer's. */
export function uptime (): number { return performance.now() / 1000 }

export function homedir (): string { return VIRTUAL_ROOT }
export function tmpdir (): string { return VIRTUAL_TMPDIR }

export function availableParallelism (): number {
  return Math.max(1, globalThis.navigator?.hardwareConcurrency ?? 1)
}

/** One entry per core, with the model and timings Node would read from the OS left unknown. */
export function cpus (): Array<{ model: string, speed: number, times: { user: number, nice: number, sys: number, idle: number, irq: number } }> {
  return Array.from({ length: availableParallelism() }, () => ({ model: '', speed: 0, times: { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 } }))
}

export { constants, devNull }

/** What `uname -m` prints for the arch `arch()` reports. */
const MACHINE = { x64: 'x86_64' } as const

/** `uname -v` of a Linux kernel, as a fixed placeholder: a page has no kernel to read it from. */
const KERNEL_VERSION = '#1 SMP PREEMPT_DYNAMIC'

/** A fixed kernel release, as `uname -r` prints one. */
export function release (): string { return '6.8.0' }

/** Node answers three load averages on every system, and three zeros on one that keeps none (Windows). */
export function loadavg (): number[] { return [0, 0, 0] }

type HeapMemory = { usedJSHeapSize: number, jsHeapSizeLimit: number }
const heapMemory = (): HeapMemory | undefined => (performance as unknown as { memory?: HeapMemory }).memory
const deviceBytes = (): number => {
  const device = (globalThis.navigator as unknown as { deviceMemory?: number } | undefined)?.deviceMemory
  return typeof device === 'number' ? Math.floor(device * 2 ** 30) : Number.MAX_SAFE_INTEGER
}

/** The memory a program here can use: the engine's heap limit where Chromium tells it, else the device's as the browser rounds it. */
export function totalmem (): number { return heapMemory()?.jsHeapSizeLimit ?? deviceBytes() }

/** What `totalmem()` leaves unused, as `process.availableMemory()` counts it. */
export function freemem (): number {
  const heap = heapMemory()
  return heap === undefined ? deviceBytes() : Math.max(0, heap.jsHeapSizeLimit - heap.usedJSHeapSize)
}

interface InterfaceAddress {
  address: string
  netmask: string
  family: 'IPv4' | 'IPv6'
  mac: string
  internal: boolean
  cidr: string
  scopeid?: number
}

/** How often a program that polls the interfaces, to notice another network, is allowed to reach the browser. */
const ASK_AGAIN_MS = 5_000

/** The computer's addresses as the browser last answered them. */
let found: readonly LookupAddress[] | undefined
let answeredAt = 0
let asking = false
let watching = false

/**
 * Asks the browser for the computer's addresses, which answers later than `networkInterfaces()` must. Only a site with
 * a permission to listen on the network is told them, so without one nothing is asked, and a later call looks again.
 * An answer is asked for again by a later call, and when the page comes online.
 */
function askInterfaces (): void {
  const orivon = orivonIfAny()
  if (asking || typeof orivon?.net?.localAddresses !== 'function') return
  if (!watching) {
    watching = true
    globalThis.addEventListener?.('online', () => { answeredAt = 0; askInterfaces() })
  }
  if (found !== undefined && Date.now() - answeredAt < ASK_AGAIN_MS) return
  asking = true
  void (async () => {
    const grants = await orivon.app.grants()
    if (grants.some((grant) => grant.capability === 'tcp.listen.network' || grant.capability === 'udp.bind.network')) {
      found = await orivon.net.localAddresses()
      answeredAt = Date.now()
    } else found = undefined
  })().catch(() => {}).finally(() => { asking = false })
}

/**
 * The loopback interface, and once the browser has answered, one interface `eth0` with the computer's other addresses.
 * The browser gives no interface name, netmask or hardware address, so those are plain ones.
 */
export function networkInterfaces (): Record<string, InterfaceAddress[]> {
  askInterfaces()
  const mac = '00:00:00:00:00:00'
  const interfaces: Record<string, InterfaceAddress[]> = {
    lo: [
      { address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', mac, internal: true, cidr: '127.0.0.1/8' },
      { address: '::1', netmask: 'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', family: 'IPv6', mac, internal: true, cidr: '::1/128', scopeid: 0 }
    ]
  }
  if (found !== undefined && found.length > 0) {
    interfaces.eth0 = found.map(({ address, family }) => family === 'IPv4'
      ? { address, netmask: '255.255.255.0', family, mac, internal: false, cidr: `${address}/24` }
      : { address, netmask: 'ffff:ffff:ffff:ffff::', family, mac, internal: false, cidr: `${address}/64`, scopeid: 0 })
  }
  return interfaces
}

export function machine (): 'x86_64' { return MACHINE[NODE_IDENTITY.arch] }
export function version (): string { return KERNEL_VERSION }

/** The user every app runs as: not root, with the virtual root as its home and the POSIX shell. */

/** The Buffer this package hands out, which is not the type of the platform's own. */
type ShimBuffer = InstanceType<typeof Buffer>

export interface UserInfo<T extends string | ShimBuffer = string> {
  uid: number
  gid: number
  username: T
  homedir: T
  shell: T
}

export function userInfo (options: { encoding: 'buffer' }): UserInfo<ShimBuffer>
export function userInfo (options?: { encoding?: string | null } | null): UserInfo
/**
 * Node reads `options.encoding` only from an object: any other argument is the default, `utf8`. `'buffer'` returns
 * Buffers, any other encoding Buffer knows encodes the text (names are case-insensitive), and one it does not know
 * leaves the text as it is, as Node's own parse of an unknown name does.
 */
export function userInfo (options?: { encoding?: unknown } | null): UserInfo | UserInfo<ShimBuffer> {
  const requested = typeof options === 'object' && options !== null && typeof options.encoding === 'string' ? options.encoding.toLowerCase() : 'utf8'
  const encode = (text: string): string | ShimBuffer => {
    if (requested === 'buffer') return Buffer.from(text, 'utf8')
    // base64url is base64 with two letters swapped and no padding.
    if (requested === 'base64url') return Buffer.from(text, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    return Buffer.isEncoding(requested) ? Buffer.from(text, 'utf8').toString(requested as BufferEncoding) : text
  }
  const info = Object.create(null) as UserInfo<string | ShimBuffer>
  info.uid = USER.uid
  info.gid = USER.gid
  info.username = encode(USER.username)
  info.homedir = encode(homedir())
  info.shell = encode(USER.shell)
  return info as UserInfo
}

/** Node's validateInt32: a number, an integer, and within the range. */
function checkInt32 (value: unknown, name: string, min = -2147483648, max = 2147483647): asserts value is number {
  if (typeof value !== 'number') throw invalidArgType(name, 'of type number', value)
  if (!Number.isInteger(value)) throw outOfRangeError(name, 'an integer', value)
  if (value < min || value > max) throw outOfRangeError(name, `>= ${String(min)} && <= ${String(max)}`, value)
}

/** The scheduling priority of a process: always the normal one, as a page has no process of its own to ask. */
export function getPriority (pid?: number): number {
  if (pid !== undefined) checkInt32(pid, 'pid')
  return constants.priority.PRIORITY_NORMAL
}

/** Takes `(priority)` for this process or `(pid, priority)`, and checks both as Node does; nothing is kept. */
export function setPriority (pid: number, priority?: number): void {
  if (priority === undefined) {
    priority = pid
    pid = 0
  }
  checkInt32(pid, 'pid')
  checkInt32(priority, 'priority', -20, 19)
}

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/os.js'

const known = {
  EOL, arch, availableParallelism, cpus, endianness, freemem, getPriority, homedir, hostname, loadavg, machine,
  networkInterfaces, platform, release, setPriority, tmpdir, totalmem, type, uptime, userInfo, version
}

// Node defines these three as read-only, enumerable and configurable, and `constants` as permanent too; `known` is
// this module's own object, so each is defined with the attributes Node reports for it.
// orivon:locked-global -- `known` is the `os` module object an app imports, never a page global; Node defines `os.EOL` read-only and configurable
Object.defineProperty(known, 'EOL', { value: EOL, writable: false, enumerable: true, configurable: true })
// orivon:locked-global -- `known` is the `os` module object an app imports, never a page global; Node defines `os.constants` read-only and permanent
Object.defineProperty(known, 'constants', { value: constants, writable: false, enumerable: true, configurable: false })
// orivon:locked-global -- `known` is the `os` module object an app imports, never a page global; Node defines `os.devNull` read-only and configurable
Object.defineProperty(known, 'devNull', { value: devNull, writable: false, enumerable: true, configurable: true })

registerPart('os', known)

// A bundle renames a binding (`ok` becomes `ok2`, a letter when minified), so each name is pinned as Node has it.
export default pinNames(nodeModule('os', known as typeof known & { readonly constants: OsConstants, readonly devNull: string }), {
  arch: 'arch',
  availableParallelism: 'availableParallelism',
  cpus: 'cpus',
  endianness: 'endianness',
  freemem: 'freemem',
  getPriority: 'getPriority',
  homedir: 'homedir',
  hostname: 'hostname',
  loadavg: 'loadavg',
  machine: 'getMachine',
  networkInterfaces: 'networkInterfaces',
  platform: 'platform',
  release: 'getOSRelease',
  setPriority: 'setPriority',
  tmpdir: 'tmpdir',
  totalmem: 'totalmem',
  type: 'getOSType',
  uptime: 'uptime',
  userInfo: 'userInfo',
  version: 'getOSVersion'
})
