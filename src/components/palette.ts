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
export const base=(id:number)=>Math.floor(id/30);
export const tone=(id:number)=>Math.floor(id/3)%10;
export const label=(id:number)=>names[base(id)]+' · '+hues[tone(id)]+' '+['淡','標準','深'][id%3];
export function paint(id?:number){
 const style:Record<string,string>={};
 if(id===undefined||!Number.isInteger(id)||id<0||id>=150)return style;
 const color=colors[tone(id)],light=base(id)===4;
 const mix=(a:string,p:number)=>'#'+[1,3,5].map(i=>Math.round(parseInt(a.slice(i,i+2),16)*(1-p)+parseInt(color.slice(i,i+2),16)*p).toString(16).padStart(2,'0')).join('');
 for(const [name,value] of Object.entries(bases[base(id)])){
  style['--dc-bg-'+name]=mix(value,[.07,.13,.19][id%3]);
 }
 style['--dc-brand']=mix('#233850',.32);
 style['--dc-text-primary']=light?'#101421':'#fafbff';
 style['--dc-text-secondary']=light?'#303849':'#e4e8f3';
 style['--dc-text-muted']=light?'#42495b':'#cbd2e1';
 style['--dc-text-link']=mix(light?'#102955':'#ffffff',.26);
 style['--dc-border-subtle']=light?'#17294830':'#e9eeff30';
 style['--dc-bg-modifier-selected']=light?'#11234522':'#eef3ff26';
 return style;
}
let draft:{uid:string;id:number}|undefined;
export function preview(uid:string,id?:number){
 if(id===undefined&&draft?.uid!==uid)return;
 draft=id===undefined?undefined:{uid,id};
 window.dispatchEvent(new Event('next-display'));
}
export function displayColor(uid:string,slot?:number){
 const id=draft?.uid===uid?draft.id:slot===undefined?undefined:book(uid).items[slot]?.id;
 return id===undefined?{}:{theme:themes[base(id)],tint:id};
}
