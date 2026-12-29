import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const [projectId, databaseId, mode] = process.argv.slice(2);
if (!projectId || !databaseId || (mode && mode !== '--apply')) {
  throw new Error('Usage: node scripts/backfill-server-ownership.mjs PROJECT DATABASE [--apply]');
}
const db = getFirestore(initializeApp({ credential: applicationDefault(), projectId }), databaseId);
const ownership = new Map();
for await (const profile of db.collection('users_public').select().stream()) ownership.set(profile.id, []);
for await (const server of db.collection('servers').select('ownerId').stream()) {
  const owner = server.get('ownerId');
  if (typeof owner !== 'string' || !owner || owner.includes('/')) throw new Error('Invalid server owner in ' + server.id);
  const servers = ownership.get(owner) ?? [];
  servers.push(server.id);
  ownership.set(owner, servers);
}
let missing = 0;
let mismatches = 0;
for (const [uid, serverIds] of ownership) {
  const ref = db.collection('serverOwnership').doc(uid);
  const saved = await ref.get();
  if (saved.exists) {
    const previous = saved.get('serverIds');
    if (!Array.isArray(previous) || JSON.stringify([...previous].sort()) !== JSON.stringify([...serverIds].sort())) mismatches++;
    continue;
  }
  missing++;
  if (mode === '--apply') await ref.create({ serverIds, changedServer: '' });
}
console.log(JSON.stringify({ accounts: ownership.size, missing, mismatches, mode: mode ?? 'preview' }));
if (mismatches) process.exitCode = 1;
