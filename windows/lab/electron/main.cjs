const {app, BrowserWindow, ipcMain, Menu, Tray, Notification} = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const id = 'dev.covo.lab.electron';
const mode = process.argv.includes('--lab-bench') ? 'bench' : process.argv.includes('--lab-check') ? 'check'
  : process.argv.includes('--lab-restart') ? 'restart' : 'manual';
app.setAppUserModelId(id);
app.setPath('userData',path.join(path.dirname(process.execPath),'profile'));
let win, tray, quitting = false, current;
function restore(room) {
  if (!win || win.isDestroyed()) return;
  win.show();
  win.focus();
  if (room === 2) void win.webContents.executeJavaScript('window.openLabRoom(2)');
}
app.on('window-all-closed',()=>{ if(quitting) app.quit() });
app.whenReady().then(async () => {
  win = new BrowserWindow({
    width:920, height:700, useContentSize:true, show:false, autoHideMenuBar:true,
    webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,sandbox:true,nodeIntegration:false}
  });
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  win.webContents.on('will-navigate',e=>e.preventDefault());
  win.on('close',event=>{ if (!quitting) { event.preventDefault(); win.hide() } });
  tray = new Tray(path.join(__dirname,'favicon.ico'));
  tray.setToolTip('Covo Electron Lab');
  tray.on('click',()=>restore());
  tray.setContextMenu(Menu.buildFromTemplate([{label:'テスト終了',click(){ quitting=true; app.quit() }}]));
  ipcMain.handle('lab_notice',()=>{
    current = new Notification({id:'D',groupId:'qa54',title:'Covo Lab',body:'通知の同期テスト D',silent:true});
    current.on('click',()=>restore(2));
    current.show();
  });
  ipcMain.handle('lab_read',()=>current?.close());
  if(mode==='bench') ipcMain.handle('lab_phase',(_,data)=>require('./bench.cjs').step(win,data));
  ipcMain.handleOnce('lab_ready',async (_, {events,tabs}) => {
    const elapsed=Math.round(process.uptime()*1000);
    if(mode==='bench'){require('./bench.cjs').begin(elapsed); return mode}
    if(mode==='manual'){ restore(); return mode }
    const result={events,tabs,rendered_ms:elapsed,win32History:typeof Notification.getHistory==='function'};
    if(mode==='check'){
      // The notification worker must outlive its renderer.
      win.destroy();
      result.rendererClosed=win.isDestroyed();
    }
    try{
      const tool=path.join(__dirname,'covo-history-probe.exe');
      const {stdout}=await promisify(execFile)(tool,[mode],{windowsHide:true,timeout:22000});
      result.history=JSON.parse(stdout);
      if(result.win32History){
        try {
          const records=await Notification.getHistory();
          result.nativeTags=records.filter(r=>r.groupId==='qa54').map(r=>r.id);
        } catch { result.nativeUnsupported=true }
      }
      result.ok=result.history.ok && (mode!=='check'||result.rendererClosed) && events===50 && tabs===9;
    }catch(e){
      result.ok=false;
      result.error=e.code;
    }
    fs.writeFileSync(path.join(app.getPath('temp'),'covo-electron-'+mode+'-'+process.pid+'.json'),JSON.stringify(result));
    app.exit(result.ok?0:1);
  });
  await win.loadFile(path.join(__dirname,'common','index.html'));
}).catch(()=>app.exit(2));
