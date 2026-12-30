// Run with the logs of at least two complete disposable -Develop -Check runs.
// Set COVO_BASELINE, COVO_TRAFFIC_CHECK, COVO_RESUME and COVO_CHAT_OPEN to 1.
import {readFileSync,realpathSync} from 'node:fs';
import assert from 'node:assert/strict';

const scenarios={
 'first-shell':2,'dm-delivery':1,restore:1,'dm-open':1,idle:1,resume:1,
 'dm-withdraw':1,'moderator-delete':1,'channel-withdraw':1,
 'channel-delivery-read':1,'channel-open':7
};
const fields=['elapsedMs','requests','requestBytes','responseBytes','unknown','rowsRead',
 'rowsWritten','statements','gateGet','gateOther','ws','worker'];
const files=process.argv.slice(2).map(file=>realpathSync(file));
assert.ok(files.length>=2&&new Set(files).size===files.length,'provide distinct repeat logs');
const series=new Map(Object.keys(scenarios).map(name=>[name,[]]));
for(const file of files){
 const raw=readFileSync(file);
 const log=raw.toString(raw[0]===255&&raw[1]===254?'utf16le':'utf8');
 assert.match(log,/Script exited successfully \(code 0\)/);
 const records=log.split(/\r?\n/).filter(line=>line.startsWith('desktop baseline '))
  .map(line=>JSON.parse(line.slice('desktop baseline '.length)));
 if(file===files[0]&&records.some(record=>record.scenario==='dm-concurrent')){
  scenarios['dm-concurrent']=1;
  series.set('dm-concurrent',[]);
 }
 for(const [name,count] of Object.entries(scenarios)){
  const samples=records.filter(record=>record.scenario===name);
  assert.equal(samples.length,count,name+' sample count');
  for(const sample of samples){
   for(const key of fields)assert.ok(Number.isSafeInteger(sample[key])&&sample[key]>=0,name+' '+key);
   assert.ok(sample.unknown<=sample.requests);
   series.get(name).push(sample);
  }
 }
}
function range(samples,key){
 const v=samples.map(x=>x[key]).sort((a,b)=>a-b),i=v.length>>1;
 const median=v.length%2?v[i]:(v[i-1]+v[i])/2;
 return v[0]===v.at(-1)?String(median):median+' ('+v[0]+'–'+v.at(-1)+')';
}
console.log('| scenario | n | '+fields.join(' | ')+' |');
console.log('| --- | ---: |'+' ---: |'.repeat(fields.length));
for(const [name,samples] of series){
 console.log('| '+name+' | '+samples.length+' | '+fields.map(key=>range(samples,key)).join(' | ')+' |');
}
