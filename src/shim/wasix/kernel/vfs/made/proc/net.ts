// `/proc/net`: the family's own sockets and the cards of the addresses the host knows.

import type { IpAddress } from '../../../../../wasi-p2/addresses.js'
import { inodeFor } from '../../../../../wasi/fds.js'
import { familyNet } from '../../../sockets/family.js'
import { cards, type Card } from '../../../sockets/netif.js'
import { Socket, SOCKET_STREAM } from '../../../sockets/socket.js'
import type { Kernel } from '../../../types.js'
import { file, folder, lines, type MadeDirectory, type MadeNode } from '../node.js'

/** An address as the kernel prints it: each 32-bit word of it in the computer's own (little) order. */
function hexAddress (address: IpAddress): string {
  const bytes: number[] = address.tag === 'ipv4'
    ? [...address.val]
    : address.val.flatMap((group) => [group >> 8, group & 0xff])
  let out = ''
  for (let i = 0; i < bytes.length; i += 4) out += bytes.slice(i, i + 4).reverse().map((b) => b.toString(16).padStart(2, '0')).join('')
  return out.toUpperCase()
}

const port = (value: number): string => value.toString(16).padStart(4, '0').toUpperCase()

interface Row { readonly local: string, readonly remote: string, readonly state: string, readonly uid: number, readonly inode: number }

/** Every socket of the family once, with the user of the process that holds it. */
function sockets (kernel: Kernel): Array<{ socket: Socket, uid: number }> {
  const seen = new Map<Socket, number>()
  for (const process of kernel.processes.values()) {
    for (const [, { file: open }] of process.fds.entries()) if (open instanceof Socket && !seen.has(open)) seen.set(open, process.credentials.uid)
  }
  return [...seen].map(([socket, uid]) => ({ socket, uid }))
}

function rows (kernel: Kernel, stream: boolean, family: 4 | 6): Row[] {
  const out: Row[] = []
  for (const { socket, uid } of sockets(kernel)) {
    if (socket.family !== family || (socket.filetype === SOCKET_STREAM) !== stream) continue
    if (!socket.isBound() && !socket.isListening()) continue
    const local = socket.localEndpoint()
    let remote = { address: family === 4 ? { tag: 'ipv4', val: [0, 0, 0, 0] } : { tag: 'ipv6', val: [0, 0, 0, 0, 0, 0, 0, 0] }, port: 0 } as ReturnType<Socket['localEndpoint']>
    let state = '07'
    if (socket.isListening()) state = '0A'
    else {
      try { remote = socket.peerEndpoint(); state = '01' } catch {}
    }
    out.push({
      local: `${hexAddress(local.address)}:${port(local.port)}`, remote: `${hexAddress(remote.address)}:${port(remote.port)}`,
      state, uid, inode: Number(inodeFor(`socket${out.length}${local.port}`) % 1000000000n)
    })
  }
  return out
}

function inetTable (stream: boolean, family: 4 | 6): MadeNode {
  return file((asker) => {
    const wide = family === 4 ? 8 : 32
    const head = `  sl  ${'local_address'.padEnd(wide + 5)} ${'rem_address'.padEnd(wide + 5)} st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode`
    return lines([head, ...rows(asker.kernel, stream, family).map((r, i) =>
      `${String(i).padStart(4)}: ${r.local} ${r.remote} ${r.state} 00000000:00000000 00:00000000 00000000 ${String(r.uid).padStart(5)} ${String(0).padStart(8)} ${r.inode} 1 0000000000000000 100 0 0 10 0`)])
  })
}

const PROTOCOLS = [
  'Ip: Forwarding DefaultTTL InReceives InDelivers OutRequests', 'Ip: 2 64 0 0 0',
  'Tcp: RtoAlgorithm RtoMin RtoMax MaxConn ActiveOpens PassiveOpens CurrEstab InSegs OutSegs RetransSegs', 'Tcp: 1 200 120000 -1 0 0 0 0 0 0',
  'Udp: InDatagrams NoPorts InErrors OutDatagrams RcvbufErrors SndbufErrors', 'Udp: 0 0 0 0 0 0'
]

export function netFolder (): MadeDirectory {
  return folder({
    tcp: inetTable(true, 4),
    tcp6: inetTable(true, 6),
    udp: inetTable(false, 4),
    udp6: inetTable(false, 6),
    unix: file((asker) => lines(['Num       RefCount Protocol Flags    Type St Inode Path',
      ...sockets(asker.kernel).filter(({ socket }) => socket.family === 'unix').map(({ socket }, i) =>
        `${'0'.repeat(16)}: 00000002 00000000 ${socket.isListening() ? '00010000' : '00000000'} ${socket.filetype === SOCKET_STREAM ? '0001' : '0002'} ${socket.isListening() ? '01' : '03'} ${1000 + i}`)])),
    dev: file(async (asker) => lines([
      'Inter-|   Receive                                                |  Transmit',
      ' face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed',
      ...(await cards(familyNet(asker.kernel))).map((card) => `${card.name.padStart(6)}: ${Array(16).fill('0').join(' ')}`)
    ])),
    route: file(async (asker) => lines(['Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT',
      ...(await cards(familyNet(asker.kernel))).filter((card) => card.name !== 'lo').map((card) => `${card.name}\t00000000\t00000000\t0001\t0\t0\t0\t00000000\t0\t0\t0`)])),
    fib_trie: file(async (asker) => {
      const own = (await cards(familyNet(asker.kernel))).flatMap((card) => card.addresses).filter(({ address }) => address.tag === 'ipv4')
      // Each address the computer holds as a leaf of its own, which is what a program that reads this looks for.
      const table = ['  +-- 0.0.0.0/0 3 0 5', ...own.flatMap(({ address }) => [`     |-- ${address.val.join('.')}`, '        /32 host LOCAL'])]
      return lines(['Main:', ...table, 'Local:', ...table])
    }),
    if_inet6: file(async (asker) => lines((await cards(familyNet(asker.kernel))).flatMap((card) => card.addresses.flatMap(({ address, prefix }) => address.tag !== 'ipv6'
      ? []
      : [`${address.val.map((g) => g.toString(16).padStart(4, '0')).join('')} ${card.index.toString(16).padStart(2, '0')} ${prefix.toString(16).padStart(2, '0')} ${card.name === 'lo' ? '10' : '00'} 80 ${card.name.padStart(8)}`])))),
    arp: file(() => 'IP address       HW type     Flags       HW address            Mask     Device\n'),
    snmp: file(() => lines(PROTOCOLS)),
    netstat: file(() => lines(['TcpExt: SyncookiesSent SyncookiesRecv', 'TcpExt: 0 0'])),
    sockstat: file((asker) => {
      const all = sockets(asker.kernel).map(({ socket }) => socket)
      const inet = all.filter((socket) => socket.family !== 'unix')
      return lines([`sockets: used ${all.length}`, `TCP: inuse ${inet.filter((s) => s.filetype === SOCKET_STREAM).length} orphan 0 tw 0 alloc 0 mem 0`, `UDP: inuse ${inet.filter((s) => s.filetype !== SOCKET_STREAM).length} mem 0`])
    })
  })
}
