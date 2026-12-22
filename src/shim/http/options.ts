// The argument forms of `http.request`: `(url[, options][, callback])` and `(options[, callback])`, and Node's
// `urlToHttpOptions`, which turns a URL into the options a request reads.

export type RequestOptions = Record<string, unknown>

/** Node's urlToHttpOptions. */
export function urlToHttpOptions (url: URL): RequestOptions {
  const hostname = url.hostname
  const options: RequestOptions = {
    ...url,
    protocol: url.protocol,
    hostname: hostname.startsWith('[') ? hostname.slice(1, -1) : hostname,
    hash: url.hash,
    search: url.search,
    pathname: url.pathname,
    path: `${url.pathname || ''}${url.search || ''}`,
    href: url.href
  }
  if (url.port !== '') options.port = Number(url.port)
  if (url.username || url.password) options.auth = `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`
  return options
}

/** A URL or a string as options, anything else as it is: what a request's first argument says. */
export function asOptions (input: unknown): RequestOptions | null {
  if (typeof input === 'string') return urlToHttpOptions(new URL(input))
  return input instanceof URL ? urlToHttpOptions(input) : null
}

/** `request(url[, options][, cb])` and `request(options[, cb])` as one options object and the callback. */
export function requestArgs (input: unknown, options?: unknown, callback?: unknown): { options: RequestOptions, callback: unknown } {
  const fromUrl = asOptions(input)
  if (fromUrl === null) {
    callback = options
    options = input
  }
  if (typeof options === 'function') {
    callback = options
    options = undefined
  }
  return { options: { ...fromUrl, ...(options as RequestOptions | undefined) }, callback }
}
