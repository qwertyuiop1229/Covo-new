# Covo 旧版のルール仕様（移行時の参照用）

Covo 2.0 の現行設計と検証対象は [Phase 0 実装設計](docs/security-phase-0.md) を参照してください。旧仕様では Firestore と RTDB に平文投稿を許可していました。Phase 0 では Firestore の新規本文・編集を拒否し、RTDB を停止します。

## 1. Data Invariants
1. **PII Isolation**: User email addresses, private preferences, and block lists (`/users_private/{userId}/blocked`) reside solely under `/users_private/{userId}` and are readable/writable only by `request.auth.uid == userId`. `/users_public/{userId}` never contains PII.
2. **Verified Identity**: Require a signed-in user and verified email or an explicit manual admission bound to the UID and lowercased primary address. Manual admission requires a separate identity check by a registration administrator. Never set Firebase email_verified on that basis. Existing access checks still apply.
3. **Server Master Gate**: Access to any `/servers/{serverId}/channels/**`, `/servers/{serverId}/events/**`, `/servers/{serverId}/messages/**`, or `/servers/{serverId}/reactions/**` document strictly requires `exists(/databases/$(database)/documents/servers/$(serverId)/members/$(request.auth.uid))`.
4. **Immutable Authorship & Temporal Integrity**: `authorId`, `ownerId`, `createdBy`, `uid`, `requesterId`, `recipientId`, and `createdAt` cannot be forged on create (`== request.auth.uid`, `== request.time`) and cannot be changed on update.
5. **Strict Key Allowlists & Size Bounds**: Every create validates exact required and allowed keys (`keys().hasAll(...) && keys().hasOnly(...)`). Every update uses `affectedKeys().hasOnly(...)` combined with entity validation. Every string enforces `.size() <= MAX`.
6. **No Invite Enumeration & No Blanket Reads**: `/invites` denies `list` completely (`get` only by exact code). `/dmThreads`, `/friendships`, and `/users_private/{uid}/joinedServers` enforce `request.auth.uid` participation/ownership on `list`.
7. **Atomic Server Creation & Joining**: Server creation enforces `ownerId == request.auth.uid`; joining a server updates `joinedServers/{serverId}` and `servers/{serverId}/members/{uid}` atomically.
8. **Deterministic Pairwise Isolation**: `/friendships/{pairId}` enforces sorted `users[0] < users[1]`, `pairId == users[0] + '__' + users[1]`, requester-only pending creation, and recipient-only `pending -> accepted` transition.
9. **Member Nickname Self-Update Safety**: Members updating their own `nickname` on `/servers/{serverId}/members/{uid}` can mutate only `['nickname']` and cannot alter `role`, `roleIds`, or `permissions`.
10. **RTDB Mirror Parity (`database.rules.json`)**: When Firebase Realtime Database is active, `roomAccess/servers/{serverId}/{uid}` blocks self-escalation (`isOwner`, `isManager`, `canManageMessages` cannot be self-granted), DM rooms enforce deterministic `threadId` participant checks, and messages/reactions/typing enforce author ownership and length limits.

## 2. Adversarial Payloads
1. **PII Read by Non-Owner**: User B attempts `get(/users_private/userA)` or `/users_private/userA/blocked/userC` -> `PERMISSION_DENIED`.
2. **Unverified Email Write**: User with `email_verified: false` and no matching manual admission attempts to create a server, friendship, or send a message -> `PERMISSION_DENIED`.
3. **Shadow Field Injection on Public Profile**: User A creates `/users_public/userA` with extra `{ isAdmin: true }` -> `PERMISSION_DENIED`.
4. **UID Spoofing on Message Create**: User A posts message in server channel with `{ authorId: "userB" }` -> `PERMISSION_DENIED`.
5. **Client Timestamp Forgery**: User A posts message with `{ createdAt: "2020-01-01T00:00:00Z" }` instead of `request.time` -> `PERMISSION_DENIED`.
6. **Non-Member Channel / Event Read / Write**: User C (not in `/servers/srv1/members`) attempts to `list` or `create` messages or events in `/servers/srv1/...` -> `PERMISSION_DENIED`.
7. **Author Edit Impersonation**: User B (member of `srv1`) attempts to edit User A's message `content` -> `PERMISSION_DENIED`.
8. **Invite Scraping (`list`)**: Authenticated user queries `collection('invites')` -> `PERMISSION_DENIED`.
9. **Path ID Poisoning**: User attempts write with `messageId` of 2,000 characters -> `PERMISSION_DENIED`.
10. **DM Participant Hijack**: User A updates `/dmThreads/userA__userB` adding `userC` to `participantIds` -> `PERMISSION_DENIED`.
11. **DM Eavesdropping**: User C attempts to read `/dmThreads/userA__userB/messages/msg1` -> `PERMISSION_DENIED`.
12. **Self-Promoted Owner Role**: User B joins server `srv1` writing `/servers/srv1/members/userB` with `{ role: "owner" }` -> `PERMISSION_DENIED`.
13. **Self-Granted Admin/Role Permissions on Join or Nickname Update**: User B joins server `srv1` with `permissions.administrator: true` or updates `roleIds` alongside `nickname` -> `PERMISSION_DENIED`.
14. **Privilege Escalation by Non-Owner Admin**: Non-owner with `manageRoles` attempts to create/edit a role with `permissions.administrator: true` or modify the owner's member record -> `PERMISSION_DENIED`.
15. **Unauthorized Message Deletion / Channel Edit / Event Creation / Kick**: Regular member without `manageMessages` / `manageChannels` / `kickMembers` attempts those operations -> `PERMISSION_DENIED`.
16. **Restricted Sending**: Member without `sendMessages` permission attempts to post a message in a server channel -> `PERMISSION_DENIED`.
17. **Friendship Request Spoofing / Self-Accept**: User A sends a friendship request claiming `status: "accepted"` or User A tries to accept their own outgoing request -> `PERMISSION_DENIED`.
18. **Event RSVP Tampering**: Member tries to add or remove another user's UID from `servers/{serverId}/events/{eventId}.rsvpIds` -> `PERMISSION_DENIED`.
