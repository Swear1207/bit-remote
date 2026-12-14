import { createServer } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { registry, manage, transmission } from './clients.mjs';
const env = process.env;
const base = env.QBIT_URL && new URL(env.QBIT_URL.replace(/\/+$/, '') + '/');
const host = env.HOST || '127.0.0.1';
if (base && (!['http:', 'https:'].includes(base.protocol) || base.search || base.hash || base.username || base.password)) {
  throw new Error('QBIT_URL 必须是 qBittorrent WebUI 的 HTTP(S) 地址');
}
if ((base || !['127.0.0.1', '::1', 'localhost'].includes(host)) && !env.BIT_PASSWORD) {
  throw new Error('接入真实下载器或监听局域网时必须设置 BIT_PASSWORD');
}

const assets = new Map(await Promise.all([
  ['/', 'index.html', 'text/html; charset=utf-8'],
  ['/style.css', 'style.css', 'text/css; charset=utf-8'],
  ['/app.js', 'app.js', 'text/javascript; charset=utf-8'],
  ['/icon.svg', 'icon.svg', 'image/svg+xml']
].map(async ([path, file, type]) => [path, { type, body: await readFile(new URL('public/' + file, import.meta.url)) }])));

const digest = (value) => createHash('sha256').update(value).digest();
const password = env.BIT_PASSWORD && digest('Basic ' + Buffer.from('bit:' + env.BIT_PASSWORD).toString('base64'));
const mib = 1024 ** 2;
const demo = [
  ['ubuntu-24.04.2-desktop-amd64.iso', 5.9, .68, 'downloading', 8.24, .46],
  ['debian-12.10.0-amd64-DVD-1.iso', 3.7, .32, 'downloading', 4.12, .21],
  ['Blender Open Movies', 2.4, 1, 'uploading', 0, 1.32],
  ['Fedora-Workstation-Live-42.iso', 2.1, .47, 'stoppedDL', 0, 0]
].map(([name, size, progress, state, down, up], index) => ({
  hash: index.toString(16).padStart(40, '0'), name, size: size * 1024 ** 3,
  site: 'tracker.example.org',
  save_path: index === 2 ? '/downloads/video' : '/downloads/linux',
  added_on: Math.floor(Date.now()/1000) - index * 345600,
  uploaded:size*1024**3*progress*.32,downloaded:size*1024**3*progress,ratio:.32,
  progress, state, dlspeed: down * mib, upspeed: up * mib
}));

function qbClient(config) {
const base = new URL(config.url);
const env = { QBIT_USER: config.username, QBIT_PASSWORD: config.password };
let session;
let loginPending;
async function login() {
  const reply = await upstream('auth/login', new URLSearchParams({
    username: env.QBIT_USER || 'admin', password: env.QBIT_PASSWORD || ''
  }));
  const cookie = reply.headers.getSetCookie().map(item => item.split(';')[0]).join('; ');
  if (!reply.ok || (await reply.text()).trim() !== 'Ok.' || !cookie) {
    throw new Error('qBittorrent 登录失败，请检查地址和账号设置');
  }
  return cookie;
}

function upstream(path, body, cookie = '') {
  return fetch(new URL('api/v2/' + path, base), {
    method: body ? 'POST' : 'GET', body, redirect: 'error',
    headers: { cookie, Referer: base.href, Origin: base.origin },
    signal: AbortSignal.timeout(8000)
  });
}

async function request(path, body, retried = false) {
  if (!session) {
    loginPending ??= login().finally(() => { loginPending = null; });
    session = await loginPending;
  }
  const cookie = session;
  const response = await upstream(path, body, cookie);
  if ([401, 403].includes(response.status) && !retried) {
    if (session === cookie) session = undefined;
    return request(path, body, true);
  }
  return response;
}

return {request};
}

function send(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}

async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 8 * mib) throw Object.assign(new Error('请求大小超过 8 MB'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function snapshot(client, includeTasks) {
  if (!client) {
    const wave = 1 + Math.sin(Date.now() / 5300) * .17;
    const sum = (key) => demo.reduce((total, task) => total + task[key], 0);
    return { demo: true, tasks: includeTasks ? demo : undefined, transfer: {
      dl_info_speed: sum('dlspeed') * wave, up_info_speed: sum('upspeed') / wave,
      dl_info_data: 32.8 * 1024 ** 3, up_info_data: 18.6 * 1024 ** 3
    } };
  }
  if (client.type === 'tr') return transmission(client, 'status', {includeTasks});
  const {request} = client.api;
  const replies = await Promise.all([request('transfer/info'), includeTasks ? request('torrents/info') : null]);
  if (replies.some(reply => reply && !reply.ok)) throw new Error('无法读取 qBittorrent 传输数据');
  const [transfer, tasks] = await Promise.all(replies.map(reply => reply?.json()));
  return { demo: false, transfer, tasks };
}

async function add(req, buffer, client) {
  const form = await new Request('http://localhost', {
    method: 'POST', headers: { 'Content-Type': req.headers['content-type'] }, body: buffer
  }).formData().catch(() => null);
  const urls = String(form?.get('urls') ?? '').trim().split(/\r?\n/).map(url => url.trim()).filter(Boolean);
  const file = form?.get('torrents');
  const path = String(form?.get('savepath') || '').trim();
  if (path && (!/^(?:\/|[a-z]:[\\/]|\\\\)/i.test(path) || /[\r\n\0]/.test(path))) {
    throw Object.assign(new Error('请填写下载器内的绝对路径，例如 /downloads/video'), {status:400});
  }
  if ((!urls.length && !file?.size) || urls.some(url => !/^(magnet:\?xt=|https?:\/\/\S+$)/i.test(url)) ||
      (file?.size && !file.name.toLowerCase().endsWith('.torrent'))) {
    throw Object.assign(new Error('请输入有效的磁力或 HTTP(S) 链接，或选择 .torrent 文件'), { status: 400 });
  }
  if (!client) {
    const names = urls.map(url => {
      const parsed = new URL(url);
      return parsed.searchParams.get('dn') || (parsed.protocol === 'magnet:' ? '磁力任务' : parsed.pathname.split('/').pop()) || parsed.hostname;
    });
    if (file?.size) names.push(file.name);
    for (const name of names) demo.unshift({
      hash: createHash('sha1').update(crypto.randomUUID()).digest('hex'), name,
      save_path: path || "/downloads", added_on: Math.floor(Date.now()/1000), size: 0, progress: 0, state: 'metaDL', dlspeed: 0, upspeed: 0
    });
    return;
  }
  if (client.type === 'tr') return transmission(client, 'add', {urls,file,path});
  const {request} = client.api;
  const payload = new FormData();
  if (path) {
    payload.set('savepath', path);
    payload.set('autoTMM', 'false');
  }
  if (urls.length) payload.set('urls', urls.join('\n'));
  if (file?.size) payload.set('torrents', file);
  const reply = await request('torrents/add', payload);
  if (!reply.ok || (await reply.text()).trim() === 'Fails.') throw new Error('qBittorrent 未能添加任务');
}

async function action(path, buffer, client) {
  const hash = new URLSearchParams(buffer.toString()).get('hash');
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(hash ?? '')) {
    throw Object.assign(new Error('无效的种子编号'), { status: 400 });
  }
  if (path === 'delete' || path === 'check') {
    const info = await removalInfo(client,hash);
    if (path === 'check') return info;
    if (new URLSearchParams(buffer.toString()).get('confirmation') !== info.token) {
      throw Object.assign(Error('关联任务或在线状态已变化，请关闭后重新确认'),{status:409});
    }
  }
  if (!client) {
    const index = demo.findIndex(task => task.hash === hash);
    if (index < 0) throw Object.assign(new Error('任务不存在'), { status: 404 });
    const task = demo[index];
    if (path === 'delete') demo.splice(index, 1);
    else if (path === 'reannounce') return;
    else if (path === 'recheck') {
      const previous = task.state;
      task.state = 'checkingDL';
      setTimeout(() => { if (task.state === 'checkingDL') task.state = previous; },4000);
    } else {
      const complete = task.progress >= 1;
      task.state = path === 'stop' ? (complete ? 'stoppedUP' : 'stoppedDL') : (complete ? 'uploading' : 'downloading');
      if (path === 'force') task.state = complete ? 'forcedUP' : 'forcedDL';
      task.dlspeed = path === 'start' && !complete ? 3.2 * mib : 0;
      task.upspeed = path === 'start' ? .25 * mib : 0;
    }
    return;
  }
  return sendCommand(client,path,[hash]);
}

async function sendCommand(client,path,hashes) {
  if (client.type === 'tr') return transmission(client,path,{hashes});
  const {request} = client.api;
  const body = new URLSearchParams({ hashes: hashes.join('|') });
  if (path === 'force') {
    path = 'setForceStart';
    body.set('value','true');
  }
  if (path === 'delete') body.set('deleteFiles', 'false');
  let reply = await request('torrents/' + path, body);
  if (reply.status === 404 && ['start','stop'].includes(path)) reply = await request('torrents/' + (path === 'stop' ? 'pause' : 'resume'), body);
  if (!reply.ok) throw new Error('qBittorrent 未能执行任务操作');
}

const devices = registry(qbClient);
const summary = ({id,name,type,url,username}) => ({id,name,type,url,username});
async function overview(includeTasks) {
  const clients = [...devices.values()];
  if (!clients.length) return {...await snapshot(null, includeTasks), devices: []};
  const results = await Promise.all(clients.map(async client => {
    try {
      const data = await snapshot(client, includeTasks);
      return {...summary(client), transfer:data.transfer, tasks:data.tasks?.map(task => {
        const {tracker,trackers,...fields} = task;
        return {...fields,site:siteNames(task),device:client.id};
      })};
    } catch (error) {
      return {...summary(client),error:error.message === 'fetch failed' ? '连接失败，请检查地址' : error.message,tasks:[]};
    }
  }));
  return {demo:false, devices:results.map(({tasks,...info})=>info),tasks:includeTasks ? results.flatMap(d=>d.tasks) : undefined};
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

function frequentPaths(tasks) {
  const counts = new Map();
  for (const task of tasks) {
    const path = task.save_path;
    if (path) counts.set(path,(counts.get(path) || 0) + 1);
  }
  return [...counts.keys()].sort((a,b)=>counts.get(b)-counts.get(a));
}

function filterTasks(tasks, params) {
  const selected = params.get('state') || 'all';
  const query = (params.get('query') || '').trim().toLowerCase();
  const activity = (params.get('activity') || '');
  const folder = (params.get('folder') || '');
  const days = Number((params.get('period') || ''));
  const cutoff = Date.now()/1000 - days * 86400;
  const order = (params.get('sort') || '');
  const matches = tasks.filter(task => {
    if (selected === 'sending') {
      if (!(task.upspeed > 0)) return false;
    } else if (selected !== 'all' && status(task)[0] !== selected) return false;
    if (activity === 'down' && !(task.dlspeed > 0)) return false;
    if (activity === 'up' && !(task.upspeed > 0)) return false;
    if (activity === 'idle' && (task.upspeed || task.dlspeed)) return false;
    if (folder && task.save_path !== folder) return false;
    if (days && !(task.added_on >= cutoff)) return false;
    return !query || (task.name + ' ' + task.site + ' ' + (task.save_path || '')).toLowerCase().includes(query);
  });
  if (order === 'save_path') matches.sort((a,b)=>(a.save_path || '').localeCompare(b.save_path || ''));
  else if (order === 'oldest') matches.sort((a,b)=>(a.added_on || Infinity)-(b.added_on || Infinity));
  else if (['added_on','dlspeed','upspeed','size','progress'].includes(order)) matches.sort((a,b)=>(b[order] || 0)-(a[order] || 0));
  return matches;
}

function siteNames(task) {
  const hosts = new Set();
  const urls = [task.tracker,...(task.trackers || []).map(t=>t.announce)];
  for (const url of urls) {
    if (!url) continue;
    try {
      const host = new URL(url).hostname;
      if (host) hosts.add(host);
    } catch {}
  }
  return [...hosts].join('、') || '站点未知';
}

function indexSeeds(tasks) {
  const index = new Map();
  const keys = new Map();
  for (const task of tasks) {
    const name = String(task.name || '').trim().toLowerCase();
    const size = task.total_size || task.size;
    const path = task.content_path || (task.save_path && name ? task.save_path + '/' + task.name : '');
    const values = [];
    if (path) values.push('path:' + path.replaceAll('\\','/').replace(/\/+/g,'/').replace(/\/$/,''));
    if (size > 0 && name) values.push('name:' + size + ':' + name);
    keys.set(task,values);
    for (const key of values) {
      if (!index.has(key)) index.set(key,[]);
      index.get(key).push(task);
    }
  }
  return task => {
    const related = new Set();
    for (const key of keys.get(task)) {
      for (const item of index.get(key)) if (item !== task) related.add(item);
    }
    return [...related];
  };
}

async function removalInfo(client,hash) {
  const data = await taskSnapshot(true);
  const task = data.tasks.find(t=>t.device === client?.id && t.hash === hash);
  if (!task) throw Object.assign(Error('无法核实任务，请检查下载器连接并刷新'),{status:409});
  const related = data.related(task).map(item=>({
    device:data.devices.find(d=>d.id===item.device)?.name || '演示',
    name:item.name, site:item.site, path:item.save_path, hash:item.hash
  })).sort((a,b)=>a.hash.localeCompare(b.hash));
  const offline = data.devices.filter(d=>d.error).map(d=>d.name);
  const signature = JSON.stringify([client?.id,hash,task.name,task.save_path,task.site,related,offline]);
  return {related,offline,site:task.site,token:createHash('sha256').update(signature).digest('hex')};
}

let taskCache;
function taskSnapshot(force) {
  if (!taskCache || force || Date.now() >= taskCache.expires) {
    const entry = {expires:Infinity};
    entry.data = overview(true).then(data => {
      entry.expires = Date.now() + 2500;
      const groups = new Map();
      for (const task of data.tasks) {
        const id = task.device || 'demo';
        if (!groups.has(id)) groups.set(id,[]);
        groups.get(id).push(task);
      }
      const common = {};
      for (const [id,items] of groups) common[id] = frequentPaths(items).slice(0,10);
      return {...data, common, related:indexSeeds(data.tasks)};
    }).catch(error => {
      entry.expires = 0;
      throw error;
    });
    taskCache = entry;
  }
  return taskCache.data;
}

async function taskPage(params, selectionOnly) {
  const data = await taskSnapshot(params.has('force'));
  const device = params.get('device');
  const all = data.devices.some(d=>d.id===device) ? data.tasks.filter(t=>t.device===device) : data.tasks;
  const matches = filterTasks(all,params);
  if (selectionOnly) {
    if (device && !data.devices.some(d=>d.id===device)) throw Error('下载器已变更，请刷新');
    return {keys:matches.map(t=>(t.device || '') + ':' + t.hash)};
  }
  const continuous = params.get('pageSize') === 'all';
  const requested = Number(params.get('pageSize'));
  const pageSize = continuous ? 100 : [50,500,1000].includes(requested) ? requested : 50;
  const pages = continuous ? 1 : Math.max(1,Math.ceil(matches.length / pageSize));
  const page = Math.min(pages,Math.max(1,parseInt(params.get('page'),10) || 1));
  const offset = continuous
    ? Math.max(0,Math.min(parseInt(params.get('offset'),10) || 0,matches.length-pageSize))
    : (page-1)*pageSize;
  const tasks = matches.slice(offset,offset+pageSize).map(task => {
    const {hash,name,state,size,progress,dlspeed,upspeed,device,save_path,added_on} = task;
    return {hash,name,state,size,progress,dlspeed,upspeed,device,save_path,added_on,eta:task.eta,ratio:task.ratio,uploaded:task.uploaded,downloaded:task.downloaded,site:task.site,crossCount:data.related(task).length};
  });
  return {...data,tasks,page,pages,offset,continuous,total:all.length,matched:matches.length,folders:frequentPaths(all).sort()};
}

async function detail(client,body) {
  const params = new URLSearchParams(body.toString());
  const section = params.get('section');
  const hash = params.get('hash');
  if (!['files','trackers','peers'].includes(section) || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(hash || ''))
    throw Object.assign(Error('无效的任务参数'),{status:400});
  let items;
  if (!client) {
    const t = demo.find(item=>item.hash===hash);
    if (!t) throw Error('任务不存在');
    if (section === 'files') return [{name:t.name,size:t.size,progress:t.progress}];
    return section === 'trackers' ? [{name:t.site || '站点未知'}] : [];
  }
  if (client.type === 'tr') {
    items = await transmission(client,'detail',{hash,section});
  } else {
    const route = section === 'peers' ? 'sync/torrentPeers' : 'torrents/'+section;
    const reply = await client.api.request(route+'?hash='+hash);
    if (!reply.ok) throw Error('读取详情失败');
    const data = await reply.json();
    items = section === 'peers' ? Object.values(data.peers || {}) : data;
  }
  if (section === 'files') return items.map(f=>({
    name:f.name,size:f.size ?? f.length,progress:f.progress ?? f.bytesCompleted/(f.length || 1)
  }));
  if (section === 'trackers') {
    const hosts = items.map(t=>siteNames({tracker:t.announce || t.url})).filter(host=>host!=='站点未知');
    return [...new Set(hosts)].map(name=>({name}));
  }
  return items.map(p=>({name:p.clientName || p.client || '未知客户端',progress:p.progress,
    down:p.rateToClient ?? p.dl_speed,up:p.rateToPeer ?? p.up_speed}));
}

async function batch(buffer) {
  const {command,keys} = JSON.parse(buffer.toString());
  if (!['start','stop','force','reannounce','recheck'].includes(command) || !Array.isArray(keys) || !keys.length)
    throw Object.assign(Error('请选择任务和操作'),{status:400});
  const groups = new Map();
  for (const key of new Set(keys)) {
    if (typeof key !== 'string' || !/^[a-z0-9-]*:(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(key))
      throw Object.assign(Error('任务编号无效'),{status:400});
    const [id,hash] = key.split(':');
    if (!groups.has(id)) groups.set(id,[]);
    groups.get(id).push(hash);
  }
  const failed = [];
  const errors = new Set();
  await Promise.all([...groups].map(async ([id,hashes])=>{
    const client = devices.get(id);
    for (let i=0; i<hashes.length; i+=200) {
      const chunk = hashes.slice(i,i+200);
      try {
        if (client) await sendCommand(client,command,chunk);
        else if (!devices.size && !id) {
          for (const hash of chunk) await action(command,new URLSearchParams({hash}));
        } else throw Error('下载器已移除');
      } catch (error) {
        failed.push(...hashes.slice(i).map(hash=>id+':'+hash));
        errors.add((client?.name || '任务') + ' · ' + error.message);
        break;
      }
    }
  }));
  taskCache = null;
  return {failed,errors:[...errors]};
}

createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  if (password && !timingSafeEqual(password, digest(req.headers.authorization || ''))) {
    res.setHeader('WWW-Authenticate', 'Basic realm="bit remote", charset="UTF-8"');
    return send(res, 401, { error: '请登录' });
  }
  const path = req.url?.split('?')[0];
  try {
    if (req.method === 'GET' && assets.has(path)) {
      const asset = assets.get(path);
      res.writeHead(200, { 'Content-Type': asset.type });
      return res.end(asset.body);
    }
    if (req.method === 'GET' && ['/api/tasks','/api/selection'].includes(path)) {
      return send(res,200,await taskPage(new URL(req.url,'http://localhost').searchParams,path === '/api/selection'));
    }
    if (req.method === 'GET' && ['/api/status','/api/overview'].includes(path)) {
      return send(res, 200, await overview(path === '/api/status'));
    }
    if (req.method === 'POST' && /^\/api\/(add|start|stop|check|delete|devices|batch|detail)$/.test(path)) {
      if (req.headers['x-bit-action'] !== '1' || req.headers['sec-fetch-site'] === 'cross-site') {
        return send(res, 403, { error: '只接受本页面发起的操作' });
      }
      const body = await readBody(req);
      if (path === '/api/batch') return send(res,200,await batch(body));
      if (path === '/api/devices') {
        if (!password) return send(res,403,{error:'请先在服务端设置 BIT_PASSWORD 并重启'});
        manage(devices,body,qbClient);
        taskCache = null;
        return send(res,200,{ok:true});
      }
      const id = req.headers['x-device'];
      const client = devices.get(id);
      if (!client && (devices.size || id)) return send(res,409,{error:'请重新选择下载器'});
      if (path === '/api/detail') return send(res,200,await detail(client,body));
      if (path === '/api/check') return send(res,200,await action('check',body,client));
      if (path === '/api/add') await add(req, body, client);
      else await action(path.slice(5), body, client);
      taskCache = null;
      return send(res, 200, { ok: true });
    }
    send(res, 404, { error: '页面不存在' });
  } catch (error) {
    const message = error.message === 'fetch failed' || error.name === 'TimeoutError'
      ? '无法连接 qBittorrent WebUI，请检查下载器地址和网络' : error.message;
    if (!res.destroyed) send(res, error.status || 502, { error: message });
  }
}).listen(Number(env.PORT || 43127), host, () => {
  console.log('bit远程助手 · ' + (devices.size ? '多下载器' : '演示模式') + ' · ' + host);
});
