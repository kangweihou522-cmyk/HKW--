const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, listener) {
  const callback = (_event, value) => listener(value);
  ipcRenderer.on(channel, callback);
  return () => ipcRenderer.removeListener(channel, callback);
}

contextBridge.exposeInMainWorld('zhiye', {
  invoke: (method, data) => ipcRenderer.invoke('zhiye:request', method, data),
  onAiDelta: listener => subscribe('zhiye:ai-delta', listener),
  onClose: listener => subscribe('zhiye:close-request', listener),
  finishClose: saved => ipcRenderer.send('zhiye:close-result', saved),
});
