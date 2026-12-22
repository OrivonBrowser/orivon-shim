/** The loader of a webpack site: `{ test: /\.[cm]?[jt]sx?$/, enforce: 'post', use: '@orivon/shim/webpack' }`. */
export default function orivonShimLoader (source: string, inputMap?: unknown): void
