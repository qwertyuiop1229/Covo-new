const host = window.__TAURI__?.core ?? window.desktopLab;
async function measure() {
  const frames = [];
  for(let i=0;i<40;i++) frames.push(await new Promise(resolve=>requestAnimationFrame(resolve)));
  const dt=frames.slice(1).map((t,i)=>Math.round((t-frames[i])*100)/100).sort((a,b)=>a-b);
  await host.invoke('lab_phase',{step:'frames',value:dt[Math.floor(dt.length*0.95)]});
}
if(host) void measure();
