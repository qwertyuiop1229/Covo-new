export const deviceNameLimit = 48;

export function cleanDeviceName(value: unknown) {
 if(typeof value!=='string')return '';
 return Array.from(value.replace(/[\p{Cc}\p{Cf}]/gu,'').trim()).slice(0,deviceNameLimit).join('');
}

export function suggestedDeviceName(agent = navigator.userAgent, platform = navigator.platform, touch = navigator.maxTouchPoints) {
 if(/iPad/i.test(agent)||(/Mac/i.test(platform)&&touch>1))return 'iPad';
 if(/iPhone/i.test(agent))return 'iPhone';
 if(/Android/i.test(agent))return /Mobile/i.test(agent)?'Android スマートフォン':'Android タブレット';
 if(/CrOS/i.test(agent))return 'Chromebook';
 if(/Windows/i.test(agent))return 'Windows PC';
 if(/Macintosh|Mac OS X/i.test(agent))return 'Mac';
 if(/Linux/i.test(agent))return 'Linux PC';
 return '';
}

type NamedDevice = {keys:{deviceId:string};deviceName?:string};
const compareName=(name:string)=>name.normalize('NFKC').toLowerCase();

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

export function registrationDeviceName(value:string,deviceId:string,existing:NamedDevice[] = []) {
 const name=cleanDeviceName(value);
 return name&&!existing.some(other=>sameDeviceName(deviceLabel(other),name))
  ?name:deviceLabel({keys:{deviceId}});
}
