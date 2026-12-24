// `XMLHttpRequest` for the page of a window without web security (`other-origins.ts`): the page's own class, whose
// asynchronous request to another origin is sent as that page's `fetch` sends one, so its answer is readable.
//
// It extends the browser's class, so `instanceof`, the constants, `upload`, `timeout`, `withCredentials` and every
// `on...` handler are the browser's own. `open` decides: an asynchronous request to an http or https address of
// another origin, with no user name or password, is the shim's; any other is the browser's, untouched. For one of
// the shim's, the object's state is kept here and its events are dispatched on it in the order the standard gives:
// `readystatechange` at each state, `loadstart`, `progress` at most every 50 ms while the body comes, then `load`,
// or `error`, `abort` or `timeout`, then `loadend`, with the same for `upload` where a body is sent. The answer reads
// as the standard says for `responseType` `''`, `text`, `json`, `arraybuffer`, `blob` and `document`, with the
// charset of `overrideMimeType` or of the answer's type. A synchronous request cannot wait on the shim's client, so
// it is the browser's, under its CORS rules.

/** What the class needs of the page: its address, its classes, and the sending `other-origins.ts` does. */
export interface XhrDeps {
  /** `address` resolved against the page; `undefined` where it is no address. */
  readonly resolve: (address: string) => URL | undefined
  /** Whether the shim sends a request to `url`: another origin's http or https address, in a page with a Node layer. */
  readonly takes: (url: URL) => boolean
  /** Whether a request of `url` that the browser would send must not be sent: the session has a proxy for it. */
  readonly refuses?: ((url: URL) => boolean) | undefined
  readonly warn?: ((message: string) => void) | undefined
  readonly send: (request: Request) => Promise<Response>
  readonly realm: {
    readonly Request: typeof Request
    readonly AbortController: typeof AbortController
    readonly Event: typeof Event
    readonly ProgressEvent: typeof ProgressEvent
    readonly DOMException: typeof DOMException
    readonly Blob?: typeof Blob | undefined
    readonly DOMParser?: typeof DOMParser | undefined
    readonly XMLSerializer?: typeof XMLSerializer | undefined
  }
}

const [UNSENT, OPENED, HEADERS_RECEIVED, LOADING, DONE] = [0, 1, 2, 3, 4]
const TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
const NORMALIZED = ['DELETE', 'GET', 'HEAD', 'OPTIONS', 'POST', 'PUT']
const FORBIDDEN_METHODS = ['CONNECT', 'TRACE', 'TRACK']
const PROGRESS_EVERY = 50

/** One request of the shim's: what the browser's object would hold for it. */
interface Own {
  readonly method: string
  readonly url: URL
  readonly headers: Array<[string, string]>
  state: number
  sent: boolean
  failed: boolean
  uploading: boolean
  controller: AbortController | undefined
  timer: ReturnType<typeof setTimeout> | undefined
  answer: Response | undefined
  bytes: Uint8Array[]
  received: number
  text: string
  decoder: TextDecoder | undefined
  overridden: string | undefined
  parsed: { value: unknown } | undefined
}

const lengthOf = (answer: Response | undefined): number => {
  const length = Number(answer?.headers.get('content-length') ?? '')
  return Number.isInteger(length) && length >= 0 ? length : 0
}

/** The MIME type the answer is read as: what `overrideMimeType` gave, else the answer's own, else `text/xml`. */
const mimeOf = (own: Own): string => own.overridden ?? own.answer?.headers.get('content-type') ?? 'text/xml'
const essenceOf = (mime: string): string => (mime.split(';')[0] ?? '').trim().toLowerCase()
const isXml = (essence: string): boolean => essence === 'text/xml' || essence === 'application/xml' || essence.endsWith('+xml')

function decoderOf (mime: string): TextDecoder {
  const charset = /;\s*charset="?([^";]+)"?/i.exec(mime)?.[1]
  try { return new TextDecoder(charset ?? 'utf-8') } catch { return new TextDecoder('utf-8') }
}

export function otherOriginXhr (Native: typeof XMLHttpRequest, deps: XhrDeps): typeof XMLHttpRequest {
  const { realm } = deps
  const owns = new WeakMap<object, Own>()
  const invalid = (what: string): DOMException => new realm.DOMException(`Failed to execute '${what}' on 'XMLHttpRequest': the object's state must be OPENED.`, 'InvalidStateError')

  const fire = (target: EventTarget, type: string, loaded = 0, total = 0): void => {
    target.dispatchEvent(type === 'readystatechange' ? new realm.Event(type) : new realm.ProgressEvent(type, { lengthComputable: total > 0, loaded, total }))
  }

  /** The end of a request that did not finish: the standard's request error steps, for `error`, `abort` or `timeout`. */
  function fail (xhr: XMLHttpRequest, own: Own, type: 'error' | 'abort' | 'timeout'): void {
    clearTimeout(own.timer)
    own.controller?.abort()
    own.state = DONE
    own.sent = false
    own.failed = true
    own.answer = undefined
    fire(xhr, 'readystatechange')
    if (own.uploading) {
      own.uploading = false
      fire(xhr.upload, type)
      fire(xhr.upload, 'loadend')
    }
    fire(xhr, type)
    fire(xhr, 'loadend')
  }

  async function run (xhr: XMLHttpRequest, own: Own, request: Request, sent: number): Promise<void> {
    const answer = await deps.send(request)
    if (owns.get(xhr) !== own || !own.sent) return
    if (own.uploading) {
      own.uploading = false
      for (const type of ['progress', 'load', 'loadend']) fire(xhr.upload, type, sent, sent)
    }
    own.answer = answer
    own.decoder = decoderOf(mimeOf(own))
    own.state = HEADERS_RECEIVED
    fire(xhr, 'readystatechange')
    const total = lengthOf(answer)
    let last = 0
    const reader = answer.body?.getReader()
    for (let part = await reader?.read(); part !== undefined && !part.done; part = await reader?.read()) {
      if (owns.get(xhr) !== own || !own.sent) { void reader?.cancel(); return }
      own.bytes.push(part.value)
      own.received += part.value.length
      own.text += own.decoder.decode(part.value, { stream: true })
      const now = Date.now()
      if (own.state === LOADING && now - last < PROGRESS_EVERY) continue
      last = now
      own.state = LOADING
      fire(xhr, 'readystatechange')
      fire(xhr, 'progress', own.received, total)
    }
    if (owns.get(xhr) !== own || !own.sent) return
    own.text += own.decoder.decode()
    clearTimeout(own.timer)
    fire(xhr, 'progress', own.received, total)
    own.state = DONE
    own.sent = false
    fire(xhr, 'readystatechange')
    fire(xhr, 'load', own.received, total)
    fire(xhr, 'loadend', own.received, total)
  }

  /** The body `send` was given, as the realm's `Request` takes it: a document is sent as its markup. */
  function bodyOf (body: unknown): BodyInit | null {
    if (body === undefined || body === null) return null
    if (typeof body === 'object' && (body as { nodeType?: unknown }).nodeType === 9 && realm.XMLSerializer !== undefined) {
      return new realm.XMLSerializer().serializeToString(body as Node)
    }
    return body as BodyInit
  }

  /** The answer as `responseType` reads it once the request is done. */
  function finished (xhr: XMLHttpRequest, own: Own): unknown {
    own.parsed ??= { value: parse(xhr.responseType, own) }
    return own.parsed.value
  }

  function parse (type: XMLHttpRequestResponseType, own: Own): unknown {
    const bytes = new Uint8Array(own.received)
    let at = 0
    for (const chunk of own.bytes) { bytes.set(chunk, at); at += chunk.length }
    if (type === 'arraybuffer') return bytes.buffer
    if (type === 'blob') return realm.Blob === undefined ? null : new realm.Blob([bytes], { type: mimeOf(own) })
    if (type === 'json') { try { return own.text === '' ? null : JSON.parse(own.text) } catch { return null } }
    const essence = essenceOf(mimeOf(own))
    if (realm.DOMParser === undefined || !(isXml(essence) || (type === 'document' && essence === 'text/html'))) return null
    const document = new realm.DOMParser().parseFromString(own.text, essence === 'text/html' ? 'text/html' : 'application/xml')
    return document.getElementsByTagName('parsererror').length > 0 ? null : document
  }

  class XMLHttpRequest extends Native {
    override open (method: string, url: string | URL, ...rest: [async?: boolean, user?: string | null, password?: string | null]): void {
      const previous = owns.get(this)
      if (previous !== undefined) { clearTimeout(previous.timer); previous.controller?.abort(); owns.delete(this) }
      const target = deps.resolve(String(url))
      const [async, user, password] = rest
      const asynchronous = rest.length === 0 || Boolean(async)
      if (target !== undefined && (!asynchronous || user != null || password != null) && deps.refuses?.(target) === true) {
        deps.warn?.(`XMLHttpRequest: a synchronous request, or one with a name and password, to '${target.origin}' cannot go through the session's proxy, so it is refused (net::ERR_PROXY_CONNECTION_FAILED).`)
        throw new deps.realm.DOMException('net::ERR_PROXY_CONNECTION_FAILED', 'NetworkError')
      }
      if (target === undefined || !asynchronous || user != null || password != null || !deps.takes(target) || !TOKEN.test(String(method))) {
        super.open(method, url, ...(rest as [boolean, string | null, string | null]))
        return
      }
      const upper = String(method).toUpperCase()
      if (FORBIDDEN_METHODS.includes(upper)) throw new realm.DOMException(`'${String(method)}' HTTP method is unsupported.`, 'SecurityError')
      owns.set(this, {
        method: NORMALIZED.includes(upper) ? upper : String(method),
        url: target,
        headers: [],
        state: OPENED,
        sent: false,
        failed: false,
        uploading: false,
        controller: undefined,
        timer: undefined,
        answer: undefined,
        bytes: [],
        received: 0,
        text: '',
        decoder: undefined,
        overridden: undefined,
        parsed: undefined
      })
      fire(this, 'readystatechange')
    }

    override setRequestHeader (name: string, value: string): void {
      const own = owns.get(this)
      if (own === undefined) { super.setRequestHeader(name, value); return }
      if (own.state !== OPENED || own.sent) throw invalid('setRequestHeader')
      if (!TOKEN.test(String(name))) throw new realm.DOMException(`'${String(name)}' is not a valid HTTP header field name.`, 'SyntaxError')
      own.headers.push([String(name), String(value)])
    }

    override send (body?: Document | XMLHttpRequestBodyInit | null): void {
      const own = owns.get(this)
      if (own === undefined) { super.send(body); return }
      if (own.state !== OPENED || own.sent) throw invalid('send')
      const payload = own.method === 'GET' || own.method === 'HEAD' ? null : bodyOf(body)
      own.controller = new realm.AbortController()
      const headers: Array<[string, string]> = [...own.headers]
      let request: Request
      try {
        request = new realm.Request(own.url.href, { method: own.method, headers, body: payload, credentials: this.withCredentials ? 'include' : 'same-origin', signal: own.controller.signal })
      } catch {
        // What the realm's Request refuses (a body it cannot take) ends as a network error does.
        own.sent = true
        queueMicrotask(() => { if (owns.get(this) === own && own.sent) fail(this, own, 'error') })
        return
      }
      own.sent = true
      own.uploading = payload !== null
      const sent = typeof payload === 'string' ? new TextEncoder().encode(payload).length : 0
      if (this.timeout > 0) own.timer = setTimeout(() => { if (owns.get(this) === own && own.sent) fail(this, own, 'timeout') }, this.timeout)
      fire(this, 'loadstart')
      if (own.uploading) fire(this.upload, 'loadstart', 0, sent)
      run(this, own, request, sent).catch(() => { if (owns.get(this) === own && own.sent) fail(this, own, 'error') })
    }

    override abort (): void {
      const own = owns.get(this)
      if (own === undefined) { super.abort(); return }
      if ((own.state === OPENED && own.sent) || own.state === HEADERS_RECEIVED || own.state === LOADING) fail(this, own, 'abort')
      if (own.state === DONE) { own.state = UNSENT; own.answer = undefined; own.bytes = []; own.received = 0; own.text = '' }
    }

    override overrideMimeType (mime: string): void {
      const own = owns.get(this)
      if (own === undefined) { super.overrideMimeType(mime); return }
      if (own.state === LOADING || own.state === DONE) throw invalid('overrideMimeType')
      own.overridden = String(mime)
    }

    override getResponseHeader (name: string): string | null {
      const own = owns.get(this)
      if (own === undefined) return super.getResponseHeader(name)
      return own.answer === undefined || own.state < HEADERS_RECEIVED ? null : own.answer.headers.get(name)
    }

    override getAllResponseHeaders (): string {
      const own = owns.get(this)
      if (own === undefined) return super.getAllResponseHeaders()
      if (own.answer === undefined || own.state < HEADERS_RECEIVED) return ''
      return [...own.answer.headers].map(([name, value]) => [name.toLowerCase(), value]).sort(([a = ''], [b = '']) => a < b ? -1 : a > b ? 1 : 0)
        .map(([name, value]) => `${String(name)}: ${String(value)}\r\n`).join('')
    }

    override get readyState (): number { return owns.get(this)?.state ?? super.readyState }
    override get status (): number { const own = owns.get(this); return own === undefined ? super.status : own.answer?.status ?? 0 }
    override get statusText (): string { const own = owns.get(this); return own === undefined ? super.statusText : own.answer?.statusText ?? '' }
    override get responseURL (): string { const own = owns.get(this); return own === undefined ? super.responseURL : own.answer?.url ?? '' }

    override get responseType (): XMLHttpRequestResponseType { return super.responseType }
    override set responseType (type: XMLHttpRequestResponseType) {
      const own = owns.get(this)
      if (own !== undefined && (own.state === LOADING || own.state === DONE)) throw invalid('responseType')
      super.responseType = type
    }

    override get responseText (): string {
      const own = owns.get(this)
      if (own === undefined) return super.responseText
      if (this.responseType !== '' && this.responseType !== 'text') {
        throw new realm.DOMException("Failed to read the 'responseText' property from 'XMLHttpRequest': the value is only accessible if the object's 'responseType' is '' or 'text'.", 'InvalidStateError')
      }
      return own.state < LOADING || own.failed ? '' : own.text
    }

    override get response (): any {
      const own = owns.get(this)
      if (own === undefined) return super.response
      if (this.responseType === '' || this.responseType === 'text') return this.responseText
      return own.state !== DONE || own.failed ? null : finished(this, own)
    }

    override get responseXML (): Document | null {
      const own = owns.get(this)
      if (own === undefined) return super.responseXML
      if (this.responseType !== '' && this.responseType !== 'document') {
        throw new realm.DOMException("Failed to read the 'responseXML' property from 'XMLHttpRequest': the value is only accessible if the object's 'responseType' is '' or 'document'.", 'InvalidStateError')
      }
      return own.state !== DONE || own.failed ? null : finished(this, own) as Document | null
    }
  }
  return XMLHttpRequest
}
