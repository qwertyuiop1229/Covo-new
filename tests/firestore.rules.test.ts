import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const rulesText = fs.readFileSync(path.resolve(process.cwd(), 'config/firebase/compat/firestore.rules'), 'utf8');
const blueprint = JSON.parse(
  fs.readFileSync(path.resolve(process.cwd(), 'config/firebase/firebase-blueprint.json'), 'utf8'),
) as {
  entities: Record<string, unknown>;
  firestore: Record<string, unknown>;
};

test('firestore.rules enforces default deny, email_verified, and PII split', () => {
  assert.match(rulesText, /rules_version = '2';/);
  assert.match(rulesText, /match \/\{document=\*\*\} \{\s*allow read, write: if false;/);
  assert.ok(rulesText.includes("request.auth.token.get('email_verified',false) == true"));
  assert.ok(rulesText.includes("registrationAdmissions/$(request.auth.uid)).data.get('passwordAddress','') == request.auth.token.email.lower()"));
  assert.match(rulesText, /match \/users_private\/\{userId\}/);
  assert.match(rulesText, /allow get: if isOwner\(userId\)/);
  assert.match(rulesText, /match \/invites\/\{code\}[\s\S]*allow list: if false;/);
});

test('firestore.rules enforces validation helpers on all updates and covers every blueprint path', () => {
  const firestorePaths = Object.keys(blueprint.firestore);
  assert.ok(firestorePaths.length >= 13);

  for (const colPath of firestorePaths) {
    const segments = colPath.split('/').filter(Boolean);
    const leafCol = segments[segments.length - 2];
    assert.ok(
      rulesText.includes(`match /${leafCol}/`),
      `Missing match block for collection ${leafCol} (${colPath})`,
    );
  }

  // Every allow update must invoke a validation blueprint helper
  const updateBlocks = rulesText.match(/allow update:[\s\S]*?;/g) ?? [];
  assert.ok(updateBlocks.length >= 10);
  for (const block of updateBlocks.filter((rule) => rule !== 'allow update: if false;')) {
    assert.match(block, /isValid[A-Za-z]+\(/, `Update block missing isValid helper: ${block}`);
    assert.match(block, /affectedKeys\(\)\.hasOnly\(/, `Update block missing affectedKeys().hasOnly: ${block}`);
  }
});

test('firestore.rules enforces RBAC role permissions, friendships, blocks, nicknames, and server events', () => {
  assert.match(rulesText, /match \/roles\/\{roleId\}/);
  assert.match(rulesText, /match \/events\/\{eventId\}/);
  assert.match(rulesText, /match \/friendships\/\{pairId\}/);
  assert.match(rulesText, /match \/blocked\/\{targetUid\}/);
  assert.match(rulesText, /function isValidPermissionsMap\(/);
  assert.match(rulesText, /function hasServerPerm\(/);
  assert.match(rulesText, /match \/bans\/\{uid\}/);
  assert.match(rulesText, /hasServerPerm\(serverId, 'manageChannels'\)/);
  assert.match(rulesText, /hasServerPerm\(serverId, 'manageMessages'\)/);
  assert.match(rulesText, /hasServerPerm\(serverId, 'kickMembers'\)/);
  assert.match(rulesText, /perms\.sendMessages is bool/);
  assert.match(rulesText, /hasServerPerm\(incoming\(\)\.serverId, 'createInvites'\)/);
  assert.match(rulesText, /incoming\(\)\.permissions\.administrator == false/);
  assert.match(rulesText, /affectedKeys\(\)\.hasOnly\(\['nickname'\]\)/);
  assert.match(rulesText, /request\.auth\.uid == existing\(\)\.recipientId/);
});

