async function runBench(host) {
  const phase = (step,value=0) => host.invoke('lab_phase',{step,value});
  const settle = () => new Promise(resolve=>setTimeout(resolve,2400));
  tabs.firstChild.click();
  await phase('single');
  await settle();
  tabs.lastChild.click();
  await phase('nine');
  await settle();
  await phase('overlay');
  await settle();
  await phase('interact');
  await phase('tray');
  await settle();
  const begin=performance.now();
  await phase('wake');
  await Promise.race([new Promise(resolve => requestAnimationFrame(()=>requestAnimationFrame(resolve))),
    new Promise(resolve=>setTimeout(resolve,2500))]);
  await phase('finish',performance.now()-begin);
}
