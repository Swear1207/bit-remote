import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

const dir = process.env.DATA_DIR || './data';
const file = dir + '/devices.json';
const invalid = message => Object.assign(new Error(message), {status:400});

function device(input, previous, qbClient) {
  const {type, username = '', name} = input;
  if (!['qb','tr'].includes(type) || !name?.trim()) throw invalid('请填写下载器名称和类型');
  let url;
  try { url = new URL(input.url); } catch { throw invalid('请输入含 http:// 或 https:// 的地址'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw invalid('地址中请勿包含账号、密码或查询参数');
  url.pathname = url.pathname.replace(/\/+$/, '') + '/';
  const keep = previous && previous.url === url.href && previous.type === type && !input.clear;
  const value = {id:previous?.id || randomUUID(), name:name.trim(), type, url:url.href, username,
    password:input.password || (keep ? previous.password : '')};
  if (type === 'qb') value.api = qbClient(value);
  return value;
}

export function registry(qbClient) {
  const devices = new Map();
  if (existsSync(file)) {
    if (!process.env.BIT_PASSWORD) throw Error('请设置 BIT_PASSWORD');
    for (const entry of JSON.parse(readFileSync(file,'utf8'))) {
      devices.set(entry.id, device(entry,entry,qbClient));
    }
  } else if (process.env.QBIT_URL) {
    const entry = device({name:'qBittorrent', type:'qb',url:process.env.QBIT_URL,
      username:process.env.QBIT_USER || 'admin',password:process.env.QBIT_PASSWORD},null,qbClient);
    devices.set(entry.id,entry);
  }
  return devices;
}

export function manage(devices,body,qbClient) {
  const input = Object.fromEntries(new URLSearchParams(body.toString()));
  const previous = devices.get(input.id);
  if (input.id && !previous) throw invalid('下载器已移除，请刷新');
  const next = new Map(devices);
  if (input.remove && previous) next.delete(input.id);
  else {
    const entry = device(input,previous,qbClient);
    next.set(entry.id,entry);
  }
  mkdirSync(dir,{recursive:true,mode:0o700});
  const records = [...next.values()].map(({api,token,...entry})=>entry);
  writeFileSync(file+'.tmp', JSON.stringify(records),{mode:0o600});
  renameSync(file+'.tmp',file);
  devices.clear();
  for (const [id,entry] of next) devices.set(id,entry);
}

async function rpc(client, method, args = {}, retry = true) {
  const url = new URL(client.url);
  if (url.pathname === '/') url.pathname = '/transmission/rpc';
  else url.pathname = url.pathname.replace(/\/$/,'');
  const headers = {'Content-Type':'application/json','X-Transmission-Session-Id':client.token || ''};
  if (client.username || client.password)
    headers.Authorization = 'Basic ' + Buffer.from(client.username + ':' + client.password).toString('base64');
  const response = await fetch(url,{method:'POST',headers,redirect:'error',signal:AbortSignal.timeout(6500),
    body:JSON.stringify({method,arguments:args})});
  if (response.status === 409 && retry) {
    client.token = response.headers.get('X-Transmission-Session-Id');
    return rpc(client,method,args,false);
  }
  if (!response.ok) throw Error('Transmission 请求失败 HTTP ' + response.status);
  const result = await response.json();
  if (result.result !== 'success') throw Error(result.result || 'Transmission RPC 错误');
  return result.arguments;
}

export async function transmission(client, action, options = {}) {
  if (action === 'detail') {
    const field = options.section;
    const list = await rpc(client,'torrent-get',{ids:[options.hash],fields:[field]});
    if (!list.torrents.length) throw Error('任务已移除');
    return list.torrents[0][field];
  }
  if (action === 'status') {
    const fields = ['eta','uploadedEver','downloadedEver','uploadRatio','trackers','downloadDir','addedDate','hashString','name','totalSize','percentDone','status','rateDownload','rateUpload','error'];
    const [stats,list] = await Promise.all([rpc(client,'session-stats'),options.includeTasks ? rpc(client,'torrent-get',{fields}) : null]);
    const states = ['stoppedDL','checkingDL','checkingDL','queuedDL','downloading','queuedUP','uploading'];
    return {transfer:{dl_info_speed:stats.downloadSpeed, up_info_speed:stats.uploadSpeed,
      dl_info_data:stats['current-stats'].downloadedBytes, up_info_data:stats['current-stats'].uploadedBytes},
      tasks:list?.torrents.map(t=>({eta:t.eta,uploaded:t.uploadedEver,downloaded:t.downloadedEver,ratio:t.uploadRatio,trackers:t.trackers,save_path:t.downloadDir,added_on:t.addedDate,hash:t.hashString,name:t.name,size:t.totalSize,progress:t.percentDone,
        state:t.error === 3 && t.status !== 0 ? 'error' :
          states[t.status],dlspeed:t.rateDownload,upspeed:t.rateUpload}))};
  }
  if (action === 'add') {
    const jobs = options.urls.map(filename=>({filename}));
    if (options.file?.size) jobs.push({metainfo:Buffer.from(await options.file.arrayBuffer()).toString('base64')});
    let done = 0;
    for (const job of jobs) {
      try {
        if (options.path) job['download-dir'] = options.path;
        const result = await rpc(client,'torrent-add',job);
        if (result['torrent-duplicate']) throw Error('任务已存在');
        done++;
      } catch (error) { throw Error('已添加 ' + done + ' 个，后续任务中断。' + error.message); }
    }
    return;
  }
  const args = {ids:options.hashes || [options.hash]};
  if (action === 'force') return rpc(client,'torrent-start-now',args);
  if (action === 'recheck') return rpc(client,'torrent-verify',args);
  if (action === 'delete') args['delete-local-data'] = false;
  await rpc(client,action === 'delete' ? 'torrent-remove' : 'torrent-'+action,args);
}
