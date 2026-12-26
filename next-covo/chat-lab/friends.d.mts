import type {User} from 'firebase/auth';
import type {DevicePublicKeys} from '../../src/crypto/deviceKeys';
export function enter(user:User, keys:DevicePublicKeys, key:CryptoKey, box:HTMLElement, live:()=>boolean, agreement:CryptoKey,parent?:unknown,directory?:typeof import("../admission/workspace").directory):Promise<void>;
