// Keep private query strings, fragments and invitation tokens out of requests.
export type LinkInfo={title?:string;description?:string;image?:string};
export type FetchCard=(url:string,signal:AbortSignal)=>Promise<LinkInfo>;
const pages=new Set(['github.com','github.blog','www.tiktok.com','lite.tiktok.com','www.wikipedia.org','en.wikipedia.org','ja.wikipedia.org','developer.mozilla.org','qiita.com','zenn.dev','note.com','www.nintendo.com','www.nintendo.co.jp','store.steampowered.com','www.apple.com','www.pixiv.net','open.spotify.com','www.nicovideo.jp','www.instagram.com','x.com','www.reddit.com','www.bbc.com','www.nhk.or.jp','news.yahoo.co.jp','www.yahoo.co.jp','openai.com','www.amazon.co.jp','www.amazon.com']);
const youtube=new Set(['youtube.com','www.youtube.com','m.youtube.com','music.youtube.com','youtu.be','www.youtube-nocookie.com']);
export function publicCard(raw:string){
 if(!raw||raw.length>2048)return;
 let url:URL;
 try{url=new URL(raw)}catch{return}
 if(url.protocol!=='https:'||url.username||url.password||url.port)return;
 const host=url.hostname;
 if(youtube.has(host)){
  const id=host==='youtu.be'?url.pathname.slice(1):url.pathname==='/watch'?url.searchParams.get('v'):url.pathname.match(/^\/(?:shorts|embed|live)\/([\w-]{11})\/?$/)?.[1];
  if(id&&/^[a-zA-Z0-9_-]{11}$/.test(id))return {url:'https://www.youtube.com/watch?v='+id,id};
  return;
 }
 if(!pages.has(host)||/\/(?:oauth|auth|logout|login|signin|reset|password|settings|account|invite|verify|unsubscribe|activate)(?:[/.]|$)/i.test(url.pathname))return;
 return {url:url.origin+url.pathname};
}
