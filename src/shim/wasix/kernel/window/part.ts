// The part of the kernel only a program with a window needs: served socket paths, input devices, memfds held in a
// program's own memory, and files fetched when opened. The kernel's script is built without it, and a second script
// built from this file is put before it for a start that asks (../../../worker/window-part.ts).

export { markPageSockets } from '../vfs/page-marks.js'
export { servePageDevices } from '../input/page-device.js'
export { caughtUp, pageServerAt, pageSocketTaken } from '../sockets/page-server.js'
export { behindOwn, mapOwn, unmapOwn } from '../shared/own-memory.js'
export { LaterFiles } from '../../../worker/later-files.js'
