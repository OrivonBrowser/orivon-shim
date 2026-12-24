// One terminal, the page's or a pseudo one: its line discipline, size and the group in front. Its open files hear of
// changes through it.

import { Changes } from '../changes.js'
import type { Kernel, TerminalSize } from '../types.js'
import { signalForeground, signalResized } from './control.js'
import { LineDiscipline, type Wire } from './discipline.js'

export interface PixelSize extends TerminalSize { readonly width?: number, readonly height?: number }

export class Tty extends Changes {
  readonly discipline: LineDiscipline
  readonly kernel: Kernel
  /** Its number in `/dev/pts`. */
  readonly number: number
  size: Required<PixelSize>
  /** The session it is the controlling terminal of, and the process group in front; 0 for none. */
  session = 0
  foreground = 0
  /** The mode of its `/dev/pts/N`, which its owner may change. */
  mode = 0o620
  /** `TIOCEXCL`: no further open. */
  exclusive = false
  /** Rises with each arrival of input, for an edge-triggered `epoll`. */
  inputEdge = 0
  /** Told of `tcflush`: a pseudo terminal drops what waits for its master, and says so in packet mode. */
  onFlush: ((input: boolean, output: boolean) => void) | undefined

  constructor (kernel: Kernel, number: number, size: PixelSize, wire: Omit<Wire, 'signal'>) {
    super()
    this.kernel = kernel
    this.number = number
    this.size = { width: 0, height: 0, ...size }
    this.discipline = new LineDiscipline({
      echo: (bytes) => { wire.echo(bytes) },
      send: (bytes) => { wire.send(bytes) },
      resumed: () => { wire.resumed?.() },
      signal: (signal) => { signalForeground(kernel, this, signal) }
    })
  }

  get path (): string { return `/dev/pts/${this.number}` }

  signalForeground (signal: number): void { signalForeground(this.kernel, this, signal) }

  resize (size: PixelSize): void {
    const next = { width: this.size.width, height: this.size.height, ...size }
    if (next.columns === this.size.columns && next.rows === this.size.rows && next.width === this.size.width && next.height === this.size.height) return
    this.size = next
    signalResized(this.kernel, this)
  }

  arrived (): void {
    this.inputEdge++
    this.changed()
  }
}
