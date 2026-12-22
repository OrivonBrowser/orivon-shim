// `app.getGPUInfo`: what WebGL tells of the graphics hardware, in Electron's shape. A browser names no PCI ids, so they
// are read off the renderer's name where it holds them and are 0 otherwise. A page with no WebGL gets the rejection
// Electron gives where the GPU is off.

export interface GpuRealm {
  readonly document?: { createElement: (tag: 'canvas') => { getContext: (kind: string) => unknown } } | undefined
}

interface Gl {
  getExtension: (name: string) => Record<string, number> | null
  getParameter: (name: number) => unknown
  readonly VENDOR: number
  readonly RENDERER: number
  readonly VERSION: number
}

const OFF = 'GPU access not allowed. Reason: GPU access is disabled due to frequent crashes.'
const BAD_TYPE = "Invalid info type. Use 'basic' or 'complete'"

/** `0x1002` in `ANGLE (AMD, AMD Radeon (0x00001636), ...)`, or by the vendor's name. */
const VENDORS: ReadonlyArray<readonly [RegExp, number]> = [[/nvidia/i, 0x10de], [/\bamd\b|radeon|\bati\b/i, 0x1002], [/intel/i, 0x8086], [/apple/i, 0x106b], [/qualcomm|adreno/i, 0x5143], [/\barm\b|mali/i, 0x13b5]]

export function createGetGpuInfo (realm: GpuRealm): (infoType: 'basic' | 'complete') => Promise<Record<string, unknown>> {
  return async (infoType) => {
    if (infoType !== 'basic' && infoType !== 'complete') throw new Error(BAD_TYPE)
    const canvas = realm.document?.createElement('canvas')
    const gl = (canvas?.getContext('webgl2') ?? canvas?.getContext('webgl')) as Gl | null | undefined
    if (gl == null) throw new Error(OFF)
    const debug = gl.getExtension('WEBGL_debug_renderer_info')
    const text = (name: number | undefined, plain: number): string => String(gl.getParameter(name ?? plain) ?? '')
    const vendor = text(debug?.UNMASKED_VENDOR_WEBGL, gl.VENDOR)
    const renderer = text(debug?.UNMASKED_RENDERER_WEBGL, gl.RENDERER)
    const deviceId = Number.parseInt(/\(0x([0-9a-f]+)\)/i.exec(renderer)?.[1] ?? '0', 16)
    const vendorId = VENDORS.find(([names]) => names.test(`${vendor} ${renderer}`))?.[1] ?? 0
    const basic = { gpuDevice: [{ active: true, vendorId, deviceId, driverVendor: '', driverVersion: '' }] }
    if (infoType === 'basic') return basic
    return { ...basic, auxAttributes: { glVendor: vendor, glRenderer: renderer, glVersion: text(undefined, gl.VERSION) } }
  }
}
