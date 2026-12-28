// Pongs for a server that does not read: one waits, the newest.

import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { pongSender } from '../websocket-pong.js'

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)

function setup () {
  const socket = Object.assign(new EventEmitter(), { writableNeedDrain: false })
  const sent: string[] = []
  const pong = pongSender(socket, (payload) => { sent.push(new TextDecoder().decode(payload)) })
  return { socket, sent, pong }
}

describe('pongSender', () => {
  it('answers every ping while the socket takes what is written', () => {
    const { sent, pong } = setup()
    for (const ping of ['a', 'b', 'c']) pong(bytes(ping))
    expect(sent).toEqual(['a', 'b', 'c'])
  })

  it('holds one pong, the newest, while the socket is full, and sends it when it drains', () => {
    const { socket, sent, pong } = setup()
    socket.writableNeedDrain = true
    for (let i = 0; i < 1000; i++) pong(bytes(String(i)))
    expect(sent).toEqual([])
    expect(socket.listenerCount('drain')).toBe(1)
    socket.writableNeedDrain = false
    socket.emit('drain')
    expect(sent).toEqual(['999'])
    pong(bytes('next'))
    expect(sent).toEqual(['999', 'next'])
  })
})
