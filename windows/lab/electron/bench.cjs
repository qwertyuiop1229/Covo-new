const {app,screen, BrowserWindow}=require('electron');
const path=require('node:path');
const fs=require('node:fs');
const stats={};
let preview;
exports.begin=ms=>{ stats.internalMs=ms };
exports.step=async (win,{step,value})=>{
  switch(step){
    case 'overlay':
      preview=new BrowserWindow({width:320,height:150,show:false,transparent:true,frame:false,
        alwaysOnTop:true,skipTaskbar:true,focusable:false,
        webPreferences:{preload:path.join(__dirname,'preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}});
      preview.setIgnoreMouseEvents(true);
      await preview.loadFile(path.join(__dirname,'common','overlay.html'));
      preview.showInactive();
      stats.passive=!preview.isFocused();
      stats.top=preview.isAlwaysOnTop();
      stats.displays=screen.getAllDisplays().length;
      break;
    case 'frames':
      stats.p95FrameMs=value;
      return;
    case 'interact':
      preview.hide();
      preview.setFocusable(true);
      preview.setIgnoreMouseEvents(false);
      preview.setIgnoreMouseEvents(true);
      preview.setFocusable(false);
      preview.destroy();
      stats.toggled=true;
      break;
    case 'tray': win.hide(); break;
    case 'wake':
      win.setIgnoreMouseEvents(true);
      win.showInactive();
      break;
    case 'finish':
      stats.wakeMs=value;
      stats.ok=stats.passive && stats.top && stats.toggled && Number.isFinite(stats.p95FrameMs);
      break;
  }
  stats.stage=step;
  fs.writeFileSync(path.join(app.getPath('temp'),'covo-electron-bench-'+process.pid+'.json'),JSON.stringify(stats));
  if(step==='finish') app.exit(stats.ok?0:1);
};
