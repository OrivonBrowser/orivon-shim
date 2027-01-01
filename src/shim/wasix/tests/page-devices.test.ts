// An input device the page serves (fixtures/page-devices.c): what a program is told of it, what it reads, and what the
// page is told back.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { DeviceDescription, FromDevice, ToDevice } from '../kernel/input/protocol.js'
import { fixture, type FixtureBuild } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 60_000)

const PAD: DeviceDescription = {
  name: 'A pad', bustype: 3, vendor: 0x045e, product: 0x028e, version: 0x0114,
  keys: [0x130, 0x131],
  axes: [{ code: 0, min: -32768, max: 32767, flat: 128 }],
  forceFeedback: [0x50]
}

describe.each<FixtureBuild>(['exceptions', 'asyncify'])('an input device the page serves, %s build', (build) => {
  it('is listed, read, rumbled, taken away and given back', async () => {
    const { port1, port2 } = new MessageChannel()
    const seen: string[] = []
    const send = (message: ToDevice): void => { port2.postMessage(message) }
    port2.onmessage = ({ data }: MessageEvent<FromDevice>) => {
      seen.push(data.type === 'rumble' ? `rumble ${data.strong} ${data.weak} ${data.length}` : data.type === 'play' ? `play ${data.effect} ${data.count}` : data.type)
      if (data.type === 'play' && data.count === 1) send({ type: 'report', events: Int32Array.of(1, 0x130, 1, 3, 0, 32767, 1, 0x131, 0) })
      if (data.type === 'play' && data.count === 3) send({ type: 'report', events: Int32Array.of(1, 0x131, 1) })
      if (data.type === 'play' && data.count === 2) {
        send({ type: 'report', events: Int32Array.of(1, 0x130, 0) })
        send({ type: 'remove' })
        setTimeout(() => { send({ type: 'add', describe: PAD }) }, 200)
      }
    }
    const result = await runProgram(fixture('page-devices', build), {
      guestSource, net: false, devices: [{ path: '/dev/input/event0', joydev: '/dev/input/js0', port: port1, describe: PAD }]
    })
    expect(result.stderr).toBe('')
    expect(result.stdout).toBe([
      'event0: char 1, 13:64',
      '/dev/input: event0 js0',
      'name 6: A pad',
      'version 10001, id 3 045e 028e 0114',
      'types key 1 abs 1 ff 1, south 1 east 1, rumble 1',
      'x 0 -32768 32767 flat 128',
      'no axis: -1 1',
      'nothing: -1 1',
      'js axes 1 buttons 2 first 130',
      'js 129 0 0',
      'js 129 1 0',
      'js 130 0 0',
      'upload 0 id 0',
      'event 1 304 1',
      'event 3 0 32767',
      'event 0 0 0',
      'js 1 0 1',
      'js 2 0 32767',
      'now x 32767, south held 1',
      'event 1 304 0',
      'event 0 0 0',
      'gone: -1 1, hangup 1',
      'deleted event0',
      'deleted js0',
      'created event0',
      'created js0',
      '/dev/input: event0 js0',
      'again: 1',
      'event 1 305 1',
      'event 0 0 0',
      'still gone: -1 1',
      ''
    ].join('\n'))
    expect(result.code).toBe(0)
    // The last two were sent just before the program ended, over another port than its end is told on.
    await vi.waitFor(() => { expect(seen).toEqual(['open', 'rumble 49152 16384 500', 'play 0 1', 'play 0 2', 'rumble 49152 16384 500', 'play 0 3', 'play 0 0', 'play 0 0', 'close']) })
    port2.close()
  })
})
