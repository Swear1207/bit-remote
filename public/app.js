const $ = (id) => document.getElementById(id);
const icons = {
  pulse:'M1 13h5l3-9 5 16 3-10 2 3h4',
  server: 'M4 3h16v7H4zM4 14h16v7H4zM7 6.5h1M7 17.5h1',
  plus: 'M12 5v14M5 12h14', down: 'M12 4v15m-6-6 6 6 6-6', up: 'M12 20V5m-6 6 6-6 6 6',
  search: 'M21 21l-4.4-4.4M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z',
  refresh: 'M20 7v5h-5M4 17v-5h5m-4-3a8 8 0 0 1 13-3l2 3M4 15l2 3a8 8 0 0 0 13-3',
  grid: 'M4 4h6v6H4zm10 0h6v6h-6zM4 14h6v6H4zm10 0h6v6h-6z',
  layers: 'm12 3 9 5-9 5-9-5 9-5ZM3 12l9 5 9-5M3 16l9 5 9-5',
  close: 'm6 6 12 12M18 6 6 18', file: 'M6 3h8l4 4v14H6zM14 3v5h4M9 12h6m-6 4h6',
  pause: 'M9 5v14m6-14v14', play: 'm8 5 12 7-12 7z',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5m4-5v5'
};
const icon = (name) => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + icons[name] + '"/></svg>';
document.querySelectorAll('[data-icon]').forEach(el => { el.innerHTML = icon(el.dataset.icon); });
const groups = { all: '全部', download: '下载中', upload: '做种中', sending: '上传中', waiting: '等待中', paused: '已暂停' };
let selected = 'all';
let model;
let pending;
let editing;
let toastTimer;
const history = [];
const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];

function bytes(value, rate = false) {
  let n = Math.max(0, Number(value) || 0);
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return [n.toFixed(i ? (n >= 100 ? 0 : n >= 10 ? 1 : 2) : 0), units[i] + (rate ? '/s' : '')];
}
const formatted = (n, rate) => bytes(n, rate).join(' ');

async function api(path, body, device = '', signal) {
  const result = await fetch('/api/' + path, body ? { method: 'POST', body, headers: { 'X-Bit-Action': '1', 'X-Device': device } } : {signal});
  const data = await result.json();
  if (!result.ok) throw new Error(data.error || '请求失败');
  return data;
}

function status(task) {
  const state = task.state || '';
  if (/^(paused|stopped)/.test(state)) return ['paused', '已暂停'];
  if (/^(error|missingFiles|unknown)$/.test(state)) return ['other', '异常'];
  if (/^checking/.test(state)) return ['other', '校验中'];
  if (state === 'queuedUP') return ['waiting', '等待做种'];
  if (state === 'queuedDL') return ['waiting', '等待下载'];
  if (state === 'forcedUP') return ['upload', '强制做种'];
  if (state === 'forcedDL') return ['download', '强制下载'];
  if (/meta/i.test(state)) return ['download', '获取元数据'];
  if (/DL$|downloading/.test(state)) return ['download', '下载中'];
  if (/UP$|uploading/.test(state)) return ['upload', '做种中'];
  return ['other', '处理中'];
}

const criteria = ['activity','folder','period','sort'];
const pathCache = new Map();
const dateFormat = new Intl.DateTimeFormat('zh-CN',{dateStyle:'short',timeStyle:'short'});

function rememberPaths(device, paths) {
  const key = 'bit.paths.' + (device || 'demo');
  let saved = pathCache.get(key);
  if (!saved) {
    try { saved = JSON.parse(localStorage.getItem(key)); } catch {}
    if (!Array.isArray(saved)) saved = [];
  }
  const recent = [...new Set([...paths,...saved])].slice(0,15);
  pathCache.set(key,recent);
  if (paths.length && JSON.stringify(saved) !== JSON.stringify(recent)) {
    try { localStorage.setItem(key,JSON.stringify(recent)); } catch {}
  }
  return recent;
}

function addPathPicker() {
  const label = document.createElement('div');
  label.className = 'field';
  label.innerHTML = '<label for="savepath">保存路径（下载器内）</label>' +
    '<select id="usual" aria-label="常用路径"></select>' +
    '<input id="savepath" name="savepath" placeholder="留空使用默认目录，或输入路径" autocomplete="off">';
  $('modal-content').append(label);
  const target = $('form').elements.namedItem('destination');
  const picker = $('usual');
  const input = $('savepath');
  function populate() {
    input.value = '';
    const device = target?.value || '';
    const waiting = target && !device;
    input.disabled = picker.disabled = Boolean(waiting);
    const paths = waiting ? [] : rememberPaths(device,[]);
    const prompt = waiting ? '请先选择下载器' : paths.length ? '选择常用路径或手动输入' : '默认目录或手动输入';
    picker.replaceChildren(new Option(prompt,''),...paths.map(path=>new Option(path,path)));
  }
  target?.addEventListener('change',populate);
  picker.onchange = () => { input.value = picker.value; };
  input.oninput = () => { picker.value = ''; };
  populate();
}

const checked = new Set();
const keyFor = task => (task.device || '') + ':' + task.hash;
let selectionVersion = 0;
let working = false;
function syncChecks() {
  const boxes = $('rows').querySelectorAll('.task-check');
  let count = 0;
  for (const box of boxes) {
    box.checked = checked.has(box.value);
    box.disabled = working;
    if (box.checked) count++;
  }
  $('pageCheck').checked = boxes.length > 0 && count === boxes.length;
  $('pageCheck').indeterminate = count > 0 && count < boxes.length;
  $('pageCheck').disabled = working || !boxes.length;
  $('selectResults').disabled = working || !model?.matched;
  $('commands').hidden = !checked.size || $('tasks').hidden;
  $('checkedCount').textContent = working ? '处理中…' : '已选 ' + checked.size + ' 项';
  $('commands').querySelectorAll('button').forEach(button=>{button.disabled = working;});
}
function clearChecks() {
  selectionVersion++;
  checked.clear();
  syncChecks();
}
$('clearChecks').onclick = $('cancelChecks').onclick = clearChecks;
$('rows').onchange = event => {
  if (!event.target.matches('.task-check')) return;
  selectionVersion++;
  if (event.target.checked) checked.add(event.target.value);
  else checked.delete(event.target.value);
  syncChecks();
};
$('pageCheck').onchange = () => {
  selectionVersion++;
  for (const task of model.tasks) {
    if ($('pageCheck').checked) checked.add(keyFor(task));
    else checked.delete(keyFor(task));
  }
  syncChecks();
};
$('selectResults').onclick = async () => {
  const version = ++selectionVersion;
  try {
    const result = await api(taskEndpoint(false).replace('tasks?', 'selection?'));
    if (version !== selectionVersion) return;
    checked.clear();
    for (const key of result.keys) checked.add(key);
    syncChecks();
  } catch (error) { toast(error.message); }
};
$('commands').onclick = async event => {
  const command = event.target.dataset.command;
  if (!command || working || !checked.size) return;
  const keys = [...checked];
  const warning = command === 'force' ? '将跳过排队限制，未完成的种子会开始下载。' : command === 'recheck' ? '校验期间可能暂停传输并增加磁盘负载。' : '';
  if (!confirm('确认对已选的 ' + keys.length + ' 个任务执行“' + event.target.textContent + '”？' + warning)) return;
  const version = ++selectionVersion;
  working = true;
  syncChecks();
  try {
    const result = await api('batch',JSON.stringify({command,keys}));
    if (version === selectionVersion) {
      checked.clear();
      for (const key of result.failed) checked.add(key);
    }
    const message = '已提交 ' + (keys.length-result.failed.length) + ' 项';
    if (result.failed.length) alert(message + '，未确认 ' + result.failed.length + ' 项。' + result.errors.join(' / '));
    else toast(message);
    if (pending) await pending;
    await refresh(true);
  } catch (error) { toast(error.message); }
  finally { working = false; syncChecks(); }
};

let page = 1;
const pageSize = $('pageSize');
$('sizeSlot').append(pageSize);
$('navManager').onclick = () => manager();
const panel = document.querySelector('.criteria');
$('expand').onclick = () => {
  panel.hidden = !panel.hidden;
  $('expand').setAttribute('aria-expanded', String(!panel.hidden));
};
let offset = 0;
const rowHeight = () => matchMedia('(max-width:700px)').matches ? 144 : 110;
function updateWindow() {
  if ($('tasks').hidden || !model?.continuous || pageSize.value !== 'all' || working) return;
  const first = Math.max(0,Math.floor(-$('beforeRows').getBoundingClientRect().top / rowHeight()));
  const start = Math.max(0,Math.min(first-35,model.matched-100));
  if (Math.abs(start-offset)<24 && first>=offset && first<offset+85) return;
  if (start === offset) return;
  offset = start;
  controller?.abort();
  pending = null;
  refresh();
}
$('toTop').onclick = () => window.scrollTo(0,0);
let scrollDelay;
window.addEventListener('scroll',()=>{
  clearTimeout(scrollDelay);
  $('toTop').hidden = $('tasks').hidden || window.scrollY < 700;
  scrollDelay = setTimeout(updateWindow,60);
},{passive:true});
window.addEventListener('resize',()=>{
  if (model?.continuous && !$('tasks').hidden) {
    renderTasks();
    updateWindow();
  }
});
try {
  const saved = localStorage.getItem('bit.pageSize');
  if (Array.from(pageSize.options).some(option => option.value === saved)) pageSize.value = saved;
} catch {}
pageSize.onchange = () => {
  try { localStorage.setItem('bit.pageSize', pageSize.value); }
  catch { toast('浏览器无法保存偏好，本次选择仍然有效'); }
  requestPage(1);
};
let searchTimer;
function requestPage(next) {
  if (next === undefined) {
    clearChecks();
    next = 1;
  }
  if (window.scrollY > $('beforeRows').getBoundingClientRect().top + window.scrollY) window.scrollTo(0,0);
  page = next;
  offset = 0;
  controller?.abort();
  pending = null;
  refresh();
}
function taskEndpoint(force) {
  const params = new URLSearchParams({page,device:$('scope').value,state:selected,query:$('query').value});
  params.set('pageSize',pageSize.value);
  if (pageSize.value === 'all') params.set('offset',offset);
  for (const id of criteria) params.set(id,$(id).value);
  if (force) params.set('force','1');
  return 'tasks?' + params;
}

function trackerLabel(sites) {
  const labels = (sites || '站点未知').split('、').map(host => {
    const domain = host.toLowerCase().replace(/\.$/, '');
    if (domain.includes(':') || /^[\d.]+$/.test(domain)) return domain;
    const parts = domain.split('.');
    const compound = /\.(com|co|net|org|ac|edu|gov)\.[a-z]{2}$/.test(domain);
    return parts.at(compound ? -3 : -2) || domain;
  });
  return [...new Set(labels)].join('、');
}

function renderTasks() {
  if ($('tasks').hidden) return;
  if (!model?.tasks) {
    $('count').textContent = '…';
    $('rows').innerHTML = '<p class="empty">正在加载种子任务…</p>';
    return;
  }
  page = model.page;
  offset = model.continuous ? model.offset : 0;
  $('beforeRows').style.height = offset * rowHeight() + 'px';
  $('afterRows').style.height = (model.continuous ? model.matched-offset-model.tasks.length : 0) * rowHeight() + 'px';
  $('rows').classList.toggle('continuous',model.continuous);
  $('pageCheck').parentElement.hidden = model.continuous;
  $('selectResults').textContent = model.continuous ? '全选全部结果（' + model.matched + '）' : '全选筛选结果';
  const activeFilters = criteria.filter(id=>$(id).value).length;
  $('expand').textContent = '筛选与排序' + (activeFilters ? ' · '+activeFilters : '');
  const folder = $('folder');
  const paths = model.folders;
  if (folder.options.length !== paths.length + 1 || paths.some((p,i)=>folder.options[i+1].value !== p)) {
    const current = folder.value;
    folder.replaceChildren(new Option('全部路径',''),...paths.map(p=>new Option(p,p)));
    if (current && !paths.includes(current)) folder.add(new Option(current,current));
    folder.value = current;
  }
  const matches = model.tasks;
  $('count').textContent = model.matched === model.total ? model.total : model.matched + ' / ' + model.total;
  $('pager').hidden = model.pages <= 1;
  $('previous').disabled = page <= 1;
  $('next').disabled = page >= model.pages;
  $('page').max = model.pages;
  if (document.activeElement !== $('page')) $('page').value = page;
  $('pages').textContent = '/ ' + model.pages + ' 页';
  const activeElement = document.activeElement;
  const focusedHash = activeElement?.closest('.row')?.dataset.hash;
  const focusedAction = activeElement?.dataset.action;
  const existing = new Map(Array.from($('rows').children, row => [row.dataset.hash,row]));
  const rows = matches.map(task => {
    const key = (task.device || '') + task.hash;
    const deviceName = model.devices.find(d=>d.id===task.device)?.name || '演示';
    const signature = JSON.stringify([task,deviceName]);
    const previous = existing.get(key);
    if (previous?.signature === signature) return previous;
    const paused = status(task)[0] === 'paused';
    const row = document.createElement('article');
    row.className = 'row';
    row.dataset.hash = key;
    row.signature = signature;
    row.innerHTML = '<div class="file"><input type="checkbox" class="task-check"><span class="file-icon">' + icon('file') +
      '</span><div><strong></strong><small></small></div></div><div class="prog"><span></span><progress max="100" aria-label="下载进度"></progress></div>' +
      '<div class="speeds"><span></span><span></span></div><div class="row-actions"><button class="icon-btn" type="button"></button>' +
      '<button class="icon-btn" type="button" data-action="delete" aria-label="移除任务" title="移除任务">' + icon('trash') + '</button></div>';
    const check = row.querySelector('.task-check');
    check.value = keyFor(task);
    check.setAttribute('aria-label','选择 ' + task.name);
    const title = row.querySelector('strong');
    title.textContent = task.name;
    title.tabIndex = 0;
    title.setAttribute('role','button');
    title.onclick = () => openInsight(task);
    title.onkeydown = event => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        openInsight(task);
      }
    };
    row.querySelector('strong').title = task.name;
    row.querySelector('small').textContent = deviceName + ' · ' + status(task)[1] + ' · ' + formatted(task.size);
    const site = document.createElement('span');
    site.className = 'location';
    site.textContent = trackerLabel(task.site);
    site.title = task.site || '站点未知';
    if (task.crossCount) {
      const badge = document.createElement('b');
      badge.className = 'cross';
      badge.textContent = '【辅种】';
      badge.title = task.crossCount + ' 个关联任务';
      site.prepend(badge);
    }
    row.querySelector('small').append(' · ',site);
    const detail = document.createElement('small');
    detail.className = 'location';
    const time = task.added_on > 0 ? dateFormat.format(task.added_on * 1000) : '';
    detail.textContent = [time,task.save_path].filter(Boolean).join(' · ');
    row.querySelector('.file div').append(detail);
    const ratio = document.createElement('span');
    ratio.textContent = '分享率 ' + ratioText(task.ratio);
    row.querySelector('.speeds').append(ratio);
    const progress = Math.max(0, Math.min(100, (Number(task.progress) || 0) * 100));
    row.querySelector('.prog span').textContent = progress.toFixed(progress % 1 ? 1 : 0) + '%';
    row.querySelector('progress').value = progress;
    row.querySelector('.speeds span').textContent = '↓ ' + formatted(task.dlspeed, true);
    row.querySelector('.speeds span+span').textContent = '↑ ' + formatted(task.upspeed, true);
    const toggle = row.querySelector('.row-actions button');
    toggle.dataset.action = paused ? 'start' : 'stop';
    toggle.title = paused ? '继续任务' : '暂停任务';
    toggle.setAttribute('aria-label', toggle.title);
    toggle.innerHTML = icon(paused ? 'play' : 'pause');
    return row;
  });
  if (!rows.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = !model ? '等待获取任务数据' : !model.total ? '暂无种子任务，可以添加磁力链接或种子文件。' : '没有符合条件的种子任务。';
    rows.push(empty);
  }
  const container = $('rows');
  for (const [index,row] of rows.entries()) {
    const current = container.children[index];
    if (current !== row) {
      if (current) current.replaceWith(row);
      else container.append(row);
    }
  }
  while (container.childElementCount > rows.length) container.lastElementChild.remove();
  syncChecks();
  if (focusedHash && focusedAction) {
    const row = rows.find(item => item.dataset.hash === focusedHash);
    (row?.querySelector('[data-action="' + focusedAction + '"]') || row?.querySelector('button'))?.focus({ preventScroll: true });
  }
}

function renderTransfer(transfer, demo) {
  for (const [label, key] of [['download', 'dl'], ['upload', 'up']]) {
    const [n, unit] = bytes(transfer[key + '_info_speed'], true);
    $('' + label).innerHTML = n + ' <small>' + unit + '</small>';
    $(label + '-total').textContent = formatted(transfer[key + '_info_data']);
  }
  const now = Date.now();
  if (demo && !history.length) {
    for (let i = 20; i > 0; i--) {
      const variation = .74 + Math.sin(i * .7) * .16 + Math.cos(i * 1.64) * .1;
      history.push([now - i * 3000, transfer.dl_info_speed * variation, transfer.up_info_speed * (1.35 - variation * .55)]);
    }
  }
  if (history.length && now - history.at(-1)[0] < 2000) history.pop();
  history.push([now, transfer.dl_info_speed || 0, transfer.up_info_speed || 0]);
  while (history.length > 1 && now - history[0][0] > 60000) history.shift();
  const max = Math.max(1, ...history.flatMap((sample) => sample.slice(1)));
  const step = 2 ** Math.ceil(Math.log2(max / 3));
  const ceiling = step * 3;
  $('scale').replaceChildren(...[3, 2, 1, 0].map(tick => {
    const node = document.createElement('span');
    const [n, unit] = bytes(step * tick);
    node.textContent = Number(n) + ' ' + unit;
    return node;
  }));
  const x = t => (600 - (now - t) / 100).toFixed(1);
  const samples = history.length === 1 ? [[now-3000,...history[0].slice(1)],history[0]] : history;
  const line = key => samples.map(sample => x(sample[0]) + ',' + (136 - sample[key] / ceiling * 134).toFixed(1)).join(' ');
  $('down-line').setAttribute('points', line(1));
  $('up-line').setAttribute('points', line(2));
  $('up-area').setAttribute('d','M' + x(samples[0][0]) + ',138 L' + line(2) + ' L600,138 Z');
  $('area').setAttribute('d', 'M' + x(samples[0][0]) + ',138 L' + line(1) + ' L600,138 Z');
}

let controller;
function refresh(force = false) {
  if (pending) return pending;
  controller = new AbortController();
  const {signal} = controller;
  pending ??= (async () => {
    try {
      const result = await api($('tasks').hidden ? 'overview' : taskEndpoint(force), null, '', signal);
      if (signal.aborted) return;
      model = result;
      for (const [id,paths] of Object.entries(model.common || {})) rememberPaths(id,paths);
      $('connection').dataset.state = model.demo ? 'demo' : 'ok';
      $('connection').querySelector('span').textContent = model.demo ? '演示模式' : 'qBittorrent 已连接';
      $('updated').textContent = '更新于 ' + new Date().toLocaleTimeString('zh-CN');
      document.querySelector('.live').lastChild.textContent = '实时';
      dashboard();
    } catch (error) {
      if (signal.aborted) return;
      if (!$('tasks').hidden && !model?.tasks) $('rows').textContent = '加载失败，请点击刷新重试';
      $('health').textContent = '连接异常';
      $('connection').dataset.state = 'error';
      $('connection').querySelector('span').textContent = '连接异常';
      $('connection').title = error.message;
      document.querySelector('.live').lastChild.textContent = '已断开';
      if (!model) $('updated').textContent = error.message;
    }
  })().finally(() => { if (!signal.aborted) pending = null; });
  return pending;
}

function toast(message) {
  $('toast').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3400);
}

async function update(action, body, device) {
  await api(action, body, device);
  if (pending) await pending;
  await refresh();
}

async function checkRemoval(dialog) {
  const task = dialog.task;
  const note = document.createElement('p');
  note.textContent = '正在检查其他下载器和关联任务…';
  $('modal-content').append(note);
  $('submit').hidden = true;
  try {
    const info = await api('check',new URLSearchParams({hash:task.hash}),task.device);
    if (editing !== dialog || !$('modal').open) return;
    dialog.token = info.token;
    note.textContent = [info.site || '站点未知',task.save_path].filter(Boolean).join(' · ');
    if (info.related.length || info.offline.length) {
      $('modal-title').textContent = info.related.length ? '发现辅种，确认移除？' : '辅种检查不完整';
      const warning = document.createElement('div');
      warning.className = 'cross-warning';
      if (info.related.length) {
        warning.textContent = '有 ' + info.related.length + ' 个任务与当前任务路径相同，或名称和大小相同。仅移除当前任务吗？';
        for (const item of info.related) {
          const line = document.createElement('p');
          line.textContent = [item.device,item.site,item.name,item.path].filter(Boolean).join(' · ');
          warning.append(line);
        }
      }
      if (info.offline.length) {
        const offline = document.createElement('p');
        offline.textContent = '未能检查离线下载器：' + info.offline.join('、');
        warning.prepend(offline);
      }
      $('modal-content').append(warning);
      $('submit').textContent = '仍要移除当前任务';
    }
    $('submit').hidden = false;
  } catch (error) {
    if (editing === dialog) note.textContent = error.message;
  }
}

function openDialog(action, task) {
  $('submit').hidden = false;
  editing = { action, task };
  const add = action === 'add';
  $('form').reset();
  $('modal-title').textContent = add ? '添加种子任务' : '移除种子任务';
  $('modal-content').innerHTML = add ?
    '<label class="field">磁力或种子链接<textarea name="urls" rows="4" placeholder="magnet:?xt=…（每行一个链接）"></textarea></label>' +
    '<label class="field">种子文件（.torrent）<input name="torrents" type="file"></label>' :
    '<strong></strong><p>移除任务会停止它的传输，并保留下载文件。</p>';
  if (add && model?.devices.length) {
    const label = document.createElement('label');
    label.className = 'field';
    label.textContent = '目标下载器';
    const target = document.createElement('select');
    target.name = 'destination';
    target.required = true;
    target.add(new Option('请选择下载器',''));
    for (const d of model.devices) target.add(new Option(d.name + ' · ' + d.type.toUpperCase(), d.id,false,false));
    target.value = $('scope').value || (model.devices.length === 1 ? model.devices[0].id : '');
    label.append(target);
    $('modal-content').prepend(label);
  }
  if (add) {
    // Some mobile file providers cannot associate .torrent with a MIME type.
    const picker = $('form').elements.namedItem('torrents');
    picker.onchange = () => {
      const file = picker.files[0];
      const invalid = file && (!/\.torrent$/i.test(file.name) || !file.size);
      if (invalid) picker.value = '';
      $('modal-error').textContent = invalid ? '请选择非空的 .torrent 种子文件' : '';
    };
    addPathPicker();
  }
  if (!add) $('modal-content').querySelector('strong').textContent = task.name;
  $('submit').textContent = add ? '添加任务' : '移除任务';
  $('submit').classList.toggle('danger', !add);
  $('modal-error').textContent = '';
  $('modal').showModal();
  if (!add) checkRemoval(editing);
}

for (const [key, label] of Object.entries(groups)) {
  const button = document.createElement('button');
  button.className = 'filter';
  button.textContent = label;
  button.setAttribute('aria-pressed', String(key === selected));
  button.onclick = () => {
    selected = key;
    $('filters').querySelector('[aria-pressed=true]').setAttribute('aria-pressed', 'false');
    button.setAttribute('aria-pressed', 'true');
    requestPage();
  };
  $('filters').append(button);
}
for (const id of criteria) $(id).onchange = () => requestPage();
$('reset').onclick = () => {
  for (const id of criteria) $(id).value = '';
  $('query').value = '';
  $('filters').firstChild.click();
};
$('query').oninput = () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => requestPage(),250);
};
$('previous').onclick = () => requestPage(page-1);
$('next').onclick = () => requestPage(page+1);
$('pager').onsubmit = event => {
  event.preventDefault();
  requestPage(Number($('page').value));
  $('page').blur();
};
$('refresh').onclick = async () => { $('refresh').disabled = true; await refresh(true); $('refresh').disabled = false; };
$('connection').onclick = () => manager();
document.querySelectorAll('[data-add]').forEach(button => { button.onclick = () => openDialog('add'); });
for (const id of ['close', 'cancel']) $(id).onclick = () => { if (!$('submit').disabled) $('modal').close(); };
$('modal').addEventListener('cancel', event => { if ($('submit').disabled) event.preventDefault(); });
$('rows').onclick = async (event) => {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const task = model.tasks.find(item => (item.device || '') + item.hash === button.closest('.row').dataset.hash);
  if (!task) return;
  const action = button.dataset.action;
  if (action === 'delete') return openDialog(action, task);
  button.disabled = true;
  try {
    await update(action, new URLSearchParams({ hash: task.hash }), task.device);
    toast(action === 'start' ? '已继续任务' : '已暂停任务');
  } catch (error) { toast(error.message); }
  finally { button.disabled = false; }
};
$('form').onsubmit = async (event) => {
  event.preventDefault();
  if (editing.action === 'devices') return saveDevice();
  const { action, task } = editing;
  if (action === 'delete' && !editing.token) return;
  const button = $('submit');
  button.disabled = true;
  $('modal-error').textContent = '';
  const body = action === 'add' ? new FormData($('form')) : new URLSearchParams({ hash: task.hash, confirmation: editing.token });
  try {
    const destination = task?.device || body.get('destination') || '';
    await update(action, body, destination);
    if (destination && $('scope').value && destination !== $('scope').value) {
      $('scope').value = destination;
      dashboard();
    }
    $('modal').close();
    if (action === 'delete') { checked.delete(keyFor(task)); syncChecks(); }
    if (action === 'add') {
      const path = String(body.get('savepath') || '').trim();
      if (path) rememberPaths(destination,[path]);
      $('reset').click();
      if (matchMedia('(max-width:700px)').matches) location.hash = 'tasks';
    }
    toast(action === 'add' ? (model?.demo ? '已添加演示任务' : '已提交添加任务') : '已移除任务');
  } catch (error) { $('modal-error').textContent = error.message; }
  finally { button.disabled = false; }
};
function syncNav() {
  const active = location.hash === '#tasks' ? 'tasks' : 'overview';
  const tasks = active === 'tasks';
  $('intro').hidden = tasks;
  $('overview').hidden = tasks;
  $('tasks').hidden = !tasks;
  controller?.abort();
  pending = null;
  if (model) delete model.tasks;
  $('pager').hidden = true;
  offset = 0;
  $('beforeRows').style.height = $('afterRows').style.height = '0px';
  $('rows').replaceChildren();
  clearChecks();
  if (tasks) renderTasks();
  window.scrollTo(0,0);
  refresh();
  document.querySelectorAll('[data-nav]').forEach(el => {
    if (el.dataset.nav === active) el.setAttribute('aria-current', 'true');
    else el.removeAttribute('aria-current');
  });
}
window.addEventListener('hashchange', syncNav);
syncNav();

setInterval(() => {
  if (working || document.hidden || $('modal').open) return;
  refresh(true);
}, 3000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });

let lastScope;
function dashboard() {
  const select = $('scope');
  const previous = select.value;
  const devices = model.devices;
  const options = [new Option('全部下载器 · ' + devices.length, '')];
  for (const d of devices) options.push(new Option(d.name + ' · ' + d.type.toUpperCase(),d.id));
  select.replaceChildren(...options);
  select.value = devices.some(d=>d.id === previous) ? previous : '';
  const visible = devices.filter(d=>!select.value || d.id===select.value);
  const online = visible.filter(d=>!d.error);
  const key = online.map(d=>d.id).join(',') + model.demo;
  if (lastScope !== key) history.length = 0;
  lastScope = key;
  const totals = {};
  for (const field of ['dl_info_speed','up_info_speed','dl_info_data','up_info_data']) {
    totals[field] = online.reduce((sum,d)=>sum + Number(d.transfer[field] || 0),0);
  }
  $('offline').textContent = visible.filter(d=>d.error).map(d=>d.name + ' · ' + d.error).join(' / ');
  $('connection').querySelector('span').textContent = model.demo ? '演示模式' : online.length + '/' + visible.length + ' 在线';
  $('health').textContent = model.demo ? '演示模式' : online.length + ' / ' + visible.length + ' 台在线';
  $('connection').dataset.state = online.length < visible.length ? 'error' : 'ok';
  document.querySelector('.live').lastChild.textContent = model.demo ? '演示' : online.length ? '实时' : '离线';
  if (!$('overview').hidden) {
    renderTransfer(model.demo ? model.transfer : totals,model.demo);
    const cards = model.demo ? [{name:'演示下载器',type:'qb',transfer:model.transfer}] : visible;
    $('fleet').replaceChildren(...cards.map(device=>{
      const button = document.createElement('button');
      button.className = 'device-card';
      button.innerHTML = '<b></b><span><strong></strong><small></small></span><span>›</span>';
      button.querySelector('b').textContent = device.type === 'tr' ? 'TR' : 'qB';
      button.querySelector('strong').textContent = device.name;
      button.querySelector('small').textContent = device.error ? '离线' :
        '↓ ' + formatted(device.transfer.dl_info_speed,true) + '　↑ ' + formatted(device.transfer.up_info_speed,true);
      button.onclick = () => {
        $('scope').value = device.id || '';
        $('folder').value = '';
        page = 1;
        location.hash = 'tasks';
      };
      return button;
    }));
  }
  renderTasks();
}
$('scope').onchange = () => {
  if (!$('tasks').hidden) {
    $('folder').value = '';
    requestPage();
  } else if (model) dashboard();
};
$('manage').onclick = () => manager();

function manager(entry = null) {
  editing = {action:'devices',entry};
  $('modal-title').textContent = entry ? '编辑下载器' : '管理下载器';
  $('modal-error').textContent = '';
  $('submit').hidden = false;
  $('submit').classList.remove('danger');
  $('submit').textContent = entry ? '保存修改' : '添加下载器';
  const content = $('modal-content');
  content.innerHTML = '<label class="field">下载器名称<input name="name" maxlength="50" required placeholder="例如 家庭 NAS"></label>' +
    '<label class="field">下载器类型<select name="type"><option value="qb">qBittorrent</option><option value="tr">Transmission</option></select></label>' +
    '<label class="field">服务地址<input type="url" required name="url" placeholder="http://192.168.100.200:8080"></label>' +
    '<label class="field">用户名<input name="username" autocomplete="off"></label>' +
    '<label class="field">密码<input type="password" name="password" autocomplete="new-password"></label>';
  const fields = $('form').elements;
  fields.namedItem('type').onchange = () => {
    fields.namedItem('url').placeholder = fields.namedItem('type').value === 'tr' ? 'http://192.168.100.200:9091' : 'http://192.168.100.200:8080';
  };
  if (entry) {
    for (const name of ['name','type','url','username']) fields.namedItem(name).value = entry[name];
    fields.namedItem('password').placeholder = '地址和类型未变时，留空保留原密码';
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'secondary';
    remove.textContent = '移除下载器';
    remove.onclick = () => {
      if (confirm('移除「' + entry.name + '」的连接？下载器中的任务和文件会保留。')) saveDevice(true);
    };
    content.append(remove);
  } else {
    const list = document.createElement('div');
    list.className = 'device-list';
    for (const d of model?.devices || []) {
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'secondary';
      edit.textContent = d.name + ' · ' + d.type.toUpperCase() + (d.error ? ' 离线' : ' 在线') + '　编辑 / 重命名';
      edit.onclick = () => manager(d);
      list.append(edit);
    }
    content.prepend(list);
  }
  if (!$('modal').open) $('modal').showModal();
  $('modal').scrollTop = 0;
}

async function saveDevice(remove = false) {
  if ($('submit').disabled) return;
  const body = new URLSearchParams(new FormData($('form')));
  if (editing.entry) body.set('id',editing.entry.id);
  if (remove) body.set('remove','1');
  $('submit').disabled = true;
  try {
    await update('devices',body);
    $('modal').close();
    toast(remove ? '已移除连接' : '下载器配置已保存');
  } catch (error) { $('modal-error').textContent = error.message; }
  finally { $('submit').disabled = false; }
}

function ratioText(value) {
  if (value === -2) return '∞';
  return value >= 0 && value != null ? Number(value).toFixed(2) : '—';
}

let detailRequest;
function openInsight(task) {
  $('taskName').textContent = task.name;
  $('insight').showModal();
  const buttons = $('insight').querySelectorAll('[data-section]');
  for (const button of buttons) {
    button.onclick = async () => {
      detailRequest?.abort();
      detailRequest = new AbortController();
      const {signal} = detailRequest;
      const section = button.dataset.section;
      for (const tab of buttons) tab.setAttribute('aria-pressed',String(tab === button));
      const facts = $('facts');
      facts.replaceChildren();
      function line(label,value) {
        const row = document.createElement('div');
        const key = document.createElement('span');
        const text = document.createElement('strong');
        key.textContent = label;
        text.textContent = value;
        row.append(key,text);
        facts.append(row);
      }
      if (section === 'general') {
        const progress = document.createElement('progress');
        progress.max = 1;
        progress.value = task.progress || 0;
        facts.append(progress);
        line(status(task)[1],(task.progress*100).toFixed(1)+'%');
        line('总大小',formatted(task.size));
        line('下载速度',formatted(task.dlspeed,true));
        line('上传速度',formatted(task.upspeed,true));
        line('已下载',task.downloaded == null ? '—' : formatted(task.downloaded));
        line('已上传',task.uploaded == null ? '—' : formatted(task.uploaded));
        line('分享率',ratioText(task.ratio));
        if (task.eta > 0 && task.eta < 8640000) line('预计剩余',Math.ceil(task.eta/60)+' 分钟');
        line('站点',task.site || '站点未知');
        line('保存位置',task.save_path || '默认目录');
        if (task.added_on > 0) line('添加时间',dateFormat.format(task.added_on*1000));
        return;
      }
      facts.textContent = '加载中…';
      try {
        const items = await api('detail',new URLSearchParams({hash:task.hash,section}),task.device,signal);
        if (signal.aborted) return;
        facts.textContent = items.length ? '' : '暂无记录';
        for (const item of items) {
          if (section === 'trackers') line(item.name,'');
          else {
            const info = section === 'files' ? formatted(item.size) :
              '↓ '+formatted(item.down,true)+'  ↑ '+formatted(item.up,true);
            line(item.name,info+' · '+((item.progress || 0)*100).toFixed(1)+'%');
          }
        }
      } catch (error) { if (!signal.aborted) facts.textContent = error.message; }
    };
  }
  buttons[0].click();
}
$('exitDetail').onclick = () => $('insight').close();
$('insight').onclose = () => detailRequest?.abort();
