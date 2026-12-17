import { createSecurityServer } from './nodeServer';
import { firestoreSecurityStore } from './store';
import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { createLegacyServerCleanup } from './legacyServerData';

const projectId = process.env.COVO_FIREBASE_PROJECT_ID;
const origin = process.env.COVO_APP_ORIGIN;
if (!projectId || !origin) throw new Error('COVO_FIREBASE_PROJECT_ID and COVO_APP_ORIGIN are required');
if (process.env.FIREBASE_AUTH_EMULATOR_HOST && !projectId.startsWith('demo-')) throw new Error('Use a demo project for testing');
const firebase = initializeApp({ projectId, ...(!process.env.FIREBASE_AUTH_EMULATOR_HOST && { credential: applicationDefault() }) });
const auth = getAuth(firebase);
const database = process.env.COVO_FIRESTORE_DATABASE_ID;
const db = database ? getFirestore(firebase, database) : getFirestore(firebase);
const legacyUrl = process.env.COVO_LEGACY_RTDB_URL;
const cleanup = legacyUrl ? createLegacyServerCleanup(legacyUrl, async () => firebase.options.credential
  ? (await firebase.options.credential.getAccessToken()).access_token : 'owner', projectId.startsWith('demo-')) : undefined;
createSecurityServer(auth, firestoreSecurityStore(db), origin, undefined, cleanup)
  .listen(Number(process.env.COVO_SECURITY_PORT ?? 3100), '0.0.0.0');
