// Keep the avatar dark enough for white initials. Each banner is paired
// with a different shade from the same family.
const palettes=[
 {avatarColor:'#383a83',bannerColor:'#6875d3'},
 {avatarColor:'#244a86',bannerColor:'#5485ce'},
 {avatarColor:'#225168',bannerColor:'#5b97b3'},
 {avatarColor:'#1d564e',bannerColor:'#529b89'},
 {avatarColor:'#2f543c',bannerColor:'#6aa280'},
 {avatarColor:'#4c3874',bannerColor:'#9b77ce'},
 {avatarColor:'#653765',bannerColor:'#ab79b2'},
 {avatarColor:'#71364f',bannerColor:'#c17b98'},
 {avatarColor:'#3d4860',bannerColor:'#8195b5'},
 {avatarColor:'#28477a',bannerColor:'#6a91dd'},
 {avatarColor:'#514075',bannerColor:'#8b7fc7'},
 {avatarColor:'#245451',bannerColor:'#58a6a0'},
] as const;
function shade(hex:string,amount:number){
 const rgb=parseInt(hex.slice(1),16);
 return '#'+[16,8,0].map(shift=>{
  const channel=(rgb>>shift)&255;
  return (channel+amount).toString(16).padStart(2,'0');
 }).join('');
}
export function profileColors(uid:string){
 let hash=2166136261;
 for(const char of uid)hash=Math.imul(hash^char.codePointAt(0)!,16777619);
 const seed=hash>>>0;
 const {avatarColor,bannerColor}=palettes[seed%palettes.length];
 const tint=Math.floor(seed/palettes.length);
 const defaultBannerColor=shade(bannerColor,Math.floor(tint/9)%13-6);
 return {
  avatarColor:shade(avatarColor,tint%9-4),
  bannerColor:defaultBannerColor,
  defaultBannerColor,
 };

}
