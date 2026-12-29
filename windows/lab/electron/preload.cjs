const {ipcRenderer, contextBridge} = require('electron');
contextBridge.exposeInMainWorld('desktopLab', {
  invoke(command, data) {
    if (!['lab_ready','lab_notice','lab_read','lab_phase'].includes(command)) throw Error('Invalid lab command');
    return ipcRenderer.invoke(command,data);
  }
});
