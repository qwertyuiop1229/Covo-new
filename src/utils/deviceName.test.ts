import assert from 'node:assert/strict';
import test from 'node:test';
import {suggestedDeviceName,registrationDeviceName,sameDeviceName,deviceNameLimit} from '../../admission/device-name';

const row=(deviceName:string,deviceId='first')=>({keys:{deviceId},deviceName});

test('desktop app, web browsers and touch platforms have distinct suggestions',()=>{
 const chrome='Windows NT 10.0 Chrome/123 Safari/537';
 assert.equal(suggestedDeviceName(chrome,'Win32',0,true),'Covo Windows App');
 assert.equal(suggestedDeviceName(chrome,'Win32',0,false),'Windows Web · Chrome');
 assert.equal(suggestedDeviceName(chrome+' Edg/123','Win32',0,false),'Windows Web · Edge');
 assert.equal(suggestedDeviceName('Macintosh Safari/605','MacIntel',5,false),'iPad Web · Safari');
 assert.equal(suggestedDeviceName('Android Mobile Firefox/128','Linux',1,false),'Android スマートフォン Web · Firefox');
});

test('beta names use the desktop channel, keep user choices and distinguish duplicate PCs',()=>{
 const agent='Windows NT 10.0 Chrome/123 Safari/537';
 const host=globalThis as {__COVO_DESKTOP__?:{betaVersion?:string}};
 const previous=host.__COVO_DESKTOP__;
 try{
  host.__COVO_DESKTOP__={betaVersion:'0.1.11'};
  const beta=suggestedDeviceName(agent,'Win32',0);
  assert.equal(beta,'Covo Windows App（ベータ）');
  assert.equal(registrationDeviceName(beta,'new',[row(beta)]),beta+' (2)');
  assert.equal(registrationDeviceName('自宅PC','new',[row(beta)]),'自宅PC');
  assert.equal(suggestedDeviceName(agent,'Win32',0,false),'Windows Web · Chrome');
  host.__COVO_DESKTOP__={betaVersion:''};
  assert.equal(suggestedDeviceName(agent,'Win32',0),'Covo Windows App');
 }finally{
  if(previous)host.__COVO_DESKTOP__=previous;else delete host.__COVO_DESKTOP__;
 }
});

test('registration handles equivalent names, occupied suffixes and blank input',()=>{
 const rows=[row('ＣＯＶＯ  Windows App'),row('Covo Windows App (2)','second')];
 assert.equal(registrationDeviceName('Covo Windows App','third',rows),'Covo Windows App (3)');
 assert.equal(registrationDeviceName('','new123456',[row('登録端末（123456）')]),'登録端末（123456） (2)');
 const long='あ'.repeat(deviceNameLimit);
 const result=registrationDeviceName(long,'next',[row(long)]);
 assert.equal(result.length,deviceNameLimit);
 assert.ok(result.endsWith(' (2)'));
 const active:ReturnType<typeof row>[]=[];
 for(let i=0;i<6;i++){
  const name=registrationDeviceName('Windows Web · Chrome',String(i),active);
  assert.ok(!active.some(other=>sameDeviceName(other.deviceName,name)));
  active.push(row(name,String(i)));
 }
});
