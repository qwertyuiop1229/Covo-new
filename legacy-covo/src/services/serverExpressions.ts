import { Bytes, collection, doc, getDocFromServer, getDocsFromServer, runTransaction } from 'firebase/firestore';
import { db } from '../firebase';

export type ExpressionKind = 'emoji' | 'sticker';
export type ServerExpression = { slot: string; id: string; name: string; author: string; emoji: string; description: string };
export type ExpressionScope = { server: string; uid: string };
export const expressionLimits = {
  emoji: { slots: 50, input: 1024 * 1024, output: 24 * 1024, size: 128 },
  sticker: { slots: 50, input: 1024 * 1024, output: 64 * 1024, size: 320 },
};

export const expressionKind = (slot: string): ExpressionKind => slot.startsWith('e') ? 'emoji' : 'sticker';

export function validateExpressionDetails(kind: ExpressionKind, name: string, emoji: string, description: string) {
  if (kind === 'emoji') return /^[a-zA-Z0-9_]{2,32}$/.test(name);
  return [...name].length >= 2 && [...name].length <= 30 && [...description].length <= 100
    && /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u.test(emoji)
    && [...new Intl.Segmenter().segment(emoji)].length === 1 && emoji.length <= 32;
}

function animationFrames(buffer: ArrayBuffer) {
  const view = new DataView(buffer);
  const type = (offset: number) => String.fromCharCode(...new Uint8Array(buffer, offset, 4));
  if (buffer.byteLength < 33 || type(12) !== 'IHDR') throw new Error('PNGファイルを読み込めません。');
  const width = view.getUint32(16), height = view.getUint32(20);
  let frames = 0, controls = 0;
  for (let offset = 8; offset + 12 <= buffer.byteLength;) {
    const length = view.getUint32(offset);
    if (offset + length + 12 > buffer.byteLength) throw new Error('PNGファイルを読み込めません。');
    const name = type(offset + 4);
    if (name === 'acTL' && length === 8) frames = view.getUint32(offset + 8);
    if (name === 'fcTL' && length === 26) {
      const w = view.getUint32(offset + 12), h = view.getUint32(offset + 16);
      const x = view.getUint32(offset + 20), y = view.getUint32(offset + 24);
      if (!w || !h || x + w > width || y + h > height) throw new Error('画像のフレームを読み込めません。');
      controls++;
    }
    offset += length + 12;
  }
  if (frames !== controls || frames > 90) throw new Error('アニメーションは90フレーム以下にしてください。');
  return { width, height, frames };
}

export type CropBox = { x:number; y:number; side:number };
export const optimizationLimit = 25 * 1024 * 1024;

async function compressAnimatedSticker(buffer: ArrayBuffer, frames: number, limit: number, crop: CropBox) {
  const { default: png } = await import('@lvcabral/upng');
  const decoded = png.decode(buffer);
  if (decoded.frames.length !== frames) throw new Error('アニメーションを読み込めませんでした。');
  const delays = decoded.frames.map(frame => Math.max(20, frame.delay));
  if (delays.reduce((total, delay) => total + delay, 0) > 5_000) throw new Error('アニメーションは5秒以内にしてください。');
  const source=document.createElement('canvas');
  source.width=decoded.width; source.height=decoded.height;
  const target=document.createElement('canvas');
  target.width=target.height=320;
  const input=source.getContext('2d')!, output=target.getContext('2d')!;
  output.imageSmoothingQuality='high';
  const pixels=png.toRGBA8(decoded).map(frame=>{
    input.putImageData(new ImageData(new Uint8ClampedArray(frame),source.width,source.height),0,0);
    output.clearRect(0,0,320,320);
    output.drawImage(source,crop.x,crop.y,crop.side,crop.side,0,0,320,320);
    return output.getImageData(0,0,320,320).data.buffer;
  });
  for (const colors of [128, 64, 32]) {
    const packed = png.encode(pixels, 320, 320, colors, delays);
    if (packed.byteLength <= limit) return new Blob([packed], { type: 'image/png' });
  }
  throw new Error('アニメーションを64 KiB以内に圧縮できませんでした。');
}

export async function compressExpression(file: File, kind: ExpressionKind, crop: CropBox) {
  const limits = expressionLimits[kind];
  if (file.size > optimizationLimit) throw new Error('25 MiB以下の画像を選んでください。');
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const signature = new TextDecoder('latin1').decode(bytes.subarray(0,64));
  const png = bytes[0] === 137 && signature.startsWith('PNG', 1);
  const webp = signature.startsWith('RIFF') && signature.startsWith('WEBP', 8);
  const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if ((webp && (signature.includes('ANIM') || (signature.startsWith('VP8X',12) && (bytes[20]&2)!==0))) || signature.startsWith('GIF8')) {
    throw new Error('カスタム絵文字には静止画を選んでください。');
  }
  if (png) {
    const { width, height, frames } = animationFrames(buffer);
    if (frames && kind === 'sticker') {
      if (width*height*frames > 12_000_000 || width>8192 || height>8192) throw new Error('アニメーションの解像度かフレーム数を減らしてください。');
      return compressAnimatedSticker(buffer, frames, limits.output, crop);
    }
  }
  if (!png && !jpeg && !webp) {
    throw new Error('PNG、JPEG、WebPを選んでください。');
  }
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const { naturalWidth: width, naturalHeight: height } = image;
    if (!width || !height) throw new Error('画像を開けません。');
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = limits.size;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('画像を処理できませんでした。');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image,crop.x,crop.y,crop.side,crop.side,0,0,limits.size,limits.size);
    for (const quality of [0.84, 0.72, 0.6, 0.49, 0.36, 0.24]) {
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', quality));
      if (blob?.type === 'image/webp' && blob.size <= limits.output) return blob;
    }
    throw new Error('画像を圧縮できませんでした。別の画像を選んでください。');
  } finally { URL.revokeObjectURL(url); }
}

const pendingCatalogs = new Map<string, Promise<ServerExpression[]>>();

export function listExpressions({ server, uid }: ExpressionScope) {
  const key = JSON.stringify([uid, server]);
  const pending = pendingCatalogs.get(key);
  if (pending) return pending;
  const request = getDocsFromServer(collection(db, 'servers', server, 'expressions'))
    .then(rows => rows.docs.map(row => ({ ...row.data(), slot: row.id }) as ServerExpression)
      .sort((a, b) => a.name.localeCompare(b.name, 'ja')))
    .finally(() => pendingCatalogs.delete(key));
  pendingCatalogs.set(key, request);
  return request;
}

type Fields = Pick<ServerExpression,'name'|'description'|'emoji'>;
export type ExpressionUpload = {kind:ExpressionKind; details:Fields; blob:Blob};

// Read every candidate before writing either size. Existing clients understand both slot formats.
export async function addExpressions(scope: ExpressionScope, uploads: ExpressionUpload[], rows: ServerExpression[]) {
  if (!uploads.length || new Set(uploads.map(u=>u.kind)).size!==uploads.length) throw Error('用途が重複しています。');
  const occupied = new Set(rows.map(row=>row.slot));
  const prepared = await Promise.all(uploads.map(async ({kind,details,blob})=>{
    const limits=expressionLimits[kind];
    if(!validateExpressionDetails(kind,details.name,details.emoji,details.description)
      || !(blob.type==='image/webp'||kind==='sticker'&&blob.type==='image/png') || blob.size>limits.output) throw Error('画像と名前を確認してください。');
    return {kind,data:{...details,id:crypto.randomUUID().replaceAll('-',''),author:scope.uid},
      image:Bytes.fromUint8Array(new Uint8Array(await blob.arrayBuffer()))};
  }));
  const base=doc(db,'servers',scope.server);
  for(let attempt=0;;attempt++){
    const chosen:string[]=[];
    try {
      return await runTransaction(db,async tx=>{
        chosen.length=0;
        let catalogChanged=false;
        for(const {kind} of prepared){
          let slot='';
          for(let n=0;n<expressionLimits[kind].slots;n++){
            const candidate=kind[0]+n;
            if(occupied.has(candidate))continue;
            if(!(await tx.get(doc(base,'expressions',candidate))).exists()){slot=candidate;break}
            catalogChanged=true;
          }
          if(!slot)throw Error('追加できる上限に達しました。');
          chosen.push(slot);
        }
        const items=prepared.map(({data,image},i)=>{
          const slot=chosen[i];
          tx.set(doc(base,'expressions',slot),data);
          tx.set(doc(base,'expressionImages',slot),{id:data.id,image});
          return {...data,slot};
        });
        return {items,catalogChanged:catalogChanged||attempt>0};
      });
    } catch(error){
      if(attempt>=2 || !chosen.length || (error as {code?:string}).code!=='permission-denied') throw error;
      let conflict=false;
      for(const slot of chosen)if((await getDocFromServer(doc(base,'expressions',slot))).exists()){
        occupied.add(slot); conflict=true;
      }
      if(!conflict)throw error;
    }
  }
}

export async function addExpression(scope: ExpressionScope, kind: ExpressionKind, details: Pick<ServerExpression,'name'|'description'|'emoji'>, blob: Blob, rows: ServerExpression[]) {
  const result=await addExpressions(scope,[{kind,details,blob}],rows);
  return {item:result.items[0],catalogChanged:result.catalogChanged};
}

export async function updateExpression(server: string, item: ServerExpression, details: Pick<ServerExpression,'name'|'description'|'emoji'>) {
  const metadata = doc(db, 'servers', server, 'expressions', item.slot);
  await runTransaction(db, async txn => {
    if ((await txn.get(metadata)).data()?.id !== item.id) throw new Error('一覧を更新してください。');
    txn.update(metadata, details);
  });
}

export async function deleteExpression(server: string, item: ServerExpression) {
  const metadata = doc(db, 'servers', server, 'expressions', item.slot);
  await runTransaction(db, async txn => {
    if ((await txn.get(metadata)).data()?.id !== item.id) throw new Error('一覧を更新してください。');
    txn.delete(metadata);
    txn.delete(doc(db, 'servers', server, 'expressionImages', item.slot));
  });
  for (const key of images.keys()) if (key.endsWith('/' + server + '/' + item.id)) images.delete(key);
}

const images = new Map<string, Promise<string | undefined>>();
export function loadExpressionImage(scope: ExpressionScope, slot: string, id: string) {
  const key = scope.uid + '/' + scope.server + '/' + id;
  let request = images.get(key);
  if (!request) {
    request = getDocFromServer(doc(db, 'servers', scope.server, 'expressionImages', slot)).then(result => {
      const data = result.data();
      if (data?.id !== id || !(data.image instanceof Bytes)) { images.delete(key); return; }
      const encoded = data.image.toBase64();
      const mime = encoded.startsWith('iVBORw0KGgo') ? 'image/png' : 'image/webp';
      return 'data:' + mime + ';base64,' + encoded;
    }, () => { images.delete(key); return undefined; });
    if (images.size >= 96) images.delete(images.keys().next().value!);
    images.set(key, request);
  }
  return request;
}

// Older clients can display the short name even when they do not render the artwork.
export function expressionToken(item: ServerExpression) {
  const label = Array.from(item.name.replaceAll(':', '：').replace(/[\r\n]/g, ' ')).slice(0, 32).join('');
  const hidden = Array.from(item.slot + '/' + item.id, character => String.fromCodePoint(0xe0000 + character.charCodeAt(0))).join('');
  return ':' + label + ':\u{E0001}' + hidden + '\u{E007F}';
}

export const expressionTokenPattern = /:([^:\r\n]{2,64}):\u{E0001}([\u{E002F}-\u{E0073}]{35,36})\u{E007F}/gu;

export function readExpressionMatch(found: RegExpMatchArray) {
  const decoded = Array.from(found[2], character => String.fromCharCode(character.codePointAt(0)! - 0xe0000)).join('');
  const identity = /^([es][0-9]{1,2})\/([a-f0-9]{32})$/.exec(decoded);
  if (!identity) return;
  return { slot: identity[1], id: identity[2], name: found[1] };
}

export function parseExpressionToken(value: string) {
  const found = [...value.matchAll(expressionTokenPattern)][0];
  if (found?.[0] === value) return readExpressionMatch(found);
}
