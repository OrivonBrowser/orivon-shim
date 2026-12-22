// The asynchronous `clipboard`: what `ClipboardItem` holds, what a write leaves for a read, and what `has` answers.
module.exports = async ({ clipboard, ClipboardItem, nativeImage }) => {
  const read = async (from = clipboard) => (await from.read()).map((item) => item.types.filter((type) => !type.startsWith('electron application/osclipboard')).sort())
  const said = async (run) => { try { return await run() } catch (error) { return `rejects ${error.constructor.name}: ${error.message}` } }
  const png = nativeImage.createFromBitmap(Buffer.alloc(16, 255), { width: 2, height: 2 }).toPNG()

  await clipboard.writeText('one')
  const text = { read: await clipboard.readText(), items: await read(), has: await clipboard.has('text/plain'), hasHtml: await clipboard.has('text/html') }
  await clipboard.write([new ClipboardItem({ 'text/plain': 'two', 'text/html': '<b>two</b>', 'image/png': new Blob([png], { type: 'image/png' }) })])
  const [first] = await clipboard.read()
  const html = await said(async () => { const blob = await first.getType('text/html'); return { type: blob.type, text: (await blob.text()).includes('<b>two</b>') } })
  const rich = { items: await read(), text: await clipboard.readText(), html, missing: await said(() => first.getType('text/rtf')) }
  await clipboard.write([new ClipboardItem({ 'web application/x-own': 'three', 'application/x-raw': 'four' })])
  const custom = { items: await read(), has: await clipboard.has('web application/x-own'), text: await clipboard.readText() }
  clipboard.clear()
  const cleared = { text: await clipboard.readText(), items: await read() }
  const item = new ClipboardItem({ 'text/plain': 'x' })
  return {
    text,
    rich,
    custom,
    cleared,
    item: {
      types: item.types,
      got: await said(async () => { const blob = await item.getType('text/plain'); return [blob.constructor.name, blob.type, await blob.text()] }),
      empty: await said(async () => new ClipboardItem({}).types),
      number: await said(async () => new ClipboardItem({ 'text/plain': 1 }).types)
    },
    write: {
      nothing: await said(async () => { await clipboard.write([]); return 'resolves' }),
      notAnItem: await said(async () => { await clipboard.write([{ 'text/plain': 'x' }]); return 'resolves' }),
      notAnArray: await said(async () => { await clipboard.write('x'); return 'resolves' })
    },
    selection: typeof clipboard.selection?.readText
  }
}
