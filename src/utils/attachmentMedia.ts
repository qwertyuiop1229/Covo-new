import { ATTACHMENT_PREVIEW_MAX_BYTES, DM_ATTACHMENT_MAX_BYTES } from '../security/attachmentLimits';

const imageExtensions = /\.(?:jpe?g|jfif|png|apng|webp|avif|heic|heif|gif|bmp|tiff?|jxl|ico|svg)$/i;
const videoExtensions = /\.(?:mp4|m4v|mov|webm|mkv|avi|mpg|mpeg|3gp|3g2|ogv|wmv|mts|m2ts)$/i;
const audioExtensions = /\.(?:wav|mp3|m4a|aac|flac|ogg|oga|opus)$/i;
export const MEDIA_COMPRESSION_INPUT_LIMIT = 48 * 1024 * 1024;

export function attachmentMediaKind(file: Pick<File, 'name' | 'type'>) {
  if (file.type.startsWith('image/') || imageExtensions.test(file.name)) return 'image';
  if (file.type.startsWith('video/') || videoExtensions.test(file.name)) return 'video';
  if (file.type.startsWith('audio/') || audioExtensions.test(file.name)) return 'audio';
  return undefined;
}

function compressedFile(file: File, blob: Blob, extension: string) {
  if (blob.size >= file.size || blob.size > DM_ATTACHMENT_MAX_BYTES) {
    throw new Error('画質を保ったまま25 MiB以下に圧縮できませんでした。');
  }
  return new File([blob], file.name.replace(/\.[^.]+$/, '') + '.' + extension, { type: blob.type });
}

async function checkStillImage(file: File, signal: AbortSignal) {
  if (/\.(?:gif|apng|svg)$/i.test(file.name) || /^(?:image\/gif|image\/apng|image\/svg\+xml)$/.test(file.type)) {
    throw new Error('この形式では動きや見た目を保つため、圧縮を利用できません。');
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  signal.throwIfAborted();
  const tag = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  const lengths = new DataView(bytes.buffer);
  if (tag(0) === 'GIF8' || (tag(0) === 'RIFF' && tag(8) === 'WEBP' && tag(12) === 'VP8X' && (bytes[20] & 2))) {
    throw new Error('動く画像はオリジナルで送信できます。');
  }
  if (bytes[0] === 137 && tag(1).startsWith('PNG')) {
    for (let i = 8; i + 8 <= bytes.length;) {
      const kind = tag(i + 4);
      if (kind === 'acTL') throw new Error('動く画像はオリジナルで送信できます。');
      if (kind === 'IDAT' || kind === 'IEND') break;
      i += lengths.getUint32(i) + 12;
    }
  }
  if (tag(4) === 'ftyp') {
    const end = Math.min(bytes.length, lengths.getUint32(0), 4096);
    for (let i = 8; i + 4 <= end; i += 4) {
      if (['avis', 'msf1', 'hevc', 'hevx'].includes(tag(i))) throw new Error('画像シーケンスはオリジナルで送信できます。');
    }
  }
}

async function compressImage(file: File, signal: AbortSignal) {
  await checkStillImage(file, signal);
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(file); }
  catch { throw new Error('このブラウザーでは画像を圧縮できません。'); }
  const canvas = document.createElement('canvas');
  try {
    const context = canvas.getContext('2d');
    if (!context) throw new Error('画像を圧縮できませんでした。');
    const jpeg = /^image\/jpe?g$/i.test(file.type) || /\.(?:jpe?g|jfif)$/i.test(file.name);
    const type = jpeg ? 'image/jpeg' : 'image/webp';
    for (const [edge, quality] of [[2560, .9], [2048, .87], [1600, .84]]) {
      signal.throwIfAborted();
      const ratio = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
      canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
      context.imageSmoothingQuality = 'high';
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const output = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
      signal.throwIfAborted();
      if (output && output.size < file.size && output.size <= DM_ATTACHMENT_MAX_BYTES) {
        const extension = output.type === 'image/webp' ? 'webp' : output.type === 'image/jpeg' ? 'jpg' : 'png';
        return compressedFile(file, output, extension);
      }
    }
    throw new Error('画質を保ったまま、元より小さく圧縮できませんでした。');
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 0;
  }
}

async function videoCover(file:File, signal:AbortSignal, duration?:(seconds:number)=>void){
  const video=document.createElement('video');
  const url=URL.createObjectURL(file);
  video.muted=true;
  video.playsInline=true;
  try{
    await new Promise<void>((resolve,reject)=>{
      const stop=()=>{finish();reject(Error('preview unavailable'))};
      const timer=setTimeout(stop,5000);
      const finish=()=>{clearTimeout(timer);signal.removeEventListener('abort',stop)};
      signal.addEventListener('abort',stop,{once:true});
      video.onerror=stop;
      video.onloadedmetadata=()=>{
        if(Number.isFinite(video.duration))duration?.(video.duration);
        if(Number.isFinite(video.duration))video.currentTime=Math.min(.12,video.duration/2)||0;
      };
      video.onloadeddata=()=>{if(!video.seeking){finish();resolve()}};
      video.onseeked=()=>{finish();resolve()};
      video.src=url;
    });
    signal.throwIfAborted();
    const canvas=document.createElement('canvas');
    for(const edge of [420,256]){
      signal.throwIfAborted();
      const scale=Math.min(1,edge/Math.max(video.videoWidth,video.videoHeight));
      canvas.width=Math.round(video.videoWidth*scale);
      canvas.height=Math.round(video.videoHeight*scale);
      canvas.getContext('2d')!.drawImage(video,0,0,canvas.width,canvas.height);
      const cover=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,'image/webp',edge===420?.7:.55));
      if(cover?.type==='image/webp'&&cover.size<=ATTACHMENT_PREVIEW_MAX_BYTES&&cover.size<file.size)return cover;
    }
  }catch{signal.throwIfAborted()}
  finally{video.removeAttribute('src');video.load();URL.revokeObjectURL(url)}
}

export async function createAttachmentThumbnail(file: File, signal: AbortSignal, duration?:(seconds:number)=>void) {
  signal.throwIfAborted();
  if(videoExtensions.test(file.name))return videoCover(file,signal,duration);
  if (file.size < 96 * 1024 || file.size > MEDIA_COMPRESSION_INPUT_LIMIT ||
      !/\.(?:jpe?g|png|webp)$/i.test(file.name)) return;
  signal.throwIfAborted();
  let bitmap: ImageBitmap | undefined;
  try {
    await checkStillImage(file, signal);
    bitmap = await createImageBitmap(file);
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    if (!context) return;
    for (const edge of [512, 384, 288]) {
      signal.throwIfAborted();
      const ratio = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
      canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
      context.imageSmoothingQuality = 'high';
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const result = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', .78));
      signal.throwIfAborted();
      if (result?.type !== 'image/webp') return;
      if (result.size && result.size <= ATTACHMENT_PREVIEW_MAX_BYTES) return result;
    }
  } catch {
    signal.throwIfAborted();
  } finally {
    bitmap?.close();
  }
}

type CapturableVideo = HTMLVideoElement & {
  captureStream?: () => MediaStream;
  mozCaptureStream?: () => MediaStream;
};

async function compressVideo(file: File, signal: AbortSignal, audioOnly = false, progress?:(fraction:number)=>void) {
  const video = document.createElement('video') as CapturableVideo;
  const capture = video.captureStream ?? video.mozCaptureStream;
  const browserSupportsRecorder = typeof MediaRecorder !== 'undefined';
  if (!capture || !browserSupportsRecorder) throw new Error('このブラウザーでは動画の圧縮を利用できません。');
  const address = URL.createObjectURL(file);
  video.ontimeupdate=()=>{if(video.duration&&Number.isFinite(video.duration))progress?.(video.currentTime/video.duration)};
  video.preload = 'auto';
  video.playsInline = true;
  video.muted = true;

  let stream: MediaStream | undefined;
  let recorder: MediaRecorder | undefined;
  let timeout: number | undefined;
  let onAbort: (() => void) | undefined;
  try {
    return await new Promise<File>((resolve, reject) => {
      function failure(message: string) { reject(new Error(message)); }
      function stopRecording() {
        if (recorder?.state === 'recording') recorder.stop();
      }
      timeout = window.setTimeout(() => failure('動画の圧縮がタイムアウトしました。'), 30_000);
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
      video.addEventListener('error', () => failure('このブラウザーでは動画の形式を読み込めません。'), { once: true });
      video.addEventListener('ended', stopRecording, { once: true });
      video.addEventListener('canplay', async () => {
        if (signal.aborted || !Number.isFinite(video.duration) || video.duration <= 0 || video.duration > 20) {
          failure('品質を保つため、圧縮できる動画と音声は20秒以内です。');
          return;
        }
        try {
          stream = capture.call(video);
          const types = audioOnly ? ['audio/mp4', 'audio/webm;codecs=opus', 'audio/ogg;codecs=opus']
            : ['video/mp4', 'video/webm;codecs=vp8,opus', 'video/webm'];
          const mimeType = types.find((type) => MediaRecorder.isTypeSupported(type));
          if (!mimeType || !(audioOnly ? stream.getAudioTracks() : stream.getVideoTracks()).length) throw new Error('Media capture is unavailable');
          const audioRate = stream.getAudioTracks().length ? 64_000 : 0;
          const videoRate = Math.min(2_800_000, Math.floor(DM_ATTACHMENT_MAX_BYTES * 8 * .85 / video.duration) - audioRate);
          recorder = new MediaRecorder(stream, { mimeType, ...(audioOnly ? { audioBitsPerSecond: 96_000 } : { videoBitsPerSecond: videoRate }) });
          const chunks: Blob[] = [];
          recorder.addEventListener('dataavailable', ({ data }) => { if (data.size) chunks.push(data); });
          recorder.addEventListener('error', () => failure('動画を書き出せませんでした。'), { once: true });
          recorder.addEventListener('stop', () => {
            try {
              const output = new Blob(chunks, { type: recorder!.mimeType });
              if (!output.size) throw new Error('動画を書き出せませんでした。');
              const extension = audioOnly ? (output.type.startsWith('audio/mp4') ? 'm4a' : output.type.startsWith('audio/ogg') ? 'ogg' : 'weba')
                : output.type.startsWith('video/mp4') ? 'mp4' : 'webm';
              resolve(compressedFile(file, output, extension));
            } catch (error) { reject(error); }
          }, { once: true });
          recorder.start();
          await video.play();
        } catch { failure('このブラウザーでは動画を圧縮できません。'); }
      }, { once: true });
      video.src = address;
    });
  } finally {
    video.ontimeupdate=null;
    window.clearTimeout(timeout);
    if (onAbort) signal.removeEventListener('abort', onAbort);
    video.pause();
    if (recorder?.state === 'recording') recorder.stop();
    stream?.getTracks().forEach((track) => track.stop());
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(address);
  }
}

export async function compressAttachmentMedia(file: File, signal: AbortSignal, progress?:(fraction:number)=>void) {
  signal.throwIfAborted();
  if (file.size > MEDIA_COMPRESSION_INPUT_LIMIT) throw new Error('端末内で圧縮できる元ファイルは48 MiBまでです。');
  const kind = attachmentMediaKind(file);
  return kind === 'audio' || kind === 'video' ? compressVideo(file, signal, kind === 'audio',progress) : compressImage(file, signal);
}

export const attachmentOriginalNotice = '圧縮できなかったファイルはオリジナルで送信しました。';

export async function prepareAttachmentMedia(file: File, original: boolean, signal: AbortSignal, progress?:(fraction:number)=>void) {
  signal.throwIfAborted();
  if (original || !attachmentMediaKind(file)) return { file, original, fallback: false };
  try {
    return { file: await compressAttachmentMedia(file, signal, progress), original, fallback: false };
  } catch {
    signal.throwIfAborted();
    return { file, original, fallback: true };
  }
}
