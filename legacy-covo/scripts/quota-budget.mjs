// Planning inputs. Change them to compare daily traffic, then update the budget table.
const KiB = 1024;
const MiB = 1024 * KiB;
const GiB = 1024 * MiB;
const maxMlsMembers = 12;
const retentionDays = 3;
const limits = { worker: 100_000, reads: 50_000, writes: 40_000, updates: 50_000,
  egressGiB: 10, firestoreGiB: 1, kvReads: 100_000, kvWrites: 1000, kvBytes: 1_000_000_000 };
const population = [5, 10, 20, 50, 100, 200];
const typical = { dmEvents: 20, mlsEvents: 6, mlsMembers: 2, activeFraction: 0.25, mlsMinutes: 30,
  reconnects: 2, uploads: 0.2, attachmentMiB: 2, downloadsPerUpload: 1, unsubscribeFraction: 0 };
const busy = { dmEvents: 40, mlsEvents: 12, mlsMembers: maxMlsMembers, activeFraction: 0.75, mlsMinutes: 90,
  reconnects: 4, uploads: 1, attachmentMiB: 8, downloadsPerUpload: 2, unsubscribeFraction: 0.1 };

function estimate(users, profile) {
  const active = Math.ceil(users * profile.activeFraction);
  const groupSize = Math.min(users, profile.mlsMembers);
  const dm = users * profile.dmEvents;
  const mls = users * profile.mlsEvents;
  // Open registration, ordinary channel, legacy device rows. Account restrictions
  // and service settings share a transaction with the existing authorization reads.
  const accountChecks = process.argv.includes('--original-6a') ? 0 : 2;
  const aclDocuments = 3 + accountChecks + 3 * groupSize;
  const recipientFetches = mls * (Math.min(groupSize, active) - 1);
  const reconnects = users * profile.reconnects;
  // Model one long stay plus a new coverage barrier on each reconnect.
  // Pending joins or unavailable observers retain the old cadence.
  const fallback = !accountChecks || process.argv.includes('--fallback');
  const stays = users + reconnects;
  const routineChecks = fallback ? users * profile.mlsMinutes * 4 : stays;
  const observerReads = fallback ? 0 : stays * (groupSize + 2);
  const uploads = Math.ceil(users * profile.uploads);
  const downloads = uploads * profile.downloadsPerUpload;
  const unsubscribe = Math.ceil(users * profile.unsubscribeFraction);
  const requests = mls + recipientFetches + routineChecks + reconnects + uploads + downloads + unsubscribe;
  const units = {
    worker: 2 * requests, // Budget one potential CORS preflight for every API request.
    reads: (mls + recipientFetches) * (aclDocuments + 1) + routineChecks * aclDocuments + observerReads
      + reconnects * (aclDocuments + 2 + 12) + dm * 6 + users * 24 + uploads * (4 + accountChecks) + downloads * (2 + accountChecks),
    writes: dm * 3 + mls * 8,
    updates: dm * 2 + mls + recipientFetches + observerReads,
    kvReads: downloads + unsubscribe * 2,
    kvWrites: uploads + unsubscribe * 2,
    kvBytes: retentionDays * uploads * (profile.attachmentMiB * MiB + 16),
  };
  return { active,
    ...units, egressGiB: 30 * (units.reads + units.updates) * KiB / GiB,
    firestoreGiB: 30 * (dm + mls) * 2 * KiB / GiB,
    attachmentGiB: 30 * (downloads + uploads) * (profile.attachmentMiB * MiB + 16) / GiB,
    mlsActivity: { events: mls, recipientFetches, routineChecks, routineReadUnits: routineChecks * aclDocuments } };
}

const formatNumber = (value) => value.toLocaleString('en-US');

function compareTransports(users, profile, tabsPerUser) {
  const { active, reads, mlsActivity } = estimate(users, profile);
  const { events, recipientFetches, routineChecks, routineReadUnits } = mlsActivity;
  const connections = active * tabsPerUser;
  const sessions = users * (1 + profile.reconnects) * tabsPerUser;
  const deliveries = (events + recipientFetches) * tabsPerUser;
  // Transport estimates only. A signal still requires an authorized fetch from the source.
  const signalBytes = 256;
  const sessionBytes = 4 * KiB + signalBytes;
  const idleBytesPerMinute = 128;
  const publisherResponseBytes = 128;
  const downloadsPerDay = sessions * sessionBytes
    + deliveries * signalBytes + events * publisherResponseBytes
    + users * tabsPerUser * profile.mlsMinutes * idleBytesPerMinute;
  const objectRequests = sessions + events; // One open or publish call, with no managed alarms.
  const activeRooms = Math.ceil(active / profile.mlsMembers);
  const nonHibernatingGBs = activeRooms * 8 * 3600 * 0.128;
  const eventHandlingGBs = objectRequests * 0.05 * 0.128;
  return {
    reads, routineChecks, readsWithoutRoutineChecks: reads - routineReadUnits,
    events, deliveries, connections, sessions, rtdbGBPerMonth: downloadsPerDay * 30 / 1_000_000_000,
    objectRequests, nonHibernatingGBs, eventHandlingGBs,
  };
}

function printTransportComparison() {
  console.log('| 負荷 | 日次利用者 | 利用中タブ/人 | 同時接続 | 接続開始・復帰/日 | 信号書込/日 | 信号配信/日 | RTDBダウンロードGB/月 | DO請求対象リクエスト/日 | DOの処理中GB秒/日 | DOの休止なしGB秒/日 |');
  console.log('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
  const scenarios = [['平常', 20, typical], ['平常', 50, typical], ['集中', 100, busy], ['集中', 200, busy]];
  for (const [name, users, profile] of scenarios) {
    for (const tabs of [1, 2]) {
      const result = compareTransports(users, profile, tabs);
      const { connections, sessions, events, deliveries, rtdbGBPerMonth, objectRequests, eventHandlingGBs, nonHibernatingGBs } = result;
      const columns = [users, tabs, connections, sessions, events, deliveries].map(formatNumber);
      columns.push(rtdbGBPerMonth.toFixed(3), formatNumber(objectRequests), eventHandlingGBs.toFixed(1),
        formatNumber(Math.round(nonHibernatingGBs)));
      console.log('| ' + [name, ...columns].join(' | ') + ' |');
    }
  }
  console.log('\n| 負荷 | 日次利用者 | 待機中の確認/日 | Firestore読取単位/日（現行の認可確認込み） | 待機中の確認を全て省いた読取単位/日（比較用の下限） |');
  console.log('|---|---:|---:|---:|---:|');
  for (const [name, users, profile] of scenarios) {
    const { reads, routineChecks, readsWithoutRoutineChecks } = compareTransports(users, profile, 1);
    console.log('| ' + [name, ...[users, routineChecks, reads, readsWithoutRoutineChecks].map(formatNumber)].join(' | ') + ' |');
  }
}

if (process.argv.includes('--transport-comparison')) {
  printTransportComparison();
  process.exit(0);
}

for (const [name, profile] of Object.entries({ typical, busy })) {
  console.log(`\n${name}`);
  console.log('| 日次利用者 | 同時接続 | Worker回/日 | Firestore読取単位/日 | 書込単位/日 | 更新単位/日 | KV読/日 | KV書/日 | KV保存MB | Firestore転送GiB/月 | 履歴増GiB/月 | 添付転送GiB/月 | 60%以上 |');
  console.log('|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|');
  for (const users of population) {
    const estimateForDay = estimate(users, profile);
    const high = Object.keys(limits).filter((key) => estimateForDay[key] >= limits[key] * 0.6);
    const { active, worker, reads, writes, updates, kvReads, kvWrites, kvBytes, egressGiB, firestoreGiB, attachmentGiB } = estimateForDay;
    const columns = [users, active, worker, reads, writes, updates, kvReads, kvWrites].map(formatNumber);
    columns.push((kvBytes / 1_000_000).toFixed(0), egressGiB.toFixed(2), firestoreGiB.toFixed(2), attachmentGiB.toFixed(2), high.join(', ') || '—');
    console.log('| ' + columns.join(' | ') + ' |');
  }
}

const maximumFileBytes = 25 * MiB;
console.log('\n25 MiB uploads/day at 60% storage:', Math.floor(0.6 * limits.kvBytes / (retentionDays * maximumFileBytes)));
console.log('25 MiB uploads/day at full storage:', Math.floor(limits.kvBytes / (retentionDays * maximumFileBytes)));
