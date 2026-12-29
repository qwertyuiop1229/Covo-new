export type AttachmentPreview = { kind: 'image' | 'video' | 'audio'; mime: string } | { kind: 'text' };
export const ATTACHMENT_TEXT_LIMIT = 128 * 1024;

export function attachmentPreviewType(name: string): AttachmentPreview | undefined {
  const extension = name.split('.').at(-1)?.toLowerCase() ?? '';
  switch (extension) {
    case 'jpg': case 'jpeg': case 'jfif': return { kind: 'image', mime: 'image/jpeg' };
    case 'png': case 'apng': return { kind: 'image', mime: 'image/png' };
    case 'gif': case 'webp': case 'avif': case 'bmp': case 'heic': case 'heif':
      return { kind: 'image', mime: 'image/' + extension };
    case 'mp4': case 'm4v': return { kind: 'video', mime: 'video/mp4' };
    case 'mov': return { kind: 'video', mime: 'video/quicktime' };
    case 'webm': return { kind: 'video', mime: 'video/webm' };
    case 'ogv': return { kind: 'video', mime: 'video/ogg' };
    case 'mkv': return { kind: 'video', mime: 'video/x-matroska' };
    case 'avi': return { kind: 'video', mime: 'video/x-msvideo' };
    case 'mpg': case 'mpeg': return { kind: 'video', mime: 'video/mpeg' };
    case '3gp': return { kind: 'video', mime: 'video/3gpp' };
    case 'mp3': return { kind: 'audio', mime: 'audio/mpeg' };
    case 'm4a': case 'm4b': return { kind: 'audio', mime: 'audio/mp4' };
    case 'wav': return { kind: 'audio', mime: 'audio/wav' };
    case 'aac': case 'flac': return { kind: 'audio', mime: 'audio/' + extension };
    case 'ogg': case 'oga': case 'opus': return { kind: 'audio', mime: 'audio/ogg' };
    case 'weba': return { kind: 'audio', mime: 'audio/webm' };
    case 'txt': case 'md': case 'log': case 'csv': case 'tsv': case 'json': case 'yaml': case 'yml':
    case 'toml': case 'xml': case 'svg': case 'html': case 'css': case 'js': case 'ts':
      return { kind: 'text' };
    default: return undefined;
  }
}

export function readAttachmentText(data: ArrayBuffer) {
  const limit = ATTACHMENT_TEXT_LIMIT;
  const bytes = new Uint8Array(data, 0, Math.min(data.byteLength, limit));
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
    : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  const text = new TextDecoder(utf16, { fatal: true }).decode(bytes, { stream: data.byteLength > limit });
  if (text.includes('\0')) throw new Error('Binary content');
  return { text, partial: data.byteLength > limit };
}
