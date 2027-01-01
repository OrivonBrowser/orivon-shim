// The support rows of the objects an export hands out: a channel's ports, a `net.request` and its answer, a download
// and a utility process. A row's export is the one that hands the object out.

import { each, type SupportRow } from '../support-row.ts'

/** The rows of the members of those objects. */
export const MEMBERS: readonly SupportRow[] = [
  ...each('MessageChannelMain')('works', 'port1 port2 port1.postMessage port1.start port1.close', 'Two ports: what one posts the other ' +
    'gets once it is started, with ports passed along.', ''),
  ...each('net')('works', 'ClientRequest.abort ClientRequest.end ClientRequest.followRedirect ClientRequest.getHeader ' +
    'ClientRequest.getUploadProgress ClientRequest.removeHeader ClientRequest.setHeader ClientRequest.write', 'As in Electron.', ''),
  ...each('net')('different', 'ClientRequest.chunkedEncoding', 'Keeps what it is set to; the body is read whole before the request leaves.', 'the body is sent whole', { level: 'partial', limit: 'The request body is read whole before it leaves, so it cannot be streamed.', fix: 'can' }),
  ...each('net')('works', 'IncomingMessage.headers IncomingMessage.httpVersion IncomingMessage.httpVersionMajor ' +
    'IncomingMessage.httpVersionMinor IncomingMessage.rawHeaders IncomingMessage.statusCode IncomingMessage.statusMessage', 'As in Electron.', ''),
  ...each('session')('works', 'DownloadItem.cancel DownloadItem.getContentDisposition DownloadItem.getETag DownloadItem.getFilename ' +
    'DownloadItem.getInitiatorOrigin DownloadItem.getLastModifiedTime DownloadItem.getMimeType DownloadItem.getReceivedBytes ' +
    'DownloadItem.getStartTime DownloadItem.getEndTime DownloadItem.getState DownloadItem.getTotalBytes DownloadItem.getURL ' +
    'DownloadItem.getURLChain DownloadItem.hasUserGesture DownloadItem.isPaused DownloadItem.pause DownloadItem.savePath ' +
    'DownloadItem.getSavePath DownloadItem.setSavePath DownloadItem.getSaveDialogOptions DownloadItem.setSaveDialogOptions', 'As in Electron.', ''),
  ...each('session')('different', 'DownloadItem.getCurrentBytesPerSecond DownloadItem.getPercentComplete DownloadItem.canResume DownloadItem.resume',
    'The speed is the average since the start; only a paused download resumes, and one that was interrupted is asked for again.',
    'only a paused download resumes'),
  ...each('nativeImage', 'both')('works', 'addRepresentation crop getAspectRatio getBitmap getNativeHandle getScaleFactors getSize ' +
    'isEmpty isTemplateImage setTemplateImage toBitmap toDataURL toPNG isMacTemplateImage', 'As in Electron on Linux, where ' +
    '`getNativeHandle` throws `Not implemented`.', ''),
  ...each('nativeImage', 'both')('different', 'resize', 'Computed here and not by Skia: the size is Electron\'s, the pixels are close to it.',
    'pixels differ slightly'),
  ...each('nativeImage', 'both')('different', 'toJPEG', 'Encoded here: the bytes differ from Electron\'s, the picture does not.', 'bytes differ'),
  ...each('utilityProcess')('different', 'kill pid postMessage stdout stderr', 'Of the Worker the process runs in: `pid` is a number of the ' +
    'page\'s own, and `kill` ends the Worker.', 'a Worker of the page')
]
