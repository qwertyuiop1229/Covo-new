import type {ThemeId} from "../types/covo";
const bases=[
  {
    "frame": "#1b1c20",
    "sidebar": "#26282d",
    "canvas": "#2f3136",
    "floating": "#23252a",
    "elevated": "#282a2f",
    "composer": "#383a40",
    "input": "#1b1c20",
    "dock": "#222429"
  },
  {
    "frame": "#121214",
    "sidebar": "#1a1a1e",
    "canvas": "#222327",
    "floating": "#1d1e22",
    "elevated": "#1e1f24",
    "composer": "#2b2c31",
    "input": "#141417",
    "dock": "#1a1b1f"
  },
  {
    "frame": "#0d1020",
    "sidebar": "#14182a",
    "canvas": "#101326",
    "floating": "#1e243c",
    "elevated": "#191e33",
    "composer": "#1c2137",
    "input": "#0d1121",
    "dock": "#1a2036"
  },
  {
    "frame": "#070709",
    "sidebar": "#101114",
    "canvas": "#000000",
    "floating": "#141519",
    "elevated": "#101114",
    "composer": "#18191d",
    "input": "#0a0b0d",
    "dock": "#111216"
  },
  {
    "frame": "#e3e5e8",
    "sidebar": "#f2f3f5",
    "canvas": "#ffffff",
    "floating": "#ffffff",
    "elevated": "#f2f3f5",
    "composer": "#ebedef",
    "input": "#e3e5e8",
    "dock": "#ebedef"
  }
];

export const themes:ThemeId[]=['ash','dark','midnight','onyx','light'];
export const names=['アッシュ','ダーク','ミッドナイト','オニキス','ライト'];
export const hues=['海','空','藤','すみれ','桜','珊瑚','琥珀','若葉','翡翠','青磁'];
export const colors=['#367ae1','#369dc9','#7b72e2','#ac65d0','#dc659b','#dc6555','#d69537','#80a848','#3dac79','#26a6a6'];
export type Book={revision:number;items:{id:number;share:boolean}[]};
const books=new Map<string,Book>();
const key=(uid:string)=>'covo-colors/'+uid;
export function book(uid:string):Book{
 if(!books.has(uid))try{const b=JSON.parse(localStorage.getItem(key(uid))||'null');if(b?.items)books.set(uid,b)}catch{}
 return books.get(uid)??{revision:0,items:[]};
}
export function receive(uid:string,b:Book){
 if(!b||b.revision<=book(uid).revision)return;
 books.set(uid,b);
 try{localStorage.setItem(key(uid),JSON.stringify(b))}catch{}
 window.dispatchEvent(new Event('next-display'));
}
if(typeof window!=='undefined')window.addEventListener('covo-palettes',e=>{
 const {uid,book:b}=(e as CustomEvent).detail;receive(uid,b);
});
// IDs 0..149 retain their original colors. Custom hues have bounded saturation and lightness.
// Keep all original IDs, packing the 252 intermediate steps after them.
const legacy=64950;
export const limit=150+5*360*256*9;
const position=(id:number)=>Math.floor((id-legacy)/9);
export const base=(id:number)=>id<150?Math.floor(id/30):id<legacy?Math.floor((id-150)/12960):Math.floor(position(id)/(360*252));
export const tone=(id:number)=>id<150?Math.floor(id/3)%10:-1;
export const hue=(id:number)=>id<150?200:id<legacy?Math.floor((id-150)/36)%360:Math.floor(position(id)/252)%360;
export const saturation=(id:number)=>{
 if(id<150)return 170;
 if(id<legacy)return Math.floor((id-150)/9)%4*85;
 const n=position(id)%252;
 return n+1+Math.floor(n/84);
};
export const accent=(id:number)=>id<150?0:Math.floor((id-150)/3)%3;
export const custom=(b:number,h:number,s:number,a:number,d:number)=>s%85===0
 ?150+((b*360+h)*4+s/85)*9+a*3+d
 :legacy+((b*360+h)*252+s-1-Math.floor(s/85))*9+a*3+d;
export function tint(h:number,s:number){
 const k=(n:number)=>(n+h/30)%12;
 return '#'+[0,8,4].map(n=>Math.round(255*(.52-(.16+.05*(s/85))*Math.max(-1,Math.min(k(n)-3,9-k(n),1)))).toString(16).padStart(2,'0')).join('');
}
export function paint(id?:number){
 const style:Record<string,string>={};
 if(id===undefined||!Number.isInteger(id)||id<0||id>=limit)return style;
 const color=colors[tone(id)]??tint(hue(id),saturation(id)),light=base(id)===4;
 const mix=(a:string,p:number,c=color)=>'#'+[1,3,5].map(i=>Math.round(parseInt(a.slice(i,i+2),16)*(1-p)+parseInt(c.slice(i,i+2),16)*p).toString(16).padStart(2,'0')).join('');
 for(const [name,value] of Object.entries(bases[base(id)])){
  style['--dc-bg-'+name]=mix(value,[.07,.13,.19][id%3]);
 }
 const detail=accent(id)?tint((hue(id)+(accent(id)===1?35:190))%360,saturation(id)):color;
 style['--dc-brand']=mix('#233850',.32,detail);
 style['--dc-border-strong']=light?'#17294855':'#e9eeff50';
 style['--dc-bg-modifier-hover']=light?'#11234516':'#eef3ff16';
 style['--dc-tab-active']=mix(light?'#c5cad2':bases[base(id)].composer,.19,detail);
 style['--dc-text-primary']=light?'#101421':'#fafbff';
 style['--dc-text-secondary']=light?'#303849':'#e4e8f3';
 style['--dc-text-muted']=light?'#42495b':'#cbd2e1';
 style['--dc-text-link']=mix(light?'#102955':'#ffffff',.26,detail);
 style['--dc-border-subtle']=light?'#17294830':'#e9eeff30';
 style['--dc-bg-modifier-selected']=light?'#11234522':'#eef3ff26';
 return style;
}
export type Layout={fontSize:number;width:number;gap:number};
let draft:{uid:string;id:number;layout?:Layout}|undefined;
export const trial=(uid:string)=>draft?.uid===uid?draft.layout:undefined;
export function preview(uid:string,id?:number,layout?:Layout){
 if(id===undefined&&draft?.uid!==uid)return;
 draft=id===undefined?undefined:{uid,id,layout};
 window.dispatchEvent(new Event('next-display'));
}
export function displayColor(uid:string,slot?:number){
 const id=draft?.uid===uid?draft.id:slot===undefined?undefined:book(uid).items[slot]?.id;
 return id===undefined?{}:{theme:themes[base(id)],tint:id};
}
