const { app, BrowserWindow, ipcMain, Menu, Tray, nativeImage, screen, shell, dialog } = require('electron');
const { existsSync, readFileSync, writeFileSync, mkdirSync, mkdtempSync, renameSync } = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { stat } = require('node:fs/promises');
const run = promisify(execFile);
const { clampPetPosition } = require('./position.cjs');
const { mergeCachedQuota } = require('./magpie.cjs');

const smoke = process.argv.includes('--smoke-test');
app.setName('蓝色大肥鱼');
app.setPath('userData', smoke ? mkdtempSync(path.join(app.getPath('temp'), 'dafeiyu-smoke-')) :
  path.join(app.getPath('appData'), 'BlueDaFeiYu-Codex'));
if (process.platform === 'win32') app.setAppUserModelId('local.blue-dafeiyu.codex');
const appIcon = path.join(__dirname, '../assets/tray-icon.png');
const qaDirectory = process.env.DAFEIYU_QA_DIR || path.join(app.getPath('userData'), 'qa');
const catalog = JSON.parse(readFileSync(path.join(__dirname, '../assets/catalog.json'), 'utf8'));
const defaults = { size: 460, active: true, paused: false, locked: false, followTasks: true,
  showProgress: false, showBulbs: true, showQuotas: true, hiddenQuotas: {}, x: null, y: null };
let settings = { ...defaults };
let petWindow;
let panelWindow;
let tray;
let reader;
let quota = { ok: false, windows: [], error: '正在读取订阅额度…', observedAt: null };
let cachedQuota = null;
let activity = { state: 'unknown', label: '正在读取任务状态', available: false, activeCount: 0 };
let dshBalance = '';
let nextBalanceCheck = 0;
let balancePending = false;
async function refreshDshBalance() {
  if (process.platform !== 'darwin' || !settings.showQuotas || !settings.showBulbs ||
      !activity.activeSources?.some(row => row.source === 'DSH') ||
      balancePending || Date.now() < nextBalanceCheck) return;
  balancePending = true;
  try {
    const {stdout} = await run('/usr/bin/ruby', [path.join(__dirname,'dsh-balance.rb')], {timeout:14000});
    dshBalance = JSON.parse(stdout).join(' · ');
  } catch {
    dshBalance = '';
  } finally {
    nextBalanceCheck = Date.now() + 60000;
    balancePending = false;
  }
}
let quotaQuery;
let lastQuotaAttempt = 0;
let dragState;
let lastInteractive = false;
let contentHeight = null;
const timers = [];
const settingsPath = () => path.join(app.getPath('userData'), 'settings.json');
const send = (channel, payload) => {
  for (const window of [petWindow, panelWindow]) if (window && !window.isDestroyed()) window.webContents.send(channel, payload);
};
const snapshot = () => ({ catalog, settings, activity, quota });

let attaching = false;
async function attachFiles(paths) {
  if (process.platform !== 'darwin' || !Array.isArray(paths) || !paths.length) return;
  if (attaching) return dialog.showErrorBox('蓝色大肥鱼', '正在递送上一批文件，请稍后重试。');
  attaching = true;
  try {
    for (const file of paths) {
      if (typeof file !== 'string' || !path.isAbsolute(file) || !(await stat(file)).isFile())
        throw new Error('请拖入本机文件。');
    }
    if (paths.some(file => /\.(html?|xhtml|xht)$/i.test(file)))
      throw new Error('此版本 Codex 会把网页文件打开为预览。请拖入其他类型的文件来创建附件对话。');
    await run('/usr/bin/open', ['-b', 'com.openai.codex', ...paths], {timeout:15000});
  } catch (error) {
    dialog.showErrorBox('大肥鱼还没递出文件', error.stderr?.trim() || error.message);
  } finally {
    attaching = false;
  }
}

function saveSettings() {
  mkdirSync(app.getPath('userData'), { recursive: true });
  const temporary = settingsPath() + '.tmp';
  writeFileSync(temporary, JSON.stringify(settings, null, 2));
  renameSync(temporary, settingsPath());
}

function windowSize() {
  const base = Math.round(settings.size * 9 / 16) + 112;
  return { width: settings.size, height: Number.isInteger(contentHeight) ? Math.min(Math.max(contentHeight, base - 40), base + 200) : base };
}

function clampPosition(position, display) {
  const dimensions = windowSize();
  display ??= screen.getDisplayNearestPoint({ x: Math.round(position.x + dimensions.width / 2), y: Math.round(position.y + dimensions.height / 2) });
  return clampPetPosition(position, display.workArea, dimensions);
}

function recenter() {
  dragState = null;
  const area = screen.getPrimaryDisplay().workArea;
  const dimensions = windowSize();
  petWindow.setPosition(Math.round(area.x + (area.width - dimensions.width) / 2), Math.round(area.y + (area.height - dimensions.height) / 2));
  persistPosition();
  showPet();
}

function persistPosition() {
  if (!petWindow || petWindow.isDestroyed()) return;
  [settings.x, settings.y] = petWindow.getPosition();
  saveSettings();
}

function guardWindow(window) {
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
}

function showPet() {
  petWindow.showInactive();
  send('settings', settings);
  updateTray();
}

function showPanel() {
  if (panelWindow && !panelWindow.isDestroyed()) { panelWindow.show(); panelWindow.focus(); return; }
  panelWindow = new BrowserWindow({ width: 460, height: 680, minWidth: 400, minHeight: 540,
    title: '蓝色大肥鱼 · 陪伴面板', backgroundColor: '#f5f8ff', show: false, icon: appIcon,
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
  guardWindow(panelWindow);
  panelWindow.loadFile(path.join(__dirname, 'panel.html'));
  panelWindow.once('ready-to-show', () => panelWindow.show());
  panelWindow.on('closed', () => { panelWindow = null; });
}

function play(name) {
  if (!catalog.names.includes(name)) return;
  showPet();
  petWindow.webContents.send('play', name);
}

function changeSetting(key, value) {
  if (['active', 'paused', 'locked', 'followTasks', 'showBulbs', 'showQuotas', 'showProgress'].includes(key) && typeof value === 'boolean') settings[key] = value;
  else if (key === 'size' && [360, 460, 560].includes(value)) settings.size = value;
  else if (key === 'hiddenQuotas' && value && typeof value === 'object' && !Array.isArray(value)) {
    settings.hiddenQuotas = Object.fromEntries(Object.entries(value)
      .filter(([id, hidden]) => typeof id === 'string' && id.length <= 240 && hidden === true)
      .slice(0, 500));
  }
  else return;
  dragState = null;
  const position = clampPosition({ x: petWindow.getBounds().x, y: petWindow.getBounds().y });
  petWindow.setBounds({ ...position, ...windowSize() });
  saveSettings();
  send('settings', settings);
  updateTray();
}

function menuItems() {
  return [
    { label: '蓝色大肥鱼 · 任务伴侣', enabled: false },
    { label: activity.label, enabled: false },
    { type: 'separator' },
    { label: '点播全部动作', submenu: catalog.categories.map(category => ({ label: category.id,
      submenu: category.actions.map(name => ({ label: name, click: () => play(name) })) })) },
    { type: 'separator' },
    { label: '额度与设置…', click: showPanel },
    { label: '跟随任务动作', type: 'checkbox', checked: settings.followTasks, click: item => changeSetting('followTasks', item.checked) },
    { label: '显示 Codex 进度气泡', type: 'checkbox', checked: settings.showProgress, click: item => changeSetting('showProgress', item.checked) },
    { label: '显示任务状态图标', type: 'checkbox', checked: settings.showBulbs, click: item => changeSetting('showBulbs', item.checked) },
    { label: '显示账号额度', type: 'checkbox', checked: settings.showQuotas, click: item => changeSetting('showQuotas', item.checked) },
    { label: '随机玩耍', type: 'checkbox', checked: settings.active, click: item => changeSetting('active', item.checked) },
    { label: '暂停动画', type: 'checkbox', checked: settings.paused, click: item => changeSetting('paused', item.checked) },
    { label: '锁定位置', type: 'checkbox', checked: settings.locked, click: item => changeSetting('locked', item.checked) },
    { label: '回到屏幕内', click: recenter },
    { label: '大小', submenu: [[360, '小'], [460, '中'], [560, '大']].map(([size, label]) => ({ label, type: 'radio',
      checked: settings.size === size, click: () => changeSetting('size', size) })) },
    { label: petWindow?.isVisible() ? '隐藏桌宠' : '显示桌宠', click: () => {
      if (petWindow.isVisible()) { petWindow.hide(); petWindow.webContents.send('settings', { ...settings, paused: true }); }
      else showPet();
      updateTray();
    } },
    { type: 'separator' },
    { label: '退出蓝色大肥鱼', click: () => app.quit() },
  ];
}

function updateTray() { tray?.setContextMenu(Menu.buildFromTemplate(menuItems())); }

async function refreshQuota(force = false) {
  if (quotaQuery) return quotaQuery;
  if (!force && Date.now() - lastQuotaAttempt < 30000) return quota;
  lastQuotaAttempt = Date.now();
  const { readQuota } = await import('./agent-events.mjs');
  quotaQuery = readQuota(force).then(result => {
    quota = result.ok ? result : mergeCachedQuota(cachedQuota, result);
    if (quota.ok) cachedQuota = quota;
    send('quota', quota);
    return quota;
  }).finally(() => { quotaQuery = null; });
  return quotaQuery;
}

function moveTick(point) {
  if (!dragState || !petWindow || petWindow.isDestroyed()) return;
  const cursor = point || screen.getCursorScreenPoint();
  const next = clampPosition({ x: cursor.x - dragState.x, y: cursor.y - dragState.y }, screen.getDisplayNearestPoint(cursor));
  const bounds = petWindow.getBounds();
  if (next.x !== bounds.x || next.y !== bounds.y) petWindow.setPosition(next.x, next.y);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (petWindow) showPet(); });
  app.on('activate', () => { if (petWindow && !petWindow.isDestroyed() && !petWindow.isVisible()) showPet(); });
  app.whenReady().then(async () => {
    if (process.platform === 'darwin') app.setActivationPolicy('accessory');
    if (process.platform === 'win32') Menu.setApplicationMenu(null);
    try {
      const saved = JSON.parse(readFileSync(settingsPath(), 'utf8'));
      for (const key of ['active', 'paused', 'locked', 'followTasks', 'showBulbs', 'showQuotas', 'showProgress']) if (typeof saved[key] === 'boolean') settings[key] = saved[key];
      if (saved.hiddenQuotas && typeof saved.hiddenQuotas === 'object' && !Array.isArray(saved.hiddenQuotas)) {
        settings.hiddenQuotas = Object.fromEntries(Object.entries(saved.hiddenQuotas)
          .filter(([id, hidden]) => typeof id === 'string' && id.length <= 240 && hidden === true)
          .slice(0, 500));
      }
      if ([360, 460, 560].includes(saved.size)) settings.size = saved.size;
      if (Number.isFinite(saved.x) && Number.isFinite(saved.y)) { settings.x = saved.x; settings.y = saved.y; }
    } catch {}
    if (!smoke) saveSettings();
    const area = screen.getPrimaryDisplay().workArea;
    const position = clampPosition({ x: settings.x ?? area.x + area.width - settings.size - 20, y: settings.y ?? area.y + area.height - windowSize().height - 12 });
    petWindow = new BrowserWindow({ ...windowSize(), ...position, title: '蓝色大肥鱼', frame: false, transparent: true,
      resizable: false, hasShadow: false, alwaysOnTop: true, skipTaskbar: true, acceptFirstMouse: true,
      show: false, backgroundColor: '#00000000',
      webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: true } });
    guardWindow(petWindow);
    petWindow.setAlwaysOnTop(true, 'floating');
    if (process.platform === 'darwin') petWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: false, skipTransformProcessType: true });
    petWindow.setIgnoreMouseEvents(true, { forward: true });
    petWindow.loadFile(path.join(__dirname, 'pet.html'));
    petWindow.once('ready-to-show', showPet);
    petWindow.on('closed', () => app.quit());
    tray = new Tray(process.platform === 'darwin' ? nativeImage.createEmpty() :
      nativeImage.createFromPath(appIcon).resize({ width: 32, height: 32 }));
    if (process.platform === 'darwin') tray.setTitle('🐋');
    else tray.on('click', showPanel);
    tray.setToolTip('蓝色大肥鱼 · 任务伴侣');
    updateTray();
    const trusted = event => [petWindow, panelWindow].some(window => window && !window.isDestroyed() && event.sender === window.webContents);
    ipcMain.handle('open-waiting-chat', async (event, id) => {
      if (event.sender !== petWindow.webContents || typeof id !== 'string') return;
      const waiting = activity.activeSources?.find(row => row.source === 'Codex' && row.state === 'waiting');
      if (waiting?.threadId !== id) return;
      try { await shell.openExternal('codex://threads/' + encodeURIComponent(id)); }
      catch { dialog.showErrorBox('大肥鱼', '未能打开这条 Codex 对话。'); }
    });
    ipcMain.handle('attach-files', (event, paths) => {
      if (event.sender === petWindow.webContents) return attachFiles(paths);
    });
    ipcMain.handle('snapshot', event => trusted(event) ? snapshot() : null);
    ipcMain.handle('quota-refresh', event => trusted(event) ? refreshQuota(true) : null);
    ipcMain.on('panel', event => { if (trusted(event)) showPanel(); });
    let contextMenuOpened = false;
    ipcMain.on('menu', event => {
      if (!trusted(event)) return;
      const menu = Menu.buildFromTemplate(menuItems());
      if (smoke) menu.once('menu-will-show', () => { contextMenuOpened = true; setTimeout(() => menu.closePopup(petWindow), 100); });
      menu.popup({ window: petWindow });
    });
    ipcMain.on('play', (event, name) => { if (trusted(event)) play(name); });
    ipcMain.on('setting', (event, key, value) => { if (trusted(event)) changeSetting(key, value); });
    ipcMain.on('open-repository', event => { if (trusted(event)) shell.openExternal('https://github.com/wolfvoid/magpie-DaFeiYu'); });
    ipcMain.on('resize', (event, height) => {
      if (event.sender !== petWindow.webContents || !Number.isFinite(height) || dragState) return;
      const next = Math.round(height);
      if (next === contentHeight) return;
      contentHeight = next;
      const bounds = petWindow.getBounds();
      petWindow.setBounds({ ...clampPosition({ x: bounds.x, y: bounds.y }), ...windowSize() });
    });
    ipcMain.on('interactive', (event, value) => {
      if (event.sender !== petWindow.webContents || typeof value !== 'boolean' || dragState || value === lastInteractive) return;
      lastInteractive = value;
      petWindow.setIgnoreMouseEvents(!value, { forward: true });
    });
    ipcMain.on('drag', (event, phase, point) => {
      if (event.sender !== petWindow.webContents || settings.locked) return;
      if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return;
      if (phase === 'start') {
        const bounds = petWindow.getBounds();
        dragState = { x: point.x - bounds.x, y: point.y - bounds.y };
        petWindow.setIgnoreMouseEvents(false);
        moveTick();
      } else if ((phase === 'end' || phase === 'cancel') && dragState) {
        if (phase === 'end') moveTick(point);
        dragState = null;
        petWindow.setIgnoreMouseEvents(!lastInteractive, { forward: true });
        persistPosition();
      }
    });
    const { ActivityReader } = await import('./agent-events.mjs');
    reader = new ActivityReader();
    let activityPending = false;
    const updateActivity = async () => {
      if (activityPending) return;
      activityPending = true;
      try { activity = await reader.read(); void refreshDshBalance(); activity.dshBalance = dshBalance; send('activity', activity); updateTray(); }
      finally { activityPending = false; }
    };
    updateActivity();
    timers.push(setInterval(updateActivity, 1000));
    timers.push(setInterval(() => refreshQuota(), 30000));
    timers.push(setInterval(moveTick, 16));
    timers.push(setInterval(() => {
      if (!petWindow.isVisible()) return;
      const cursor = screen.getCursorScreenPoint();
      const bounds = petWindow.getBounds();
      petWindow.webContents.send('cursor', { x: cursor.x - bounds.x, y: cursor.y - bounds.y });
    }, 100));
    refreshQuota(true);
    screen.on('display-removed', recenter);
    if (smoke) {
      setTimeout(() => play('放烟花'), 3500);
      setTimeout(() => play('凭空生花'), 15000);
      setTimeout(showPanel, 23000);
      setTimeout(async () => {
        activityPending = true;
        const originalPaused = settings.paused;
        changeSetting('paused', false);
        const controls = await petWindow.webContents.executeJavaScript(`({
          visibleButtons: document.querySelectorAll('button,nav').length,
          rightClickHandled: !document.querySelector('#stage').dispatchEvent(new MouseEvent('contextmenu', {bubbles:true,cancelable:true,button:2}))
        })`);
        const transitions = [];
        for (const state of ['idle','working','waiting','working','success','error','canceled']) {
          const sample = { ...activity, local:true, state, eventId:'qa-'+state, label:'Codex '+state, activeSources:['working','waiting'].includes(state)?[{source:'Codex',state,label:'Codex '+state}]:[] };
          petWindow.webContents.send('activity', sample);
          await new Promise(resolve => setTimeout(resolve, 600));
          const video = await petWindow.webContents.executeJavaScript(
            "decodeURIComponent([...document.querySelectorAll('video')].find(v=>v.style.opacity==='1').currentSrc.split('/').pop())");
          const status = await petWindow.webContents.executeJavaScript("({states:[...document.querySelectorAll('.ring-cluster')].map(n=>n.dataset.state),separateStatus:Boolean(document.querySelector('#request-lights'))})");
          transitions.push({state, video, status});
        }
        const accountBadges = await petWindow.webContents.executeJavaScript(`[...document.querySelectorAll('.account-quota')].map(b=>{const r=b.getBoundingClientRect();return {provider:b.dataset.provider,width:r.width,period:b.dataset.period,x:r.x+r.width/2,y:r.y+r.height/2,color:getComputedStyle(b.querySelector('.fill')).stroke};})`);
        const target = accountBadges.find(b => b.period === '5h');
        let accountLayout = {};
        if (target) {
          const point={x:Math.round(target.x),y:Math.round(target.y)};
          const readout = ()=>petWindow.webContents.executeJavaScript(`(()=>{const group=document.querySelector('.ring-cluster[data-provider="${target.provider}"]');const n=group.querySelector('.ring-value');return {selected:group.dataset.selected,text:n.textContent,hover:group.matches(':hover'),focus:group.matches(':focus-visible'),visible:getComputedStyle(n).display!=='none'}})()`);
          await petWindow.webContents.executeJavaScript('document.activeElement?.blur()');
          petWindow.webContents.sendInputEvent({type:'mouseMove',x:35,y:70});
          await new Promise(resolve=>setTimeout(resolve,120));
          accountLayout.idle=await readout();
          petWindow.webContents.sendInputEvent({type:'mouseMove',...point});
          await new Promise(resolve=>setTimeout(resolve,120));
          accountLayout.before=await readout();
          for(const field of ['after','again']){
            petWindow.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...point});
            petWindow.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...point});
            await new Promise(resolve=>setTimeout(resolve,120));
            accountLayout[field]=await readout();
          }
        }
        petWindow.webContents.send('quota', quota);
        petWindow.webContents.send('activity', activity);
        changeSetting('paused', originalPaused);
        const report = await petWindow.webContents.executeJavaScript('window.petDiagnostics');
        const originalBounds = petWindow.getBounds();
        const anchor = { x: originalBounds.x+100, y: originalBounds.y+60 };
        const release = { x: anchor.x-35, y: anchor.y-15 };
        await petWindow.webContents.executeJavaScript("window.pet.drag('start',"+JSON.stringify(anchor)+");window.pet.drag('end',"+JSON.stringify(release)+")");
        await new Promise(resolve=>setTimeout(resolve,100));
        const drop = petWindow.getBounds();
        await new Promise(resolve=>setTimeout(resolve,350));
        const settled = petWindow.getBounds();
        const expected = clampPosition({x:originalBounds.x-35,y:originalBounds.y-15},screen.getDisplayNearestPoint(release));
        const dragCheck = {atRelease:drop.x===expected.x && drop.y===expected.y, stayed:drop.x===settled.x && drop.y===settled.y};
        const workArea = screen.getPrimaryDisplay().workArea;
        const requested = clampPosition({ x: workArea.x + workArea.width, y: originalBounds.y }, screen.getPrimaryDisplay());
        petWindow.setPosition(requested.x, requested.y);
        await new Promise(resolve => setTimeout(resolve, 300));
        const edge = { requested, actual: petWindow.getBounds(), workArea };
        petWindow.setBounds(originalBounds);
        const ui = await petWindow.webContents.executeJavaScript('({ filter: getComputedStyle(document.querySelector("video")).filter, status: document.querySelector(".ring-cluster")?.dataset.state })');
        mkdirSync(qaDirectory, { recursive: true });
        writeFileSync(path.join(qaDirectory, 'smoke.json'), JSON.stringify({ report, activity, quota, edge, dragCheck, ui, controls, contextMenuOpened, transitions, accountBadges, accountLayout }, null, 2));
        const image = await petWindow.webContents.capturePage();
        writeFileSync(path.join(qaDirectory, 'pet.png'), image.toPNG());
        if (panelWindow) {
          await panelWindow.webContents.executeJavaScript('window.scrollTo(0, 0)');
          await new Promise(resolve => setTimeout(resolve, 100));
          writeFileSync(path.join(qaDirectory, 'panel.png'), (await panelWindow.webContents.capturePage()).toPNG());
        }
        app.quit();
      }, 27000);
    }
  }).catch(error => { console.error(error); app.exit(1); });
}

app.on('window-all-closed', () => {});
app.on('before-quit', () => { for (const timer of timers) clearInterval(timer); });
