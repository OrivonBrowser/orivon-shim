// An open input device (../kernel/input/) whose program does not keep up, or takes back an effect that plays.

import { describe, expect, it } from 'vitest'
import { EventFile } from '../kernel/input/event-file.js'
import { JoystickFile } from '../kernel/input/joystick-file.js'
import type { FromDevice } from '../kernel/input/protocol.js'
import { apply, deviceOf, type DeviceState } from '../kernel/input/state.js'
import type { Call } from '../kernel/types.js'

const EV_KEY = 1
const EV_ABS = 3
const BTN_A = 0x130
const FF_RUMBLE = 0x50
const device = (): DeviceState => deviceOf({ name: 'pad', bustype: 3, vendor: 1, product: 2, version: 1, keys: [BTN_A], axes: [{ code: 0, min: -100, max: 100 }], forceFeedback: [FF_RUMBLE] }) as DeviceState
const told: FromDevice[] = []
const opener = { opened: () => {}, closed: () => {}, steadyMs: () => performance.now(), tell: (message: FromDevice) => { told.push(message) } }

describe('an open input device', () => {
  it('tells a joystick\'s reader that fell behind everything anew, so that no button stays down', async () => {
    const state = device()
    const file = new JoystickFile(state, opener, 0)
    const call = { wait: async (_on: unknown, check: () => unknown) => check() } as unknown as Call
    file.report(apply(state, Int32Array.of(EV_KEY, BTN_A, 1)) ?? [])
    await file.read(call, 8 * 100)
    file.report(apply(state, Int32Array.of(EV_KEY, BTN_A, 0)) ?? [])
    for (let at = 1; at <= 1100; at++) file.report(apply(state, Int32Array.of(EV_ABS, 0, at % 100)) ?? [])
    const bytes = await file.read(call, 8 * 2000)
    const records = Array.from({ length: bytes.length / 8 }, (_, at) => ({ value: new DataView(bytes.buffer).getInt16(at * 8 + 4, true), type: bytes[at * 8 + 6], number: bytes[at * 8 + 7] }))
    expect(records).toContainEqual({ value: 0, type: 0x81, number: 0 })
    expect(records.at(-1)?.type).toBe(2)
  })

  it('stops an effect that the program removes while it plays', () => {
    const file = new EventFile(device(), opener, 0)
    const memory = new Uint8Array(64)
    const view = new DataView(memory.buffer)
    view.setUint16(0, FF_RUMBLE, true)
    view.setInt16(2, -1, true)
    const call = { memory: { bytes: (at: number, length: number) => memory.subarray(at, at + length) } } as unknown as Call
    expect(file.ioctl(call, 0x402c4580, 0)).toBe(0)
    told.length = 0
    expect(file.ioctl(call, 0x40044581, 0)).toBe(0)
    expect(told).toEqual([{ type: 'play', effect: 0, count: 0 }])
  })
})
