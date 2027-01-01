export const deviceNameLimit = 48;

export function cleanDeviceName(value: unknown) {
 if(typeof value!=='string')return '';
 return Array.from(value.replace(/[\p{Cc}\p{Cf}]/gu,'').trim()).slice(0,deviceNameLimit).join('');
}

export function suggestedDeviceName(agent = navigator.userAgent, platform = navigator.platform, touch = navigator.maxTouchPoints,
 desktop = !!(globalThis as {__COVO_DESKTOP__?:unknown}).__COVO_DESKTOP__) {
 if(desktop){
  const version=(globalThis as {__COVO_DESKTOP__?:{betaVersion?:string}}).__COVO_DESKTOP__?.betaVersion;
  return version?'Covo Windows App（ベータ）':'Covo Windows App';
 }
 const browser=/Edg(?:A|iOS|e)?\//i.test(agent)?'Edge':/OPR\/|OPiOS\//i.test(agent)?'Opera':
  /SamsungBrowser\//i.test(agent)?'Samsung Internet':/Firefox\/|FxiOS\//i.test(agent)?'Firefox':
  /Chrome\/|CriOS\//i.test(agent)?'Chrome':/Safari\//i.test(agent)?'Safari':'';
 return deviceFamily(agent,platform,touch)+' Web'+(browser?' · '+browser:'');
}

function deviceFamily(agent:string,platform:string,touch:number) {
 if(/iPad/i.test(agent)||(/Mac/i.test(platform)&&touch>1))return 'iPad';
 if(/iPhone/i.test(agent))return 'iPhone';
 if(/Android/i.test(agent))return /Mobile/i.test(agent)?'Android スマートフォン':'Android タブレット';
 if(/CrOS/i.test(agent))return 'Chromebook';
 if(/Windows/i.test(agent))return 'Windows';
 if(/Macintosh|Mac OS X/i.test(agent))return 'Mac';
 if(/Linux/i.test(agent))return 'Linux PC';
 return 'Covo';
}

type NamedDevice = {keys:{deviceId:string};deviceName?:string};
const compareName=(name:string)=>name.normalize('NFKC').replace(/\s+/gu,' ').trim().toLowerCase();

export function sameDeviceName(a:unknown,b:unknown) {
 const left=cleanDeviceName(a),right=cleanDeviceName(b);
 return !!left&&!!right&&compareName(left)===compareName(right);
}

export function deviceLabel(device:NamedDevice, others:NamedDevice[] = []) {
 const name=cleanDeviceName(device.deviceName);
 const mark=device.keys.deviceId.slice(-6);
 if(!name)return '登録端末（'+mark+'）';
 return others.some(other=>other.keys.deviceId!==device.keys.deviceId&&sameDeviceName(other.deviceName,name))
  ?name+'（'+mark+'）':name;
}

export function uniqueDeviceName(base:string,existing:NamedDevice[]){
 const used=new Set(existing.flatMap(row=>[row.deviceName,deviceLabel(row),deviceLabel(row,existing)])
  .map(value=>compareName(cleanDeviceName(value))));
 const name=cleanDeviceName(base);
 if(!used.has(compareName(name)))return name;
 for(let n=2;;n++){
  const suffix=' ('+n+')';
  const candidate=Array.from(name).slice(0,deviceNameLimit-suffix.length).join('').trimEnd()+suffix;
  if(!used.has(compareName(candidate)))return candidate;
 }
}

export function registrationDeviceName(value:string,deviceId:string,existing:NamedDevice[] = []) {
 return uniqueDeviceName(cleanDeviceName(value)||deviceLabel({keys:{deviceId}}),existing);
}
