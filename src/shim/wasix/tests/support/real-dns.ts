// `orivon.net.resolve` over the name servers of this computer, for programs run by hand: each answer of Node's resolver
// written back as the record's data on the wire.

import { Resolver } from 'node:dns/promises'
import type { DnsRecord } from '../../kernel/browser-members.js'
import { counted, long, name, text, TYPE, word } from './fake-dns.js'

const resolver = new Resolver({ timeout: 2000, tries: 2 })

/** The eight groups of an IPv6 address, `::` filled in. */
function groups (address: string): number[] {
  const [head = '', tail] = address.split('::')
  const parts = (of: string): number[] => of.split(':').filter((g) => g !== '').map((g) => parseInt(g, 16))
  const [first, last] = [parts(head), parts(tail ?? '')]
  return tail === undefined ? first : [...first, ...new Array<number>(8 - first.length - last.length).fill(0), ...last]
}

const ASK: Readonly<Record<number, (host: string) => Promise<number[][]>>> = {
  [TYPE.A]: async (host) => (await resolver.resolve4(host)).map((a) => a.split('.').map(Number)),
  [TYPE.AAAA]: async (host) => (await resolver.resolve6(host)).map((a) => groups(a).flatMap(word)),
  [TYPE.NS]: async (host) => (await resolver.resolveNs(host)).map(name),
  [TYPE.CNAME]: async (host) => (await resolver.resolveCname(host)).map(name),
  [TYPE.PTR]: async (host) => (await resolver.resolvePtr(host)).map(name),
  [TYPE.MX]: async (host) => (await resolver.resolveMx(host)).map((r) => [...word(r.priority), ...name(r.exchange)]),
  [TYPE.TXT]: async (host) => (await resolver.resolveTxt(host)).map((r) => r.flatMap(counted)),
  [TYPE.SRV]: async (host) => (await resolver.resolveSrv(host)).map((r) => [...word(r.priority), ...word(r.weight), ...word(r.port), ...name(r.name)]),
  [TYPE.NAPTR]: async (host) => (await resolver.resolveNaptr(host)).map((r) => [...word(r.order), ...word(r.preference), ...counted(r.flags), ...counted(r.service), ...counted(r.regexp), ...name(r.replacement)]),
  [TYPE.SOA]: async (host) => {
    const r = await resolver.resolveSoa(host)
    return [[...name(r.nsname), ...name(r.hostmaster), ...[r.serial, r.refresh, r.retry, r.expire, r.minttl].flatMap(long)]]
  },
  [TYPE.CAA]: async (host) => (await resolver.resolveCaa(host)).map(({ critical, ...rest }) => {
    const [[tag, value] = ['', '']] = Object.entries(rest).filter(([key]) => key !== 'type') as Array<[string, string]>
    return [critical, ...counted(tag), ...text(value)]
  })
}

export async function realResolve ({ hostname, type }: { hostname: string, type: number }): Promise<readonly DnsRecord[]> {
  const ask = ASK[type]
  if (ask === undefined) return []
  try {
    return (await ask(hostname)).map((data) => ({ name: hostname, type, ttl: 60, data: Uint8Array.from(data) }))
  } catch (error) {
    const { code, message } = error as NodeJS.ErrnoException
    if (code === 'ENODATA') return []
    throw Object.assign(new Error(message), { code: 'unreachable', platformCode: code })
  }
}
