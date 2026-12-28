// What is said over the MessagePort of an input device the page serves (`inPage.devices`). The program sees an evdev
// device at the path, and a joystick device beside it where one is asked for. The kernel knows nothing of what feeds it.

/** One absolute axis, as `struct input_absinfo` has it. */
export interface AxisDescription {
  readonly code: number
  readonly min: number
  readonly max: number
  readonly fuzz?: number
  readonly flat?: number
  readonly resolution?: number
  readonly value?: number
}

export interface DeviceDescription {
  readonly name: string
  readonly bustype: number
  readonly vendor: number
  readonly product: number
  readonly version: number
  /** The `EV_KEY` codes it has. */
  readonly keys?: readonly number[]
  readonly axes?: readonly AxisDescription[]
  /** The `EV_REL` codes it has. */
  readonly relative?: readonly number[]
  /** The `FF_*` effects it plays: `FF_RUMBLE` is the one understood, with `FF_GAIN`. */
  readonly forceFeedback?: readonly number[]
  readonly properties?: readonly number[]
}

export interface PageDevice {
  /** `/dev/input/eventN`. */
  readonly path: string
  readonly port: MessagePort
  /** What is there at the start; nothing where not said, until an `add`. */
  readonly describe?: DeviceDescription
  /** `/dev/input/jsN`: the same device as Linux's joystick interface. */
  readonly joydev?: string
}

export type ToDevice =
  | { readonly type: 'add', readonly describe: DeviceDescription }
  | { readonly type: 'remove' }
  /** What changed since the last report, as [type, code, value] in a row; the kernel ends the report. */
  | { readonly type: 'report', readonly events: Int32Array }

export type FromDevice =
  /** A program holds the device open: it is worth feeding. `close` when none does any more. */
  | { readonly type: 'open' }
  | { readonly type: 'close' }
  | { readonly type: 'rumble', readonly effect: number, readonly strong: number, readonly weak: number, readonly length: number, readonly delay: number }
  | { readonly type: 'play', readonly effect: number, readonly count: number }
  | { readonly type: 'gain', readonly gain: number }

/** The most events of one report. */
export const REPORT_MOST = 256
