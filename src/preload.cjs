const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pet', {
  getSnapshot: () => ipcRenderer.invoke('snapshot'),
  play: name => ipcRenderer.send('play', name),
  menu: () => ipcRenderer.send('menu'),
  panel: () => ipcRenderer.send('panel'),
  refreshQuota: () => ipcRenderer.invoke('quota-refresh'),
  setting: (key, value) => ipcRenderer.send('setting', key, value),
  drag: (phase, point) => ipcRenderer.send('drag', phase, point),
  interactive: value => ipcRenderer.send('interactive', value),
  openRepository: () => ipcRenderer.send('open-repository'),
  resize: height => ipcRenderer.send('resize', height),
  on: (channel, callback) => {
    if (!['snapshot', 'activity', 'quota', 'play', 'cursor', 'settings'].includes(channel)) return;
    ipcRenderer.on(channel, (_event, value) => callback(value));
  },
});
