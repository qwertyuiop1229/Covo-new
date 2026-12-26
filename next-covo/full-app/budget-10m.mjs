import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const read=p=>readFileSync('results/'+p,'utf8').split(/\r?\n/);
const input=read('10mtraffic.jsonl').filter(Boolean).map(s=>JSON.parse(s));
function model(file){return read(file).filter(x=>x.startsWith('180 model ')).map(x=>JSON.parse(x.slice(10)))}
const last=model('10lbig2.log'),next=model('10mbig1.log');
assert.equal(input.length,24);
assert.equal(next.length,6);
const table=['# 40M-10M　1部屋・180端末の負荷推計','','1時間7200投稿、初期準備と1回の再接続。D1のローカル計測と仮想時間。実請求値ではない。署名済み主端末証明書と有効な承認者1人を仮定。送信端末は30アカウントで順番に交代。既読は1アカウントが代表して送る。通常の既読更新は60秒から混雑時120秒に変更。終了時に全30人分の追加既読を計上。旧版と混在する場合は旧版の送信数を別途加算。','','|送信端末数|入力秒|遅延ms|旧入力通知|新入力通知|10L読み取り|10M読み取り|交代不成立|D1読取※|D1書込※|','|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|'];
for(const {senders,delay,latency,prior,count} of input){
 const a=last.find(x=>x.senders===senders),b=next.find(x=>x.senders===senders);
 const tail=30*4;
 const values=[senders,delay/1000,latency,prior,count,a.firestore+3*prior,b.firestore+3*count+tail,b.fallback+3*count+tail,b.d1+30*(b.seenReads+30),b.written+30];
 assert.ok(values[6]<values[5]);
 table.push('|'+values.join('|')+'|');
 console.log(values.slice(0,8).join(' '));
}
table.push('','※ D1は入力通知の追加SQLを除く。入力を他の操作に同梱できた場合の割引は含めていない。入力者の名前が解決でき、入力通知を受信できた場合の試算。180台の実接続や1時間の実時間試験ではない。交代不成立は端末の再取得増だけで、複数端末の既読同時送信が続く場合はさらに増える。追加の端末交換、他の部屋、添付、再接続、承認者が複数の場合などは別。');
writeFileSync('budget-10m.md',table.join('\n')+'\n');
