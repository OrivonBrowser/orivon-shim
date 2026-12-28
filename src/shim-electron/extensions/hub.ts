// The messages between the contexts of one extension: its content scripts, its background and its pages. What
// crosses is copied as JSON, as Chrome copies it, into the realm that receives it. Each delivery is a task of its own.

/** Where a context runs, and what it hears. */
export interface Context {
  readonly kind: 'content' | 'background' | 'page'
  /** The realm's `JSON`, so what it receives is of its own realm. */
  readonly json: () => JSON
  readonly task: (run: () => void) => void
  readonly report: (error: unknown) => void
  /** What a message from this context says of its sender. */
  readonly sender: () => Record<string, unknown>
  /** The id of the `webContents` this context runs in, and its frame: 0 for the top one. */
  readonly tab?: number | undefined
  readonly frameId: number
  readonly message: Set<Function>
  readonly connect: Set<Function>
  readonly ports: Set<Port>
  /** What takes off the listeners the context put on what outlives it. */
  readonly ended: Array<() => void>
  dead: boolean
  /** Answers once the context has run its scripts, so a message waits for its listeners. */
  readonly ready: Promise<void>
}

export const NO_RECEIVER = 'Could not establish connection. Receiving end does not exist.'

export function copyFor (context: Context, value: unknown): unknown {
  if (value === undefined) return undefined
  const text = JSON.stringify(value)
  return text === undefined ? undefined : context.json().parse(text)
}

export function newContext (given: Omit<Context, 'message' | 'connect' | 'ports' | 'ended' | 'dead'>): Context {
  return { ...given, message: new Set(), connect: new Set(), ports: new Set(), ended: [], dead: false }
}

/** A context whose page went, or whose extension was unloaded: the other end of each port hears it, and nothing keeps it. */
export function end (contexts: Set<Context>, context: Context): void {
  if (context.dead) return
  for (const port of [...context.ports]) port.disconnect()
  context.dead = true
  contexts.delete(context)
  for (const off of context.ended.splice(0)) off()
}

export interface Port {
  readonly name: string
  readonly sender?: Record<string, unknown> | undefined
  readonly onMessage: ChromeEvent
  readonly onDisconnect: ChromeEvent
  postMessage: (message: unknown) => void
  disconnect: () => void
}

export interface ChromeEvent {
  addListener: (listener: Function) => void
  removeListener: (listener: Function) => void
  hasListener: (listener: Function) => boolean
  hasListeners: () => boolean
}

export function chromeEvent (listeners: Set<Function>): ChromeEvent {
  return {
    addListener: (listener) => { if (typeof listener === 'function') listeners.add(listener) },
    removeListener: (listener) => { listeners.delete(listener) },
    hasListener: (listener) => listeners.has(listener),
    hasListeners: () => listeners.size > 0
  }
}

/** Calls each listener; a throw is reported and the next is still called. */
export function fire (context: Context, listeners: ReadonlySet<Function>, ...args: unknown[]): unknown[] {
  return [...listeners].map((listener) => {
    try { return listener(...args) } catch (error) { context.report(error); return undefined }
  })
}

/** The answer of `message` from `from` to the first of `targets` that gives one. Rejects where no context listens. */
export async function sendMessage (from: Context, targets: readonly Context[], message: unknown): Promise<unknown> {
  await Promise.all(targets.map((target) => target.ready))
  const heard = targets.filter((target) => !target.dead && target.message.size > 0)
  if (heard.length === 0) throw new Error(NO_RECEIVER)
  return await new Promise<unknown>((resolve) => {
    let answered = false
    const answer = (value: unknown): void => {
      if (answered) return
      answered = true
      from.task(() => { resolve(copyFor(from, value)) })
    }
    let waiting = heard.length
    const silent = (): void => { if (--waiting === 0) answer(undefined) }
    for (const target of heard) {
      target.task(() => {
        if (target.dead) { silent(); return }
        let keeps = false
        const results = fire(target, target.message, copyFor(target, message), copyFor(target, from.sender()), (value: unknown) => { answer(value) })
        for (const result of results) {
          if (result === true) keeps = true
          else if (typeof (result as PromiseLike<unknown> | undefined)?.then === 'function') {
            keeps = true
            void (result as PromiseLike<unknown>).then(answer, (error: unknown) => { target.report(error); answer(undefined) })
          }
        }
        if (!keeps) silent()
      })
    }
  })
}

/** A port from `from` to every context of `targets` that listens for connections; with none it disconnects. */
export function connect (from: Context, targets: readonly Context[], name: string, lastError: (context: Context, message: string, run: () => void) => void): Port {
  const sides: Array<{ context: Context, message: Set<Function>, disconnect: Set<Function>, port: Port, open: boolean }> = []
  const side = (context: Context, sender: Record<string, unknown> | undefined, others: () => typeof sides): (typeof sides)[number] => {
    const message = new Set<Function>()
    const disconnect = new Set<Function>()
    const made = { context, message, disconnect, open: true } as (typeof sides)[number]
    const port: Port = {
      name,
      ...sender === undefined ? {} : { sender },
      onMessage: chromeEvent(message),
      onDisconnect: chromeEvent(disconnect),
      postMessage: (value) => {
        if (!made.open) throw new Error('Attempting to use a disconnected port object')
        const text = value === undefined ? undefined : JSON.stringify(value)
        void first.then(() => {
          for (const other of others()) {
            other.context.task(() => { if (other.open && !other.context.dead) fire(other.context, other.message, text === undefined ? undefined : other.context.json().parse(text), other.port) })
          }
        })
      },
      disconnect: () => {
        if (!made.open) return
        made.open = false
        context.ports.delete(port)
        void first.then(() => {
          for (const other of others()) {
            if (!other.open) continue
            // A port with several receivers closes for the caller only once they all have.
            if (made !== own && sides.some((each) => each !== made && each.open)) continue
            other.context.task(() => { other.open = false; other.context.ports.delete(other.port); fire(other.context, other.disconnect, other.port) })
          }
        })
      }
    }
    ;(made as { port: Port }).port = port
    context.ports.add(port)
    return made
  }
  const own = side(from, undefined, () => sides)
  const first = Promise.all(targets.map((target) => target.ready)).then(async () => {
    const heard = targets.filter((target) => !target.dead && target.connect.size > 0)
    if (heard.length === 0) {
      from.task(() => { own.open = false; lastError(from, NO_RECEIVER, () => { fire(from, own.disconnect, own.port) }) })
      return
    }
    await new Promise<void>((resolve) => {
      let waiting = heard.length
      for (const target of heard) {
        const other = side(target, from.sender(), () => [own])
        sides.push(other)
        target.task(() => { fire(target, target.connect, other.port); if (--waiting === 0) resolve() })
      }
    })
  })
  return own.port
}
