// `contentTracing`: a trace file in Chromium's JSON object form (`traceEvents`, `metadata`), which chrome://tracing and
// Perfetto open, filled from what a page can observe of itself: its `performance` marks and measures, navigation,
// resource timing, paints, long tasks and animation frames, event timing and `console.timeStamp`, and a CPU profile
// where the page may take one (a `Document-Policy: js-profiling` answer). Nothing of another process, of Chromium's own
// threads or of Node's `trace_events` categories is in it.

/** What `getCategories` answers: the categories whose events this file can write. */
export const CATEGORIES = [
  'blink', 'blink.console', 'blink.user_timing', 'devtools.timeline', 'disabled-by-default-v8.cpu_profiler', 'loading',
  'navigation', 'toplevel', 'v8', 'v8.execute'
] as const

const OBSERVED = ['longtask', 'long-animation-frame', 'event', 'first-input', 'largest-contentful-paint'] as const
const CAPACITY = 100_000

export interface TracingDeps {
  /** The realms whose pages are recorded: the tab's first. */
  readonly realms: () => unknown[]
  /** Where a trace goes that `stopRecording` is given no path for. */
  readonly temporary: () => string
  readonly write: (path: string, text: string) => Promise<void>
}

export interface TraceEvent {
  name: string
  cat: string
  ph: string
  ts: number
  pid: number
  tid: number
  dur?: number
  id?: number
  id2?: { local: string }
  /** The scope of an instant event. */
  s?: 't'
  args: Record<string, unknown>
}

interface Recording {
  readonly filter: (category: string) => boolean
  readonly since: number[]
  readonly observed: TraceEvent[]
  readonly undo: Array<() => void>
  readonly profilers: Array<{ profiler: any, realm: any }>
  readonly realms: any[]
}

const PID = 1
const TID = 1

function matches (pattern: string, category: string): boolean {
  return pattern.endsWith('*') ? category.startsWith(pattern.slice(0, -1)) : pattern === category
}

/** Which categories a `TraceConfig`, a `{ categoryFilter }` or a list of categories asks for. */
export function categoryFilter (options: unknown): (category: string) => boolean {
  let included: string[] = []
  let excluded: string[] = []
  if (Array.isArray(options)) included = options.map(String)
  else if (typeof options === 'object' && options !== null) {
    const given = options as { included_categories?: unknown, excluded_categories?: unknown, categoryFilter?: unknown }
    if (Array.isArray(given.included_categories)) included = given.included_categories.map(String)
    if (Array.isArray(given.excluded_categories)) excluded = given.excluded_categories.map(String)
    if (typeof given.categoryFilter === 'string') {
      for (const each of given.categoryFilter.split(',').map((part) => part.trim()).filter(Boolean)) {
        if (each.startsWith('-')) excluded.push(each.slice(1))
        else included.push(each)
      }
    }
  } else throw new Error('Invalid trace config')
  return (category) => {
    // A `disabled-by-default-` category is on only where it is named.
    const named = included.some((each) => each === category || (each.startsWith('disabled-by-default-') && matches(each, category)))
    if (excluded.some((each) => matches(each, category))) return false
    if (category.startsWith('disabled-by-default-')) return named
    return included.length === 0 || included.some((each) => matches(each, category))
  }
}

const micros = (realm: any, time: number): number => Math.round((Number(realm.performance.timeOrigin) + time) * 1000)

function event (realm: any, cat: string, name: string, start: number, ph: string, extra: { dur?: number, args?: Record<string, unknown>, id?: number, id2?: number, s?: 't' } = {}): TraceEvent {
  return {
    name, cat, ph, ts: micros(realm, start), pid: PID, tid: TID,
    ...(extra.dur === undefined ? {} : { dur: Math.max(0, Math.round(extra.dur * 1000)) }),
    ...(extra.id === undefined ? {} : { id: extra.id }),
    ...(extra.id2 === undefined ? {} : { id2: { local: `0x${extra.id2.toString(16)}` } }),
    ...(extra.s === undefined ? {} : { s: extra.s }),
    args: extra.args ?? {}
  }
}

/** An instant event of the page's main thread, as Chromium writes most of what a page does. */
const instant = (realm: any, cat: string, name: string, start: number, data: Record<string, unknown>): TraceEvent =>
  event(realm, cat, name, start, 'I', { s: 't', args: { data } })

/** The events of one performance entry of `realm`, named and shaped as Chromium's are, without what only it knows. */
export function eventsOf (realm: any, entry: any, id: number): TraceEvent[] {
  const data = (value: Record<string, unknown>): Record<string, unknown> => ({ data: value })
  const main = { isMainFrame: true, isOutermostMainFrame: true }
  switch (entry.entryType) {
    case 'mark': return [instant(realm, 'blink.user_timing', entry.name, entry.startTime, { startTime: entry.startTime })]
    case 'measure': return [
      event(realm, 'blink.user_timing', entry.name, entry.startTime, 'b', { id2: id, args: { startTime: entry.startTime, traceId: id } }),
      event(realm, 'blink.user_timing', entry.name, entry.startTime + entry.duration, 'e', { id2: id })]
    case 'navigation': return [
      event(realm, 'blink.user_timing', 'navigationStart', entry.startTime, 'R', { s: 't', args: data({ documentLoaderURL: entry.name, isLoadingMainFrame: true, isOutermostMainFrame: true }) }),
      instant(realm, 'devtools.timeline', 'MarkDOMContent', entry.domContentLoadedEventEnd, main),
      instant(realm, 'devtools.timeline', 'MarkLoad', entry.loadEventEnd, main)]
    case 'resource': {
      const requestId = String(id)
      const ended = entry.responseEnd || entry.startTime + entry.duration
      const sent = entry.transferSize ?? 0
      return [
        instant(realm, 'devtools.timeline', 'ResourceSendRequest', entry.startTime, { requestId, url: entry.name }),
        instant(realm, 'devtools.timeline', 'ResourceReceiveResponse', entry.responseStart || ended, {
          requestId, statusCode: entry.responseStatus || 200, mimeType: entry.contentType ?? '', protocol: entry.nextHopProtocol ?? '',
          encodedDataLength: sent, fromCache: sent === 0 && entry.decodedBodySize > 0
        }),
        instant(realm, 'devtools.timeline', 'ResourceFinish', ended, {
          requestId, encodedDataLength: sent, decodedBodyLength: entry.decodedBodySize ?? 0, didFail: false,
          finishTime: micros(realm, ended) / 1_000_000
        })]
    }
    case 'paint': return [event(realm, 'loading', entry.name === 'first-paint' ? 'firstPaint' : 'firstContentfulPaint', entry.startTime, 'R')]
    case 'largest-contentful-paint': return [event(realm, 'loading', 'largestContentfulPaint::Candidate', entry.startTime, 'R', { args: data({ size: entry.size }) })]
    case 'longtask': return [event(realm, 'toplevel', 'RunTask', entry.startTime, 'X', { dur: entry.duration })]
    case 'long-animation-frame': return [event(realm, 'devtools.timeline', 'LongAnimationFrame', entry.startTime, 'X', { dur: entry.duration })]
    case 'event': case 'first-input': return [event(realm, 'devtools.timeline', 'EventTiming', entry.startTime, 'X', { dur: entry.duration, args: data({ type: entry.name }) })]
    default: return []
  }
}

/** The words Electron refuses an options argument with. */
const notAConfig = (options: unknown): TypeError => new TypeError(
  `Error processing argument at index 0, conversion failure from ${options === undefined || options === null || typeof options === 'string' ? String(options) : ''}`)

/** A `JSSelfProfiling` trace as the two events DevTools reads a CPU profile from. */
export function profileEvents (realm: any, trace: any, started: number, id: number): TraceEvent[] {
  const frames: any[] = trace.frames ?? []
  const stacks: any[] = trace.stacks ?? []
  const nodes = [{ id: 1, callFrame: { functionName: '(root)', scriptId: 0, url: '', lineNumber: -1, columnNumber: -1 } } as Record<string, unknown>]
  stacks.forEach((stack, at) => {
    const frame = frames[stack.frameId] ?? {}
    nodes.push({
      id: at + 2, parent: stack.parentId === undefined ? 1 : stack.parentId + 2,
      callFrame: { functionName: frame.name ?? '', scriptId: 0, url: trace.resources?.[frame.resourceId] ?? '', lineNumber: (frame.line ?? 0) - 1, columnNumber: (frame.column ?? 0) - 1 }
    })
  })
  const samples: number[] = []
  const deltas: number[] = []
  let last = started
  for (const sample of trace.samples ?? []) {
    samples.push(sample.stackId === undefined ? 1 : sample.stackId + 2)
    deltas.push(Math.round((sample.timestamp - last) * 1000))
    last = sample.timestamp
  }
  return [
    event(realm, 'disabled-by-default-v8.cpu_profiler', 'Profile', started, 'P', { id, args: { data: { startTime: micros(realm, started) } } }),
    event(realm, 'disabled-by-default-v8.cpu_profiler', 'ProfileChunk', last, 'P', { id, args: { data: { cpuProfile: { nodes, samples }, timeDeltas: deltas } } })
  ]
}

export interface ContentTracing {
  getCategories: () => Promise<string[]>
  startRecording: (options?: unknown) => Promise<void>
  stopRecording: (path?: unknown) => Promise<string>
  getTraceBufferUsage: () => Promise<{ value: number, percentage: number }>
  enableHeapProfiling: (options?: unknown) => Promise<void>
}

/** `year-month-day hour:minute:second` in UTC, unpadded, as Chromium writes a capture's time. */
const captureTime = (at: Date): string =>
  `${at.getUTCFullYear()}-${at.getUTCMonth() + 1}-${at.getUTCDate()} ${at.getUTCHours()}:${at.getUTCMinutes()}:${at.getUTCSeconds()}`

export function createContentTracing (deps: TracingDeps): ContentTracing {
  let recording: Recording | undefined

  /** What the realms hold of entries since the start, and what the observers were told. */
  function collect (current: Recording): TraceEvent[] {
    const events = [...current.observed]
    let id = 0
    current.realms.forEach((realm, at) => {
      for (const type of ['mark', 'measure', 'navigation', 'resource', 'paint']) {
        for (const entry of realm.performance.getEntriesByType?.(type) ?? []) {
          if (type !== 'navigation' && entry.startTime < current.since[at]!) continue
          events.push(...eventsOf(realm, entry, ++id))
        }
      }
    })
    return events.filter((each) => current.filter(each.cat))
  }

  function watch (current: Recording, realm: any): void {
    const Observer = realm.PerformanceObserver
    const supported: readonly string[] = Observer?.supportedEntryTypes ?? []
    let ids = 1_000_000
    for (const type of OBSERVED) {
      if (!supported.includes(type)) continue
      const observer = new Observer((list: any) => {
        for (const entry of list.getEntries()) if (current.observed.length < CAPACITY) current.observed.push(...eventsOf(realm, entry, ++ids))
      })
      observer.observe({ type, buffered: false })
      current.undo.push(() => { observer.disconnect() })
    }
    const console = realm.console
    const own = console?.timeStamp
    if (typeof own === 'function') {
      const timeStamp = (label?: unknown): void => {
        own.call(console, label)
        const text = String(label ?? '')
        current.observed.push(instant(realm, 'devtools.timeline', 'TimeStamp', realm.performance.now(), { message: text, name: text }))
      }
      console.timeStamp = timeStamp
      current.undo.push(() => { if (console.timeStamp === timeStamp) console.timeStamp = own })
    }
    if (current.filter('disabled-by-default-v8.cpu_profiler') && typeof realm.Profiler === 'function') {
      // Throws where the page's answer carried no `Document-Policy: js-profiling`: the trace has no profile then.
      try { current.profilers.push({ profiler: new realm.Profiler({ sampleInterval: 1, maxBufferSize: CAPACITY }), realm }) } catch {}
    }
  }

  return {
    getCategories: async () => [...CATEGORIES],
    async startRecording (options) {
      if (typeof options !== 'object' || options === null || Array.isArray(options)) throw notAConfig(options)
      // A second start resolves and the recording that runs goes on, as in Electron.
      if (recording !== undefined) return
      const filter = categoryFilter(options)
      const realms = (deps.realms() as any[]).filter((realm) => typeof realm?.performance?.now === 'function')
      const current: Recording = { filter, realms, since: realms.map((realm) => realm.performance.now()), observed: [], undo: [], profilers: [] }
      recording = current
      for (const realm of realms) watch(current, realm)
    },
    async stopRecording (path) {
      const current = recording
      if (current === undefined) throw new Error('Failed to stop tracing - no trace in progress')
      recording = undefined
      for (const each of current.undo.reverse()) each()
      const events = collect(current)
      let id = 0
      for (const { profiler, realm } of current.profilers) {
        const trace = await profiler.stop()
        events.push(...profileEvents(realm, trace, current.since[current.realms.indexOf(realm)]!, ++id))
      }
      const first = current.realms[0]
      const named = (name: string, value: string): TraceEvent => ({ name, cat: '__metadata', ph: 'M', ts: 0, pid: PID, tid: TID, args: { name: value } })
      const file = {
        traceEvents: [named('process_name', 'Renderer'), named('thread_name', 'CrRendererMain'), ...events.sort((a, b) => a.ts - b.ts)],
        metadata: {
          'user-agent': String(first?.navigator?.userAgent ?? ''),
          'trace-capture-datetime': captureTime(new Date()),
          'clock-domain': 'LINUX_CLOCK_MONOTONIC'
        }
      }
      const target = typeof path === 'string' && path !== ''
        ? path
        : `${deps.temporary().replace(/\/+$/, '')}/.org.chromium.Chromium.${Math.random().toString(36).slice(2, 8)}`
      // Electron resolves with the path whether or not the file could be written there.
      await deps.write(target, JSON.stringify(file)).catch(() => {})
      return target
    },
    async getTraceBufferUsage () {
      // `value` reads 0 in Electron while `percentage` says how full the buffer is.
      return { value: 0, percentage: recording === undefined ? 0 : Math.min(1, collect(recording).length / CAPACITY) }
    },
    // Heap profiling samples Chromium's allocators, which a page does not reach: it resolves and records nothing.
    enableHeapProfiling: async () => {}
  }
}
