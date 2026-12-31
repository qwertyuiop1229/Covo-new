import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {dirname,resolve} from "node:path";

const origin="https://covo-talk.web.app";
const worker="https://covo-next-chat.astro-fray-server.workers.dev";
const bundle=await readFile(new URL("../chat-lab/private.generated.txt",import.meta.url));
const expected=createHash("sha256").update(bundle).digest("hex");
const uiBytes=await readFile(new URL("../chat-lab/ui.generated.json",import.meta.url));
const ui=createHash("sha256").update(uiBytes).digest("hex");
const packages=JSON.parse(uiBytes);
const args=process.argv.slice(2);
const config=args.includes("--hosting")?args[args.indexOf("--hosting")+1]:undefined;
if(args.includes("--hosting"))assert.ok(config,"Pass the exact Firebase Hosting configuration file after --hosting");
const publicDir=config?resolve(dirname(resolve(config)),JSON.parse(await readFile(config,"utf8")).hosting.public):
 new URL("../site/",import.meta.url);
for(const file of ["index.html","admission.html"]){
 let html;
 if(args.includes("--live")){
  const path=file==="index.html"?"/":"/"+file;
  const page=await fetch(new URL(path,origin),{cache:"no-store",signal:AbortSignal.timeout(12000)});
  assert.equal(page.status,200,file);
  html=await page.text();
 }else html=await readFile(config?resolve(publicDir,file):new URL(file,publicDir),"utf8");
 for(const role of ["workspace","operator"]){
  const revision=html.match(new RegExp('name="covo-'+role+'-release" content="([a-f0-9]{64})"'))?.[1];
  assert.equal(revision,packages[role].revision,file+" has a different "+role+" build from the Worker release");
 }
}
if(args.includes("--local")){
 console.log("Hosting UI revisions match the local Worker build");
 process.exit(0);
}
// A newly deployed Worker may briefly return the previous release at the edge.
const waits=args.includes("--after-deploy")?[2000,4000,8000,16000,30000]:[];
for(let attempt=0;;attempt++){
 const response=await fetch(worker+"/release",{headers:{Origin:origin},cache:"no-store",signal:AbortSignal.timeout(12000)});
 assert.equal(response.status,200,"Chat release endpoint");
 const current=await response.json();
 if(attempt<waits.length && [current?.chat,current?.ui].every(hash=>typeof hash==="string"&&/^[a-f0-9]{64}$/.test(hash)) &&
    (current.chat!==expected||current.ui!==ui)){
  console.log("Waiting for Worker release propagation",waits[attempt],"ms");
  await new Promise(resolve=>setTimeout(resolve,waits[attempt]));
  continue;
 }
 assert.deepEqual(current,{chat:expected,ui},"The Worker is serving a different chat or UI build");
 break;
}
for(const request of [{op:'linkCard',url:'https://example.invalid/'},{op:'app'},{op:'app',ui:true},{op:'control',cmd:'console'},{op:'channel',cmd:'history'},{op:'guild',cmd:'roleSave'},{op:'profileNote',data:{peer:'release-check'}},{op:'profileNote',data:{peer:'release-check',body:'release-check',revision:0}}]){
 const unsigned=await fetch(worker+"/direct",{method:"POST",headers:{Origin:origin},body:JSON.stringify(request),signal:AbortSignal.timeout(12000)});
 assert.equal(unsigned.status,403,"The protected bundle requires an authorized session");
}
const unsignedStartup=await fetch(worker+"/startup",{method:"POST",headers:{Origin:origin},body:"{}",signal:AbortSignal.timeout(12000)});
assert.equal(unsignedStartup.status,403,"The alternate startup also requires an authorized session");
assert.equal(unsignedStartup.headers.get("access-control-allow-origin"),origin);
assert.match(unsignedStartup.headers.get("cache-control")??"",/no-store/);
console.log("Protected transport and UI builds match",expected,ui);
