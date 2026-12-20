// The event classes of http.WebSocket. Node hands out the WHATWG ones as `http.CloseEvent` and `http.MessageEvent`,
// the same constructors as its globals, and a page has them too: they are used as the realm has them, so an event this
// package dispatches is an `instanceof` the global the app tests against. A realm without one gets the stand-in
// below, which has the interface's fields and nothing else. `ErrorEvent`, which `error` events carry, is taken the same way.

function platform (name: string): (new (type: string, init?: object) => Event) | undefined {
  const value = (globalThis as Record<string, unknown>)[name]
  return typeof value === 'function' ? value as new (type: string, init?: object) => Event : undefined
}

class StandInCloseEvent extends Event {
  readonly #wasClean: boolean
  readonly #code: number
  readonly #reason: string

  constructor (type: string, init: CloseEventInit = {}) {
    super(type, init)
    this.#wasClean = Boolean(init.wasClean)
    this.#code = Number(init.code ?? 0) & 0xffff
    this.#reason = String(init.reason ?? '')
  }

  get wasClean (): boolean { return this.#wasClean }
  get code (): number { return this.#code }
  get reason (): string { return this.#reason }
}

class StandInMessageEvent extends Event {
  readonly #data: unknown
  readonly #origin: string
  readonly #lastEventId: string
  readonly #source: MessageEventSource | null
  readonly #ports: readonly MessagePort[]

  constructor (type: string, init: MessageEventInit = {}) {
    super(type, init)
    this.#data = init.data ?? null
    this.#origin = String(init.origin ?? '')
    this.#lastEventId = String(init.lastEventId ?? '')
    this.#source = init.source ?? null
    this.#ports = Object.freeze([...(init.ports ?? [])])
  }

  get data (): unknown { return this.#data }
  get origin (): string { return this.#origin }
  get lastEventId (): string { return this.#lastEventId }
  get source (): MessageEventSource | null { return this.#source }
  get ports (): readonly MessagePort[] { return this.#ports }
}

class StandInErrorEvent extends Event {
  readonly #message: string
  readonly #filename: string
  readonly #lineno: number
  readonly #colno: number
  readonly #error: unknown

  constructor (type: string, init: ErrorEventInit = {}) {
    super(type, init)
    this.#message = String(init.message ?? '')
    this.#filename = String(init.filename ?? '')
    this.#lineno = Number(init.lineno ?? 0) >>> 0
    this.#colno = Number(init.colno ?? 0) >>> 0
    this.#error = init.error ?? null
  }

  get message (): string { return this.#message }
  get filename (): string { return this.#filename }
  get lineno (): number { return this.#lineno }
  get colno (): number { return this.#colno }
  get error (): unknown { return this.#error }
}

export const CloseEvent = (platform('CloseEvent') ?? StandInCloseEvent) as typeof globalThis.CloseEvent
export const MessageEvent = (platform('MessageEvent') ?? StandInMessageEvent) as typeof globalThis.MessageEvent
export const ErrorEvent = (platform('ErrorEvent') ?? StandInErrorEvent) as typeof globalThis.ErrorEvent
