import type {User} from 'firebase/auth';
import type {DevicePublicKeys} from '../../src/crypto/deviceKeys';
export function enter(user:User,keys:DevicePublicKeys,key:CryptoKey,box:HTMLElement,live:()=>boolean):Promise<void>;
