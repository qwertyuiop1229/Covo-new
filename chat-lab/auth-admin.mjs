import {getFirestore} from 'firebase-admin/firestore';
import {getAuth} from 'firebase-admin/auth';
import {adminService} from './admin-service.mjs';
// Emulator only. Production uses the isolated service binding.
export function privateRevoke(app){
 if(process.env.FIREBASE_AUTH_EMULATOR_HOST!=='127.0.0.1:9097'||process.env.FIRESTORE_EMULATOR_HOST!=='127.0.0.1:8793'||app.options.projectId!=='demo-covo-40b')throw Error('project');
 return adminService(getAuth(app),getFirestore(app));
}
