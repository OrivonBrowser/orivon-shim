// A socket's options, by the numbers of `__wasi_sock_option`. What orivon.net can do is done where the option is set
// (no-delay, keep-alive, the buffers, the timeouts, linger); the rest is kept and read back as set.

export const Option = {
  NOOP: 0,
  REUSE_PORT: 1,
  REUSE_ADDR: 2,
  NO_DELAY: 3,
  DONT_ROUTE: 4,
  ONLY_V6: 5,
  BROADCAST: 6,
  MULTICAST_LOOP_V4: 7,
  MULTICAST_LOOP_V6: 8,
  PROMISCUOUS: 9,
  LISTENING: 10,
  LAST_ERROR: 11,
  KEEP_ALIVE: 12,
  LINGER: 13,
  OOB_INLINE: 14,
  RECV_BUF_SIZE: 15,
  SEND_BUF_SIZE: 16,
  RECV_LOWAT: 17,
  SEND_LOWAT: 18,
  RECV_TIMEOUT: 19,
  SEND_TIMEOUT: 20,
  CONNECT_TIMEOUT: 21,
  ACCEPT_TIMEOUT: 22,
  TTL: 23,
  MULTICAST_TTL_V4: 24,
  TYPE: 25,
  PROTO: 26
} as const

const FLAGS: ReadonlySet<number> = new Set([
  Option.REUSE_PORT, Option.REUSE_ADDR, Option.NO_DELAY, Option.DONT_ROUTE, Option.ONLY_V6, Option.BROADCAST,
  Option.MULTICAST_LOOP_V4, Option.MULTICAST_LOOP_V6, Option.PROMISCUOUS, Option.LISTENING, Option.KEEP_ALIVE,
  Option.OOB_INLINE
])
const SIZES: ReadonlySet<number> = new Set([
  Option.RECV_BUF_SIZE, Option.SEND_BUF_SIZE, Option.RECV_LOWAT, Option.SEND_LOWAT, Option.TTL, Option.MULTICAST_TTL_V4
])
const TIMES: ReadonlySet<number> = new Set([
  Option.LINGER, Option.RECV_TIMEOUT, Option.SEND_TIMEOUT, Option.CONNECT_TIMEOUT, Option.ACCEPT_TIMEOUT
])

/** What a buffer option holds, whatever a program asks for: never less than a segment, never a heap's worth. */
export const LEAST_BUFFER = 4096
export const MOST_BUFFER = 4 * 1024 * 1024
export const DEFAULT_BUFFER = 256 * 1024

/** Where the address of the card `IP_MULTICAST_IF` chose by index is kept, apart from the address it was given. */
export const MULTICAST_CARD = '0:32:card'

/** What TTL reads before a program sets it. */
export const DEFAULT_TTL = 64n

export const isFlagOption = (option: number): boolean => FLAGS.has(option)
export const isSizeOption = (option: number): boolean => SIZES.has(option)
export const isTimeOption = (option: number): boolean => TIMES.has(option)

export class SocketOptions {
  readonly flags = new Set<number>([Option.MULTICAST_LOOP_V4, Option.MULTICAST_LOOP_V6])
  readonly sizes = new Map<number, bigint>([
    [Option.RECV_BUF_SIZE, BigInt(DEFAULT_BUFFER)], [Option.SEND_BUF_SIZE, BigInt(DEFAULT_BUFFER)],
    [Option.RECV_LOWAT, 1n], [Option.SEND_LOWAT, 1n], [Option.MULTICAST_TTL_V4, 1n]
  ])

  /** What `setsockopt` kept that has no field of its own, by level and name (sockopt.ts). */
  readonly kept = new Map<string, number | Uint8Array>()

  /** The interface `SO_BINDTODEVICE` or `SO_BINDTOIFINDEX` keeps the socket to, by its index: 0 for any, 1 the loopback. */
  device = 0

  /** Nanoseconds; absent is none, which for a timeout means wait for ever. */
  readonly times = new Map<number, bigint>()

  copy (): SocketOptions {
    const out = new SocketOptions()
    out.flags.clear()
    for (const flag of this.flags) out.flags.add(flag)
    for (const [option, value] of this.sizes) out.sizes.set(option, value)
    for (const [option, value] of this.times) out.times.set(option, value)
    for (const [option, value] of this.kept) out.kept.set(option, value)
    out.device = this.device
    return out
  }

  /** Whether the socket hears this computer alone, whatever address it is bound to. */
  get onLoopbackDevice (): boolean { return this.device === 1 }

  flag (option: number): boolean { return this.flags.has(option) }

  setFlag (option: number, on: boolean): void {
    if (on) this.flags.add(option)
    else this.flags.delete(option)
  }

  buffer (option: number): number {
    const value = Number(this.sizes.get(option))
    return Math.min(MOST_BUFFER, Math.max(LEAST_BUFFER, value))
  }

  /** The TTL the program set, where it is one a packet can carry; absent leaves it to the computer. */
  ttl (): number | undefined {
    const value = Number(this.sizes.get(Option.TTL))
    return value >= 1 && value <= 255 ? value : undefined
  }

  milliseconds (option: number): number | undefined {
    const value = this.times.get(option)
    return value === undefined || value === 0n ? undefined : Number(value) / 1e6
  }
}
