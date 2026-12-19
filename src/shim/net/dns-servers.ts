// The list of servers a `Resolver` asks: what `setServers` accepts, and the text `getServers` gives back.
//
// `setServers` reads each string as Node's own code does (lib/internal/dns/utils.js): a bare IP, `host:port` for an IPv4
// address, `[v6]` or `[v6]:port` for an IPv6 one; anything else is `ERR_INVALID_IP_ADDRESS`. c-ares keeps what it was
// given in binary, so the list holds each address once (the first of two equal ones, port included), the text
// `getServers` gives is the address written the way the system writes one (`inet_ntop`), a port of 53 is left out,
// a zone suffix (`fe80::1%eth0`) is dropped, and a port past 65535 wraps. Port 0 is the default port, 53: Node's
// own call with `1.2.3.4:0` aborts the process, which no page may do.

import { invalidArgType } from '../arg-errors.js'
import { codedError } from '../node-errors.js'
import { isIP } from './isip.js'

export const DNS_PORT = 53

export interface Server {
  readonly address: string
  readonly port: number
  readonly family: 4 | 6
}

const IPV6_IN_BRACKETS = /^\[([^[\]]*)\]/
const ADDRESS_AND_PORT = /(^.+?)(?::(\d+))?$/

/** The eight 16-bit groups of an IPv6 address in any textual form, or `undefined` for text that is none. A zone suffix is ignored. */
function groupsOf (text: string): number[] | undefined {
  const zone = text.indexOf('%')
  const body = zone === -1 ? text : text.slice(0, zone)
  const halves = body.split('::')
  if (halves.length > 2) return undefined
  const words = (part: string): number[] | undefined => {
    if (part === '') return []
    const out: number[] = []
    const pieces = part.split(':')
    for (let index = 0; index < pieces.length; index++) {
      const piece = pieces[index] as string
      if (piece.includes('.')) {
        if (index !== pieces.length - 1) return undefined
        const octets = piece.split('.').map(Number)
        if (octets.length !== 4 || octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) return undefined
        out.push((octets[0] as number) * 256 + (octets[1] as number), (octets[2] as number) * 256 + (octets[3] as number))
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(piece)) return undefined
        out.push(parseInt(piece, 16))
      }
    }
    return out
  }
  const head = words(halves[0] as string)
  const tail = halves.length === 2 ? words(halves[1] as string) : []
  if (head === undefined || tail === undefined) return undefined
  if (halves.length === 1) return head.length === 8 ? head : undefined
  const missing = 8 - head.length - tail.length
  return missing < 1 ? undefined : [...head, ...new Array<number>(missing).fill(0), ...tail]
}

const hex = (word: number): string => word.toString(16)

/** `inet_ntop(AF_INET6)`: the longest run of zero groups becomes `::`, and `::a.b.c.d` and `::ffff:a.b.c.d` end in dotted form. */
function writeIPv6 (words: readonly number[]): string {
  let best = { base: -1, length: 0 }
  let current = { base: -1, length: 0 }
  for (let index = 0; index < 8; index++) {
    if (words[index] === 0) {
      if (current.base === -1) current = { base: index, length: 1 }
      else current.length++
      if (current.length > best.length) best = { ...current }
    } else {
      current = { base: -1, length: 0 }
    }
  }
  if (best.length < 2) best = { base: -1, length: 0 }
  let text = ''
  for (let index = 0; index < 8; index++) {
    if (best.base !== -1 && index >= best.base && index < best.base + best.length) {
      if (index === best.base) text += ':'
      continue
    }
    if (index !== 0) text += ':'
    if (index === 6 && best.base === 0 && (best.length === 6 || (best.length === 7 && words[7] !== 1) || (best.length === 5 && words[5] === 0xffff))) {
      const high = words[6] as number
      const low = words[7] as number
      text += `${String(high >> 8)}.${String(high & 255)}.${String(low >> 8)}.${String(low & 255)}`
      return text
    }
    text += hex(words[index] as number)
  }
  if (best.base !== -1 && best.base + best.length === 8) text += ':'
  return text
}

function serverOf (family: 4 | 6, address: string, port: number): Server | undefined {
  const wrapped = port % 65536
  const effective = wrapped === 0 ? DNS_PORT : wrapped
  if (family === 4) return { family, address, port: effective }
  const groups = groupsOf(address)
  return groups === undefined ? undefined : { family, address: writeIPv6(groups), port: effective }
}

/** One string of the list: Node's reading of it, or `undefined` for a string that is no server. */
function parseServer (text: string): Server | undefined {
  const bare = isIP(text)
  if (bare !== 0) return serverOf(bare, text, DNS_PORT)
  const bracketed = IPV6_IN_BRACKETS.exec(text)
  const inside = bracketed === null ? 0 : isIP(bracketed[1] as string)
  if (bracketed !== null && inside !== 0) {
    const digits = text.replace(ADDRESS_AND_PORT, '$2')
    return serverOf(inside, bracketed[1] as string, parseInt(digits, 10) || DNS_PORT)
  }
  const split = ADDRESS_AND_PORT.exec(text)
  if (split !== null) {
    const family = isIP(split[1] as string)
    if (family !== 0) return serverOf(family, split[1] as string, parseInt(split[2] ?? String(DNS_PORT), 10))
  }
  return undefined
}

/** `setServers`' argument as a list: Node's `ERR_INVALID_ARG_TYPE` for what is not a list of strings, `ERR_INVALID_IP_ADDRESS` for a string that is no server. */
export function parseServers (servers: unknown): Server[] {
  if (!Array.isArray(servers)) throw invalidArgType('servers', 'an instance of Array', servers)
  const list: Server[] = []
  servers.forEach((entry: unknown, index) => {
    if (typeof entry !== 'string') throw invalidArgType(`servers[${String(index)}]`, 'of type string', entry)
    const server = parseServer(entry)
    if (server === undefined) throw codedError(TypeError, 'ERR_INVALID_IP_ADDRESS', `Invalid IP address: ${entry}`)
    if (!list.some((kept) => kept.address === server.address && kept.port === server.port)) list.push(server)
  })
  return list
}

/** `getServers`' text for one server: the address, bracketed when IPv6 and followed by its port unless that is 53. */
export function formatServer (server: Server): string {
  if (server.port === DNS_PORT) return server.address
  return `${server.family === 6 ? `[${server.address}]` : server.address}:${String(server.port)}`
}
