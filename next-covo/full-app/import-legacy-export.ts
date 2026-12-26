import { decode } from '../../src/crypto/deviceKeys';
import { openLegacyChannelExport } from '../../src/crypto/legacyChannelExport';

type Params = {
  file: Blob;
  code: string;
  source: { server: string; channel: string; uid: string };
  room: string;
  channel: string;
  accounts: Map<string,string>;
  archive: { stage: (data: { room: string; channel: string; accounts: Map<string,string>; posts: object[] }) => Promise<unknown> };
};

export async function importLegacyExport({ file, code, source, room, channel, accounts, archive }: Params) {
  const data = await openLegacyChannelExport(file, code);
  if (!data?.source || !accounts.has(source.uid) || data.source.server !== source.server ||
      data.source.channel !== source.channel || data.source.uid !== source.uid ||
      !Array.isArray(data.posts) || data.posts.length > 100) throw new Error('history-file');
  type ExportFile = {id:string;name:string;expires:number;status:string;data?:string};
  const posts = data.posts.map((post: {readers:string[];files:ExportFile[]}) => {
    if (!post || !Array.isArray(post.readers) || post.readers.length !== 1 || post.readers[0] !== source.uid ||
        !Array.isArray(post.files) || post.files.length > 5) throw new Error('history-file');
    return { ...post, files: post.files.map((file: ExportFile) => ({
      id: file.id, name: file.name, expires: file.expires, mime: 'application/octet-stream',
      bytes: file.status === 'ready' && typeof file.data === 'string' ? decode(file.data) : undefined,
    })) };
  });
  return archive.stage({ room, channel, accounts, posts });
}
