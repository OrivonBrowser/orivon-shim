// A pseudo terminal whose master writes and never reads holds a bounded amount, as Linux's does: the echo it has no room
// for is dropped, and an end of file counts like a byte.

import { expect, it, vi } from 'vitest'
import { Pty } from '../kernel/pty/pair.js'
import { QUEUE_MOST } from '../kernel/pty/discipline.js'
import type { Kernel } from '../kernel/types.js'

const made = (): Pty => new Pty({} as Kernel, 0, vi.fn())

it('drops the echo nobody reads', () => {
  const pty = made()
  for (let index = 0; index < 100_000; index++) {
    pty.tty.discipline.receive(0x78)
    pty.tty.discipline.receive(0x7f)
  }
  expect(pty.buffered).toBeLessThan(QUEUE_MOST + 16)
})

it('is full of ends of file too', () => {
  const { discipline } = made().tty
  let typed = 0
  while (!discipline.full && typed <= QUEUE_MOST) {
    discipline.receive(4)
    typed++
  }
  expect(typed).toBe(QUEUE_MOST)
})
