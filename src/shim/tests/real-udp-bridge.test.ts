// The stand-in for the browser's UDP that programs run on in Node (support/real-udp-bridge.ts) reaches other computers where the scope asks for it.

import { createSocket } from 'node:dgram'
import { networkInterfaces } from 'node:os'
import { expect, it } from 'vitest'
import { bindViaRealUdp } from './support/real-udp-bridge.js'

const own = Object.values(networkInterfaces()).flatMap((all) => all ?? []).find((each) => each.family === 'IPv4' && !each.internal)?.address

it.skipIf(own === undefined)('a socket of the network scope hears the answer from an address that is not the loopback\'s', async () => {
  const server = createSocket('udp4')
  server.on('message', (data, from) => { server.send(data, from.port, from.address) })
  await new Promise<void>((resolve) => { server.bind(0, own!, resolve) })
  const socket = await bindViaRealUdp()({ port: 0, scope: 'network' })
  const writer = socket.writable.getWriter()
  await writer.write({ data: new Uint8Array([1, 2, 3]), address: own!, port: server.address().port, family: 'IPv4' })
  const { value } = await socket.readable.getReader().read()
  expect([value?.address, ...(value?.data ?? [])]).toEqual([own, 1, 2, 3])
  await socket.close()
  server.close()
})
