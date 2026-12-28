// A PAC script, and the automatic detection of one. The script comes from an `http`, `https` or `data:` address,
// fetched straight, and is run where it reaches nothing of the page (pac-run.ts): as in Chromium, whoever answers for
// the script chooses a proxy and no more. It has the standard functions. `dnsResolve` cannot wait, so, as Chromium's
// tracing resolver does, a run is stopped at a name not yet looked up, the name is looked up and the script runs again.
// `auto_detect` asks `http://wpad/wpad.dat`; where nothing answers, the route is the ordinary one.

import { parsePac, runPac, type PacTree } from './pac-run.js'
import { addressBytes, inNetwork, parsePacResult, type ProxyServer } from './proxy-rules.js'
import { percentText } from './data-url.js'

export interface PacDeps {
  /** The first IPv4 address of `host`, or `null`. */
  readonly lookup: (host: string) => Promise<string | null>
  /** The text at an `http` or `https` address, asked for straight. Rejects where nothing answers. */
  readonly fetch: (url: string) => Promise<string>
}

export type FindProxy = (url: URL) => Promise<readonly ProxyServer[]>

const MAX_RUNS = 30
const STOPPED = Symbol('a name to look up')
const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']

/** The text of a `data:` address. */
export function dataText (address: string): string {
  const match = /^data:([^,]*),(.*)$/s.exec(address)
  if (match === null) throw new TypeError('not a data address')
  return /;base64\s*$/i.test(match[1]!) ? atob(match[2]!) : percentText(match[2]!)
}

const within = (now: number, from: number, to: number): boolean => from <= to ? now >= from && now <= to : now >= from || now <= to

/** `weekdayRange`, `timeRange` and `dateRange`, whose last argument may be `"GMT"`. */
function clocks (now: () => Date): Record<string, (...args: unknown[]) => boolean> {
  const read = (args: unknown[]): { given: unknown[], at: { day: number, date: number, month: number, year: number, hour: number, minute: number, second: number } } => {
    const gmt = String(args.at(-1)).toUpperCase() === 'GMT'
    const d = now()
    const at = gmt
      ? { day: d.getUTCDay(), date: d.getUTCDate(), month: d.getUTCMonth(), year: d.getUTCFullYear(), hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds() }
      : { day: d.getDay(), date: d.getDate(), month: d.getMonth(), year: d.getFullYear(), hour: d.getHours(), minute: d.getMinutes(), second: d.getSeconds() }
    return { given: gmt ? args.slice(0, -1) : args, at }
  }
  return {
    weekdayRange: (...args) => {
      const { given, at } = read(args)
      const from = DAYS.indexOf(String(given[0]))
      const to = given.length > 1 ? DAYS.indexOf(String(given[1])) : from
      return from >= 0 && to >= 0 && within(at.day, from, to)
    },
    timeRange: (...args) => {
      const { given, at } = read(args)
      const n = given.map(Number)
      const time = at.hour * 3600 + at.minute * 60 + at.second
      if (n.length === 1) return at.hour === n[0]
      if (n.length === 2) return within(time, n[0]! * 3600, n[1]! * 3600 + 3599)
      if (n.length === 4) return within(time, n[0]! * 3600 + n[1]! * 60, n[2]! * 3600 + n[3]! * 60 + 59)
      return n.length === 6 && within(time, n[0]! * 3600 + n[1]! * 60 + n[2]!, n[3]! * 3600 + n[4]! * 60 + n[5]!)
    },
    dateRange: (...args) => {
      const { given, at } = read(args)
      const parts = given.map((value) => {
        const month = MONTHS.indexOf(String(value))
        if (month >= 0) return { kind: 'month', value: month }
        const number = Number(value)
        return number > 31 ? { kind: 'year', value: number } : { kind: 'date', value: number }
      })
      const order = ['year', 'month', 'date']
      const value = (list: typeof parts): number => order.reduce((total, kind) => {
        const found = list.find((part) => part.kind === kind)
        return found === undefined ? total : total * 10000 + found.value
      }, 0)
      const present = (list: typeof parts): number => value(order.filter((kind) => list.some((part) => part.kind === kind)).map((kind) => ({ kind, value: at[kind as 'year' | 'month' | 'date'] })))
      if (parts.length === 1) return value(parts) === present(parts)
      const half = parts.length / 2
      return within(present(parts.slice(0, half)), value(parts.slice(0, half)), value(parts.slice(half)))
    }
  }
}

/** Whether `text` is what `pattern` says, `*` standing for any run of characters and `?` for one. Only the last `*` is ever tried again. */
function globMatches (text: string, pattern: string): boolean {
  let at = 0
  let next = 0
  /** The last `*`, and where in the text it is being tried. */
  let star = -1
  let from = 0
  while (at < text.length) {
    if (pattern[next] === '*') {
      star = next++
      from = at
    } else if (next < pattern.length && (pattern[next] === '?' || pattern[next] === text[at])) {
      at++
      next++
    } else if (star !== -1) {
      next = star + 1
      at = ++from
    } else return false
  }
  while (pattern[next] === '*') next++
  return next === pattern.length
}

/** The functions a PAC script finds, `resolve` answering `dnsResolve`. */
function functions (resolve: (host: string) => string | null, now: () => Date): Record<string, unknown> {
  const isInNet = (host: string, network: string, mask: string): boolean => {
    const address = addressBytes(resolve(String(host)) ?? '')
    const net = addressBytes(String(network))
    const bits = addressBytes(String(mask))?.reduce((total, byte) => total + byte.toString(2).split('1').length - 1, 0)
    return address !== undefined && net !== undefined && bits !== undefined && inNetwork(address, net, bits)
  }
  return {
    isPlainHostName: (host: string) => !String(host).includes('.'),
    dnsDomainIs: (host: string, domain: string) => String(host).endsWith(String(domain)),
    localHostOrDomainIs: (host: string, full: string) => host === full || (!String(host).includes('.') && String(full).startsWith(`${String(host)}.`)),
    isResolvable: (host: string) => resolve(String(host)) !== null,
    dnsResolve: (host: string) => resolve(String(host)),
    isInNet,
    convert_addr: (address: string) => (addressBytes(String(address)) ?? []).reduce((total, byte) => total * 256 + byte, 0),
    // A page cannot ask which address the computer has.
    myIpAddress: () => '127.0.0.1',
    dnsDomainLevels: (host: string) => String(host).split('.').length - 1,
    shExpMatch: (text: string, pattern: string) => globMatches(String(text), String(pattern)),
    alert: () => {},
    ...clocks(now)
  }
}

/** The `FindProxyForURL` of `script`. */
export function pacFinder (script: string, deps: PacDeps, now: () => Date = () => new Date()): FindProxy {
  const looked = new Map<string, string | null>()
  let tree: PacTree | undefined
  return async (url) => {
    const host = url.hostname.replace(/^\[|\]$/g, '')
    // Chromium gives a script no path of a secure address.
    const address = url.protocol === 'https:' || url.protocol === 'wss:' ? `${url.protocol}//${url.host}/` : `${url.protocol}//${url.host}${url.pathname}${url.search}`
    for (let runs = 0; runs < MAX_RUNS; runs++) {
      let missing: string | undefined
      const resolve = (name: string): string | null => {
        if (addressBytes(name) !== undefined) return name
        const known = looked.get(name)
        if (known !== undefined) return known
        missing = name
        throw STOPPED
      }
      const names = functions(resolve, now)
      let answer: unknown
      try {
        answer = runPac(tree ??= parsePac(script), names, address, host)
      } catch (error) {
        if (missing === undefined) throw error
      }
      // A script that caught the stop itself runs again all the same.
      if (missing === undefined) return parsePacResult(answer)
      looked.set(missing, await deps.lookup(missing))
    }
    throw new Error('the PAC script looks up too many names')
  }
}

export const WPAD = 'http://wpad/wpad.dat'
