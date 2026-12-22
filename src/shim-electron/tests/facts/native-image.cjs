// What `nativeImage` and `app.getFileIcon` answer: the bytes of a decoded pixel, the sizes under a scale factor, the
// odd arguments of `resize` and `crop`, and what a PNG with 16 bits or a JPEG with an EXIF turn becomes.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const zlib = require('node:zlib')

const crc = (bytes) => { let c = ~0; for (const b of bytes) { c ^= b; for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)) } return ~c >>> 0 }
const chunk = (type, data) => {
  const out = Buffer.alloc(12 + data.length)
  out.writeUInt32BE(data.length, 0)
  out.write(type, 4)
  data.copy(out, 8)
  out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length)
  return out
}
// `rows` is the unfiltered bytes of each line of the image.
const png = (width, height, depth, colorType, rows, extra = []) => {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = depth
  header[9] = colorType
  const data = zlib.deflateSync(Buffer.concat(rows.map((row) => Buffer.from([0, ...row]))))
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), ...extra, chunk('IDAT', data), chunk('IEND', Buffer.alloc(0))])
}

module.exports = async ({ app, nativeImage }) => {
  const hex = (bytes) => Buffer.from(bytes).toString('hex')
  const size = (image, scale) => { const { width, height } = image.getSize(scale); return `${width}x${height}` }
  const sizeOf = (make) => { try { const image = make(); return image.isEmpty() ? 'empty' : size(image) } catch (error) { return `throws ${error.message}` } }
  const thrown = (run) => { try { return `answers ${String(run())}` } catch (error) { return error.message } }
  // Four pixels: opaque red, half-clear green, clear blue with colour, opaque white.
  const rgba = png(2, 2, 8, 6, [[255, 0, 0, 255, 0, 200, 0, 128], [0, 0, 255, 0, 255, 255, 255, 255]])
  const four = png(4, 4, 8, 2, Array.from({ length: 4 }, () => Array(12).fill(100)))
  const image = nativeImage.createFromBuffer(rgba)
  const empty = nativeImage.createEmpty()
  const bitmap = nativeImage.createFromBitmap(Buffer.from([10, 20, 30, 128, 255, 255, 255, 255]), { width: 2, height: 1 })
  const roundTrip = nativeImage.createFromBuffer(bitmap.toPNG()).toBitmap()

  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'image-facts-'))
  fs.writeFileSync(path.join(folder, 'icon.png'), png(2, 2, 8, 2, [[1, 2, 3, 4, 5, 6], [1, 2, 3, 4, 5, 6]]))
  fs.writeFileSync(path.join(folder, 'icon@2x.png'), four)
  fs.writeFileSync(path.join(folder, 'only@2x.png'), four)
  fs.writeFileSync(path.join(folder, 'plain.txt'), 'x')
  const fromPath = nativeImage.createFromPath(path.join(folder, 'icon.png'))
  const only = nativeImage.createFromPath(path.join(folder, 'only@2x.png'))

  const wide = nativeImage.createFromBuffer(png(8, 4, 8, 2, Array.from({ length: 4 }, () => Array(24).fill(50))))
  const twice = nativeImage.createFromBuffer(four, { scaleFactor: 2 })
  const added = nativeImage.createEmpty()
  added.addRepresentation({ scaleFactor: 2, buffer: four })
  const addedOnly = { empty: added.isEmpty(), size: size(added), factors: added.getScaleFactors() }
  added.addRepresentation({ scaleFactor: 1, width: 3, height: 1, buffer: Buffer.alloc(12, 255) })

  const turned = (() => {
    const jpeg = nativeImage.createFromBitmap(Buffer.alloc(16 * 8 * 4, 255), { width: 16, height: 8 }).toJPEG(90)
    // An APP1 with one tag: orientation 6, a quarter turn.
    const exif = Buffer.from('457869660000' + '4d4d002a00000008' + '0001' + '0112000300000001' + '00060000' + '00000000', 'hex')
    const head = Buffer.from([0xff, 0xe1, 0, exif.length + 2])
    return nativeImage.createFromBuffer(Buffer.concat([jpeg.subarray(0, 2), head, exif, jpeg.subarray(2)]))
  })()

  const icons = {}
  for (const size_ of [undefined, 'small', 'normal', 'large']) {
    const icon = await app.getFileIcon(path.join(folder, 'plain.txt'), size_ === undefined ? undefined : { size: size_ })
    icons[String(size_)] = icon.isEmpty() ? 'empty' : size(icon)
  }
  let missingIcon
  try { const icon = await app.getFileIcon(path.join(folder, 'no-such.txt')); missingIcon = icon.isEmpty() ? 'empty' : size(icon) } catch (error) { missingIcon = `rejects ${error.message}` }

  return {
    empty: {
      isEmpty: empty.isEmpty(),
      size: size(empty),
      factors: empty.getScaleFactors(),
      aspect: empty.getAspectRatio(),
      png: empty.toPNG().length,
      jpeg: empty.toJPEG(50).length,
      bitmap: empty.toBitmap().length,
      dataURL: empty.toDataURL(),
      resized: sizeOf(() => empty.resize({ width: 3 })),
      cropped: sizeOf(() => empty.crop({ x: 0, y: 0, width: 1, height: 1 }))
    },
    pixels: {
      bitmap: hex(image.toBitmap()),
      factors: image.getScaleFactors(),
      pngBitmap: hex(nativeImage.createFromBuffer(image.toPNG()).toBitmap()),
      dataURL: image.toDataURL().slice(0, 22),
      fromBitmap: hex(bitmap.toBitmap()),
      fromBitmapThroughPng: hex(roundTrip),
      grey16: hex(nativeImage.createFromBuffer(png(2, 1, 16, 0, [[0x12, 0xff, 0x80, 0x00]])).toBitmap()),
      grey1: hex(nativeImage.createFromBuffer(png(3, 1, 1, 0, [[0b10100000]])).toBitmap()),
      paletteWithAlpha: hex(nativeImage.createFromBuffer(png(2, 1, 8, 3, [[0, 1]], [chunk('PLTE', Buffer.from([10, 20, 30, 40, 50, 60])), chunk('tRNS', Buffer.from([128]))])).toBitmap()),
      greyTransparent: hex(nativeImage.createFromBuffer(png(2, 1, 8, 0, [[7, 9]], [chunk('tRNS', Buffer.from([0, 7]))])).toBitmap()),
      jpegStart: hex(image.toJPEG(90).subarray(0, 3))
    },
    refused: {
      text: sizeOf(() => nativeImage.createFromBuffer(Buffer.from('not an image'))),
      gif: sizeOf(() => nativeImage.createFromDataURL('data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACwAAAAAAQABAAACAkQBADs=')),
      svg: sizeOf(() => nativeImage.createFromDataURL('data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>')),
      noData: sizeOf(() => nativeImage.createFromDataURL('nonsense')),
      missingPath: sizeOf(() => nativeImage.createFromPath(path.join(folder, 'no-such.png'))),
      rawBuffer: sizeOf(() => nativeImage.createFromBuffer(Buffer.alloc(16, 255), { width: 2, height: 2 })),
      shortBitmap: thrown(() => size(nativeImage.createFromBitmap(Buffer.alloc(4), { width: 2, height: 2 }))),
      bitmapWithoutSize: thrown(() => nativeImage.createFromBitmap(Buffer.alloc(4), {}).isEmpty()),
      bufferNotBuffer: thrown(() => nativeImage.createFromBuffer('x').isEmpty())
    },
    path: {
      size: size(fromPath),
      factors: fromPath.getScaleFactors(),
      size2: size(fromPath, 2),
      onlySize: only.isEmpty() ? 'empty' : size(only),
      onlyFactors: only.getScaleFactors(),
      relative: sizeOf(() => nativeImage.createFromPath(path.relative(process.cwd(), path.join(folder, 'icon.png'))))
    },
    scale: {
      size: size(twice),
      factors: twice.getScaleFactors(),
      bitmap: twice.toBitmap().length,
      bitmapAt2: twice.toBitmap({ scaleFactor: 2 }).length,
      bitmapAt1: twice.toBitmap({ scaleFactor: 1 }).length,
      pngSize: size(nativeImage.createFromBuffer(twice.toPNG())),
      pngAt2: size(nativeImage.createFromBuffer(twice.toPNG({ scaleFactor: 2 }))),
      addedOnly,
      added: { size: size(added), factors: added.getScaleFactors(), at2: size(added, 2) }
    },
    resize: {
      width: size(wide.resize({ width: 4 })),
      height: size(wide.resize({ height: 2 })),
      both: size(wide.resize({ width: 3, height: 3 })),
      none: size(wide.resize({})),
      zero: sizeOf(() => wide.resize({ width: 0 })),
      negative: sizeOf(() => wide.resize({ width: -2 })),
      fraction: sizeOf(() => wide.resize({ width: 3.7 })),
      oddWidth: size(wide.resize({ width: 3 }))
    },
    crop: {
      inside: size(wide.crop({ x: 1, y: 1, width: 3, height: 2 })),
      over: sizeOf(() => wide.crop({ x: 6, y: 2, width: 10, height: 10 })),
      outside: sizeOf(() => wide.crop({ x: 20, y: 20, width: 2, height: 2 })),
      negative: sizeOf(() => wide.crop({ x: -1, y: -1, width: 3, height: 3 })),
      nothing: sizeOf(() => wide.crop({ x: 0, y: 0, width: 0, height: 0 })),
      aspect: wide.getAspectRatio()
    },
    exifTurn: size(turned),
    template: [image.isTemplateImage(), (image.setTemplateImage(true), image.isTemplateImage()), image.isMacTemplateImage],
    handle: thrown(() => typeof image.getNativeHandle),
    named: { type: typeof nativeImage.createFromNamedImage, empty: nativeImage.createFromNamedImage('NSApplicationIcon').isEmpty() },
    menuSymbol: typeof nativeImage.createMenuSymbol,
    fileIcon: { ...icons, missing: missingIcon }
  }
}
