import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const logs=process.argv.slice(2);
assert.equal(logs.length,2,'pass the Tauri and Electron bench logs');
function stats(file) {
  const lines=readFileSync(file,'utf8').replace(/^\uFEFF/,'').trim().split(/\r?\n/);
  const records=lines.filter(line=>!/^\d+$/.test(line)).map(line=>JSON.parse(line));
  assert.equal(records.length,6,'need three samples, each containing both the process and app results');
  return [0,2,4].map(i=>{
    const {firstReportMs,privateMiB}=records[i];
    const {p95FrameMs,wakeMs,ok,passive,top,toggled,stage}=records[i+1];
    assert.ok(ok && passive && top && toggled && stage==='finish' && wakeMs<2500);
    const sample={firstReportMs,p95FrameMs,wakeMs};
    for (const key of ['single','nine','overlay','tray']) sample[key]=privateMiB[key];
    assert.ok(Object.values(sample).every(v=>Number.isFinite(v)&&v>0));
    return sample;
  });
}
const groups=logs.map(stats);
console.log('| 指標 | Tauri | Electron |');
console.log('| --- | ---: | ---: |');
for(const key of Object.keys(groups[0][0])){
  const entries=groups.map(runs=>{
    const [lo,md,hi]=runs.map(row=>row[key]).sort((a,b)=>a-b).map(n=>+n.toFixed(1));
    return md+' ('+lo+'–'+hi+')';
  });
  console.log('| '+key+' | '+entries.join(' | ')+' |');
}
