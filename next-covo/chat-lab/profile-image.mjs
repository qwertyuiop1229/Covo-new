function dimensions(format,bytes){
 const view=new DataView(bytes.buffer),text=(offset,length)=>String.fromCharCode(...bytes.subarray(offset,offset+length));
 if(format==='png'&&view.getUint32(0)===0x89504e47&&view.getUint32(4)===0x0d0a1a0a&&text(12,4)==='IHDR'){
  return [view.getUint32(16),view.getUint32(20)];
 }
 if(format==='webp'&&text(0,4)==='RIFF'&&text(8,4)==='WEBP'){
  const type=text(12,4);
  if(type==='VP8 '&&text(23,3)==='\x9d\x01\x2a')return [view.getUint16(26,true)&16383,view.getUint16(28,true)&16383];
  if(type==='VP8L'&&bytes[20]===0x2f){
   const bits=view.getUint32(21,true);
   return [1+(bits&16383),1+((bits>>>14)&16383)];
  }
  if(type==='VP8X'&&!(bytes[20]&2)){
   const u24=offset=>bytes[offset]+256*bytes[offset+1]+65536*bytes[offset+2];
   return [1+u24(24),1+u24(27)];
  }
 }
 if(format==='jpeg'&&view.getUint16(0)===0xffd8){
  for(let offset=2;offset+4<=bytes.length;){
   if(bytes[offset++]!==255)return;
   while(bytes[offset]===255)offset++;
   const marker=bytes[offset++],size=view.getUint16(offset);
   if(marker===0xda||marker===0xd9||size<2||offset+size>bytes.length)return;
   if(marker>=0xc0&&marker<=0xcf&&![0xc4,0xc8,0xcc].includes(marker)&&size>=8)
    return [view.getUint16(offset+5),view.getUint16(offset+3)];
   offset+=size;
  }
 }
}
export function profileImage(value,max){
 if(typeof value!=='string'||value.length>max)return false;
 const match=/^data:image\/(png|webp|jpeg);base64,([a-zA-Z0-9+/]+={0,2})$/.exec(value);
 if(!match||match[2].length%4)return false;
 try{
  const bytes=Uint8Array.from(atob(match[2]),char=>char.charCodeAt(0));
  const size=dimensions(match[1],bytes);
  return !!size&&size.every(n=>n>0&&n<=2048)&&size[0]*size[1]<=1_048_576;
 }catch{return false}
}
