import { AnimationDirector } from './animation.mjs';
import { quotaEntries } from './quota-display.mjs';
import { providerIconSource } from './provider-icons.mjs';

const api = window.pet;
const videos = [...document.querySelectorAll('video')];
const lights = document.querySelector('#request-lights');
const stage = document.querySelector('#stage');
const hitCanvas = document.createElement('canvas');
hitCanvas.width = 256;
hitCanvas.height = 144;
const hitContext = hitCanvas.getContext('2d', { willReadFrequently: true });
let visible = 0;
let generation = 0;
let director;
let settings;
let activity;
let quota;
let pointerStart;
let dragging = false;
let animationTimer;
let lastInteractive;
let failureCount = 0;
window.petDiagnostics = { loaded: false, errors: [], played: [], transparent: false };

let statusKey;
let quotaKey;
const svgNamespace = 'http://www.w3.org/2000/svg';

function describe() {
  const sources = activity?.activeSources || [];
  lights.hidden = settings?.showBulbs === false || !sources.length;
  const key = JSON.stringify(sources);
  if (key !== statusKey) {
    statusKey = key;
    lights.replaceChildren();
    for (const {source, state, label} of sources) {
      const mark = document.createElement('span');
      mark.className = 'agent-status';
      mark.dataset.state = state;
      mark.title = label;
      mark.setAttribute('aria-label', label);
      mark.setAttribute('role', 'img');
      const logo = document.createElement('img');
      logo.src = providerIconSource(source === 'Antigravity' ? 'gemini-color' : 'openai');
      logo.alt = '';
      mark.append(logo);
      lights.append(mark);
    }
  }
  renderQuota();
}

function renderQuota() {
  const container = document.querySelector('#account-quotas');
  container.hidden = settings?.showQuotas === false;
  const windows = quotaEntries(quota, activity).filter(e => e.kind === 'subscription' &&
    settings?.hiddenQuotas?.[e.key] !== true);
  const entries = [];
  for (const id of ['codex','antigravity']) {
    const group = windows.filter(e => e.accountId === id && e.ringGroup !== 'other');
    if (!group.length) continue;
    const valid = group.filter(e => e.available);
    const tightest = valid.sort((a,b) => a.remaining-b.remaining)[0] || group[0];
    const title = group.map(e => e.label+' · '+(e.available ? '剩余 '+e.text : '等待刷新')).join('\n');
    entries.push({...tightest,title});
  }
  const key = JSON.stringify(entries.map(e => [e.key,e.title,e.available,e.remaining]));
  if (key === quotaKey) return;
  quotaKey = key;
  container.replaceChildren();
  for (const entry of entries) {
    const badge = document.createElement('span');
    badge.className = 'account-quota';
    badge.dataset.provider = entry.accountId;
    badge.classList.toggle('unavailable', !entry.available);
    badge.tabIndex = 0;
    badge.setAttribute('role','img');
    const title = entry.title;
    badge.title = title;
    badge.setAttribute('aria-label', title);
    const svg = document.createElementNS(svgNamespace,'svg');
    svg.setAttribute('viewBox','0 0 40 40');
    svg.setAttribute('aria-hidden','true');
    for (const kind of ['track','fill']) {
      const circle = document.createElementNS(svgNamespace,'circle');
      for (const [name,value] of Object.entries({cx:'20',cy:'20',r:'17',pathLength:'100',class:kind})) circle.setAttribute(name,value);
      if (kind === 'fill') {
        const percent = entry.available ? Math.max(0,Math.min(100,entry.remaining)) : 0;
        circle.setAttribute('stroke-dasharray',percent + ' ' + (100-percent));
        if (!percent) circle.setAttribute('visibility','hidden');
      }
      svg.append(circle);
    }
    const logo = document.createElement('img');
    logo.src = providerIconSource(entry.icon) || providerIconSource('openai');
    logo.alt = '';
    const value = document.createElement('span');
    value.className = 'ring-value';
    value.textContent = entry.available ? entry.text : '—';
    badge.append(svg,logo,value);
    container.append(badge);
  }
}

async function play(name) {
  if (!name) return;
  const request = ++generation;
  clearTimeout(animationTimer);
  const previous = videos[visible];
  const nextIndex = 1 - visible;
  const next = videos[nextIndex];
  next.pause();
  next.onended = null;
  next.src = new URL(`../assets/webm/${encodeURIComponent(name)}.webm`, import.meta.url).href;
  let timeout;
  try {
    await new Promise((resolve, reject) => {
      next.onloadeddata = resolve;
      next.onerror = () => reject(new Error(`无法播放：${name}`));
      timeout = setTimeout(() => reject(new Error(`动画加载超时：${name}`)), 10000);
      next.load();
    });
    clearTimeout(timeout);
    if (request !== generation) return;
    await next.play();
    if (request !== generation) { next.pause(); return; }
    next.style.opacity = '1';
    previous.style.opacity = '0';
    previous.pause();
    visible = nextIndex;
    if (settings.paused) next.pause();
    next.onended = () => { if (request === generation && !dragging) play(director.next()); };
    failureCount = 0;
    window.petDiagnostics.loaded = true;
    window.petDiagnostics.played.push(name);
    window.petDiagnostics.played = window.petDiagnostics.played.slice(-20);
    window.petDiagnostics.video = { width: next.videoWidth, height: next.videoHeight, duration: next.duration };
  } catch (error) {
    clearTimeout(timeout);
    if (request !== generation) return;
    window.petDiagnostics.errors.push(error.message);
    if (++failureCount < 3) animationTimer = setTimeout(() => play(director.select(director.catalog.idle[0])), 1000);
  }
}

function applySettings(value) {
  const wasPaused = settings?.paused;
  settings = value;
  director.paused = value.paused;
  director.active = value.active;
  director.activity = value.followTasks ? activity : { state: 'idle' };
  if (value.paused) videos[visible].pause();
  else if (wasPaused) {
    if (videos[visible].ended) play(director.next());
    else videos[visible].play().catch(() => {});
  }
  describe();
}

api.on('activity', value => {
  activity = value;
  if (!director) return;
  if (settings.followTasks) play(director.update(value));
  describe();
});
api.on('settings', value => { if (director) applySettings(value); });
api.on('quota', value => { quota = value; renderQuota(); });
api.on('play', name => {
  if (!director) return;
  if (settings.paused) api.setting('paused', false);
  play(director.select(name, true));
});
api.on('cursor', point => {
  if (!director) return;
  let interactive = dragging;
  if (!interactive) {
    interactive = [...document.querySelectorAll('.interactive')].some(element => {
      const bounds = element.getBoundingClientRect();
      return point.x >= bounds.left && point.x < bounds.right && point.y >= bounds.top && point.y < bounds.bottom;
    });
  }
  const bounds = stage.getBoundingClientRect();
  if (!interactive && point.x >= bounds.left && point.x < bounds.right && point.y >= bounds.top && point.y < bounds.bottom && videos[visible].readyState >= 2) {
    try {
      hitContext.clearRect(0, 0, 256, 144);
      hitContext.drawImage(videos[visible], 0, 0, 256, 144);
      const pixel = hitContext.getImageData(Math.floor((point.x - bounds.left) / bounds.width * 256), Math.floor((point.y - bounds.top) / bounds.height * 144), 1, 1).data;
      interactive = pixel[3] > 20;
    } catch { interactive = true; }
  }
  if (interactive !== lastInteractive) { api.interactive(interactive); lastInteractive = interactive; }
});

stage.addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  pointerStart = { x: event.screenX, y: event.screenY };
  stage.setPointerCapture(event.pointerId);
});
stage.addEventListener('pointermove', event => {
  if (!pointerStart || settings.locked || dragging) return;
  if (Math.hypot(event.screenX - pointerStart.x, event.screenY - pointerStart.y) > 5) {
    dragging = true;
    api.drag('start');
    play(director.select('被鼠标拖拽悬空反馈', true));
  }
});
stage.addEventListener('pointerup', () => {
  if (!pointerStart) return;
  if (dragging) { api.drag('end'); dragging = false; play(director.next()); }
  else {
    const options = director.catalog.clicks.filter(name => name !== director.current);
    play(director.select(options[Math.floor(Math.random() * options.length)], true));
  }
  pointerStart = null;
});
stage.addEventListener('lostpointercapture', () => {
  if (dragging) { api.drag('end'); dragging = false; }
  pointerStart = null;
});
stage.addEventListener('contextmenu', event => { event.preventDefault(); api.menu(); });
const dock = document.querySelector('#dock');
new ResizeObserver(() => api.resize(dock.offsetTop + dock.offsetHeight + 8)).observe(dock);
const initial = await api.getSnapshot();
settings = initial.settings;
activity = initial.activity;
quota = initial.quota;
director = new AnimationDirector(initial.catalog);
applySettings(settings);
await play(director.next());
setInterval(() => {
renderQuota();
if (videos[visible].readyState >= 2) {
  hitContext.clearRect(0, 0, 256, 144);
  hitContext.drawImage(videos[visible], 0, 0, 256, 144);
  const pixels = hitContext.getImageData(0, 0, 256, 144).data;
  let clear = 0;
  let opaque = 0;
  for (let index = 3; index < pixels.length; index += 4) { if (pixels[index] < 16) clear++; if (pixels[index] > 200) opaque++; }
  window.petDiagnostics.transparent = clear > 5000 && opaque > 100;
  window.petDiagnostics.alpha = { clear, opaque };
}
}, 2000);
