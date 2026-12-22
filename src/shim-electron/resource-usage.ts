// `webFrame.getResourceUsage`: Chromium's memory cache is not a page's to read, so what the page has loaded is summed
// from its resource timings, by the kind each was asked for. Every one counts as live.

export interface UsageDetails { count: number, size: number, liveSize: number }
export interface ResourceUsage {
  images: UsageDetails
  scripts: UsageDetails
  cssStyleSheets: UsageDetails
  xslStyleSheets: UsageDetails
  fonts: UsageDetails
  other: UsageDetails
}

interface Entry { readonly name: string, readonly initiatorType?: string, readonly decodedBodySize?: number }

function kindOf ({ name, initiatorType }: Entry): keyof ResourceUsage {
  const path = name.split(/[?#]/)[0]?.toLowerCase() ?? ''
  if (/\.(woff2?|ttf|otf)$/.test(path)) return 'fonts'
  if (initiatorType === 'img' || initiatorType === 'image' || /\.(png|jpe?g|gif|webp|svg|avif|ico)$/.test(path)) return 'images'
  if (initiatorType === 'script' || /\.m?js$/.test(path)) return 'scripts'
  if (path.endsWith('.css')) return 'cssStyleSheets'
  if (/\.xslt?$/.test(path)) return 'xslStyleSheets'
  return 'other'
}

export function resourceUsage (timings: { getEntriesByType?: (type: string) => readonly Entry[] } | undefined): ResourceUsage {
  const none = (): UsageDetails => ({ count: 0, size: 0, liveSize: 0 })
  const usage: ResourceUsage = { images: none(), scripts: none(), cssStyleSheets: none(), xslStyleSheets: none(), fonts: none(), other: none() }
  for (const entry of timings?.getEntriesByType?.('resource') ?? []) {
    const details = usage[kindOf(entry)]
    details.count++
    details.size += entry.decodedBodySize ?? 0
    details.liveSize += entry.decodedBodySize ?? 0
  }
  return usage
}
