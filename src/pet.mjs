import { AnimationDirector } from './animation.mjs';
import { quotaEntries } from './quota-display.mjs';
import { providerIconSource } from './provider-icons.mjs';

const api = window.pet;
const videos = [...document.querySelectorAll('video')];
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

const renderedGroups = new Map();
const orbitEpoch = performance.now();
const completions = new Map();
const selectedPeriods = new Map();
const svgNamespace = 'http://www.w3.org/2000/svg';

const bubble = document.querySelector('#progress-bubble');
function describe() {
  const text = settings?.showProgress ? activity?.progress || '' : '';
  if (bubble.firstElementChild.textContent !== text) bubble.firstElementChild.textContent = text;
  bubble.hidden = !text;
  renderQuota();
}

const providers = [
  {id:'codex', source:'Codex', icon:'openai', period:2000, phase:0},
  {id:'antigravity', source:'Antigravity', icon:'gemini-color', period:2260, phase:.38},
  {id:'dsh', source:'DSH', icon:'deepseek-color', period:2120, phase:.7},
];

function renderQuota() {
  const container = document.querySelector('#account-quotas');
  const windows = settings?.showQuotas === false ? [] : quotaEntries(quota, activity)
    .filter(e => e.kind === 'subscription' && settings?.hiddenQuotas?.[e.key] !== true);
  const sources = settings?.showBulbs === false ? [] : activity?.activeSources || [];
  const groups = [];
  for (const provider of providers) {
    const {id, source, icon} = provider;
    const live = sources.find(s => s.source === source);
    const completion = settings?.showBulbs !== false && completions.get(source);
    const state = live || (completion && {state:'success', label:source + ' 已完成'});
    const entries = windows.filter(e => e.accountId === id).sort((a,b) => Number(a.period==='5h')-Number(b.period==='5h'));
    if (!entries.length && !state) continue;
    if (!entries.length) entries.push({icon,accountId:id,label:source,activityOnly:true});
    if (id === 'dsh' && settings?.showQuotas && entries[0].activityOnly) {
      entries[0].balanceText = activity?.dshBalance || '—';
    }
    groups.push({id,state,entries,completion,provider});
  }
  for (const [id, previous] of renderedGroups) {
    if (groups.some(group => group.id === id)) continue;
    previous.cluster.remove();
    renderedGroups.delete(id);
  }
  for (const [indexInDock, group] of groups.entries()) {
    const key = JSON.stringify([group.state?.state, group.state?.threadId, group.completion?.started,
      group.entries.map(e => [e.key,e.period,e.available,e.remaining,e.balanceText])]);
    const previous = renderedGroups.get(group.id);
    if (previous?.key === key) continue;
    const cluster = document.createElement('span');
    cluster.className = 'ring-cluster';
    cluster.dataset.state = group.state?.state || 'idle';
    cluster.dataset.provider = group.id;
    if (['working','thinking'].includes(cluster.dataset.state)) {
      const {period,phase} = group.provider;
      const offset = period * phase;
      const elapsed = performance.now() - orbitEpoch + offset;
      cluster.style.setProperty('--orbit-duration', period + 'ms');
      cluster.style.setProperty('--orbit-delay', -(elapsed % period) + 'ms');
    }
    if (group.state?.state === 'success') {
      cluster.style.setProperty('--finish-angle', group.completion.angle + 'deg');
      cluster.style.setProperty('--finish-delay', (group.completion.started - performance.now()) + 'ms');
    }
    for (const entry of group.entries) addRing(cluster, entry);
    if (group.state?.state === 'success') {
      const check = document.createElement('span');
      check.className = 'finish-check';
      check.textContent = '✓';
      check.setAttribute('aria-hidden','true');
      cluster.append(check);
    }
    const readout = document.createElement('span');
    readout.className = 'ring-value';
    readout.setAttribute('aria-hidden','true');
    cluster.append(readout);
    const selectable = group.entries.length > 1;
    cluster.tabIndex = 0;
    cluster.setAttribute('role',selectable ? 'button' : 'img');
    const updateSelection = index => {
      const e = group.entries[index];
      selectedPeriods.set(group.id, e.period);
      cluster.dataset.selected = e.period || '';
      readout.textContent = e.balanceText ?? (e.activityOnly ? '' : e.available ? e.text : '—');
      const title = [e.label, e.balanceText && (e.balanceText === '—' ? '余额待刷新' : '余额 '+e.balanceText), e.activityOnly ? '' : e.available ? '剩余 '+e.text : '额度待刷新',
        group.state?.label, selectable ? '单击切换额度窗口' : ''].filter(Boolean).join(' · ');
      cluster.title = title;
      cluster.setAttribute('aria-label',title);
    };
    let index = Math.max(0, group.entries.findIndex(e => e.period === selectedPeriods.get(group.id)));
    updateSelection(index);
    if (selectable) {
      const cycle = () => { index = (index+1)%group.entries.length; updateSelection(index); };
      cluster.addEventListener('click',cycle);
      cluster.addEventListener('keydown',event => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); cycle(); }
      });
    }
    if (group.state?.threadId) {
      const jump = document.createElement('button');
      jump.className = 'open-waiting-chat interactive';
      jump.type = 'button';
      jump.title = '回到等待确认的 Codex 对话';
      jump.setAttribute('aria-label', jump.title);
      jump.addEventListener('keydown', event => event.stopPropagation());
      jump.addEventListener('click', event => {
        event.stopPropagation();
        api.openWaitingChat(group.state.threadId);
      });
      cluster.setAttribute('role', 'group');
      cluster.append(jump);
    }
    if (previous) previous.cluster.replaceWith(cluster);
    else container.insertBefore(cluster, container.children[indexInDock] || null);
    renderedGroups.set(group.id, {cluster,key});
  }
}

function addRing(cluster, entry) {
    const badge = document.createElement('span');
    badge.className = 'account-quota';
    badge.dataset.provider = entry.accountId;
    badge.classList.toggle('unavailable', !entry.available);
    badge.setAttribute('aria-hidden','true');
    badge.dataset.period = entry.period || '';
    badge.classList.toggle('activity-only', Boolean(entry.activityOnly));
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
    badge.append(svg,logo);
    cluster.append(badge);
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
  for (const {source,id} of providers) {
    if (value.activeSources?.some(row => row.source === source)) {
      clearTimeout(completions.get(source)?.timer);
      completions.delete(source);
      continue;
    }
    const end = value.latestTerminal?.[source];
    const previous = activity?.activeSources?.find(row => row.source === source);
    if (!previous || end?.state !== 'success' || end.at < previous.at) continue;
    const ring = document.querySelector(`.ring-cluster[data-provider="${id}"] .account-quota`);
    if (!ring) continue;
    const transform = getComputedStyle(ring,'::after').transform;
    const matrix = transform === 'none' ? new DOMMatrix() : new DOMMatrix(transform);
    const angle = Math.atan2(matrix.b, matrix.a) * 180 / Math.PI;
    const timer = setTimeout(() => { completions.delete(source); renderQuota(); }, 3500);
    completions.set(source, {angle, started:performance.now(), timer});
  }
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
  let interactive = dragging || stage.classList.contains('receiving');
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

if (api.acceptsFileDrop) {
  for (const type of ['dragenter','dragover']) {
    stage.addEventListener(type, event => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      stage.classList.add('receiving');
    });
  }
  stage.addEventListener('dragleave', event => {
    if (!stage.contains(event.relatedTarget)) stage.classList.remove('receiving');
  });
  stage.addEventListener('drop', event => {
    event.preventDefault();
    stage.classList.remove('receiving');
    const files = Array.from(event.dataTransfer.files);
    if (files.length) api.attachFiles(files);
  });
}
stage.addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  pointerStart = { x: event.screenX, y: event.screenY };
  stage.setPointerCapture(event.pointerId);
});
stage.addEventListener('pointermove', event => {
  if (!pointerStart || settings.locked || dragging) return;
  if (Math.hypot(event.screenX - pointerStart.x, event.screenY - pointerStart.y) > 5) {
    dragging = true;
    api.drag('start', pointerStart);
    play(director.select('被鼠标拖拽悬空反馈', true));
  }
});
stage.addEventListener('pointerup', event => {
  if (!pointerStart) return;
  if (dragging) { api.drag('end', {x:event.screenX,y:event.screenY}); dragging = false; play(director.next()); }
  else {
    const options = director.catalog.clicks.filter(name => name !== director.current);
    play(director.select(options[Math.floor(Math.random() * options.length)], true));
  }
  pointerStart = null;
});
stage.addEventListener('lostpointercapture', event => {
  if (dragging) { api.drag('cancel', pointerStart || {x:0,y:0}); dragging = false; }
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
