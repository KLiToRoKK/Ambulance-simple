'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {isIP} = require('node:net');
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const modes = ['standard','incognito'];
const types = ['socks','vless','naive','hysteria2'];
const invalid = () => { throw Error('Некорректные данные профилей. Файл не изменён.'); };

function parseProfiles(text) {
  const rows = JSON.parse(text);
  if (!Array.isArray(rows)) invalid();
  const ids = new Set();
  return rows.map(p => {
    if (!p || typeof p.id !== 'string' || !uuid.test(p.id) ||
        ids.has(p.id.toLowerCase()) || ![undefined,1].includes(p.schema) ||
        ![undefined,false,true].includes(p.pendingRemoval)) invalid();
    ids.add(p.id.toLowerCase());
    // Older versions asked permission for the Recycle Bin only.
    if (p.pendingRemoval) {
      if (p.deletion === 'permanent' && p.schema === 1 &&
          Object.keys(p).every(k=>['schema','id','pendingRemoval','deletion'].includes(k))) return p;
      if (p.deletion !== undefined || typeof p.name !== 'string' || !types.includes(p.type) ||
          p.secret !== undefined || p.seed !== undefined) invalid();
      return {id:p.id,name:p.name,type:p.type,pendingRemoval:true};
    }
    if (p.deletion !== undefined || !types.includes(p.type) ||
        typeof p.name !== 'string' || !p.name.trim() || p.name.length>80 ||
        !Number.isInteger(p.seed) || p.seed<1 || p.seed>2147483646 ||
        (p.mode !== undefined && !modes.includes(p.mode)) ||
        ![undefined,1].includes(p.hardwareVersion) ||
        typeof p.secret!=='string' || !p.secret || p.secret.length>65536 ||
        Buffer.from(p.secret,'base64').toString('base64')!==p.secret) invalid();
    const clean = {schema:1,id:p.id,name:p.name,type:p.type,seed:p.seed,mode:p.mode||'standard',
      hardwareVersion:p.hardwareVersion,secret:p.secret};
    const r=p.region;
    if (!p.endpoint && r && typeof r.ip==='string' && isIP(r.ip) &&
        typeof r.country==='string' && /^[A-Z]{2}$/.test(r.country) && r.country!=='XX' &&
        Number.isSafeInteger(r.checkedAt) && r.checkedAt>0) {
      clean.region={ip:r.ip,country:r.country,checkedAt:r.checkedAt,
        region:typeof r.region==='string'?r.region.slice(0,100):''};
      if (typeof r.timezone==='string' && r.timezone.length<100) {
        try {
          clean.region.timezone=new Intl.DateTimeFormat('en',{timeZone:r.timezone}).resolvedOptions().timeZone;
          if (Number.isSafeInteger(r.timezoneCheckedAt) && r.timezoneCheckedAt>0)
            clean.region.timezoneCheckedAt=r.timezoneCheckedAt;
        } catch {}
      }
    }
    return clean;
  });
}
function safeDirectory(dir) {
  const stat=fs.lstatSync(dir,{throwIfNoEntry:false});
  if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) throw Error('Недопустимый каталог профиля.');
  return !!stat;
}
function profileHome(root,id) {
  if (typeof id!=='string' || !uuid.test(id)) invalid();
  const profiles=path.resolve(root,'profiles');
  safeDirectory(profiles);
  const home=path.join(profiles,id);
  safeDirectory(home);
  return home;
}
function createStore(root) {
  const file=path.join(root,'profiles.json');
  const backups=[1,2,3].map(n=>file+'.bak'+n);
  function load() {
    if (!fs.existsSync(file)) {
      if (backups.some(f=>fs.existsSync(f)) || fs.existsSync(file+'.tmp')) invalid();
      return [];
    }
    return parseProfiles(fs.readFileSync(file,'utf8'));
  }
  function atomic(dest,text) {
    const tmp=dest+'.tmp';
    try {
      fs.rmSync(tmp,{force:true});
      fs.writeFileSync(tmp,text,{flag:'wx',mode:0o600,flush:true});
      fs.renameSync(tmp,dest);
    } finally { try { fs.rmSync(tmp,{force:true}); } catch {} }
  }
  function save(records,kind='cache') {
    const next=parseProfiles(JSON.stringify([...records.values()],(k,v)=>
      ['checkToken','regionFailed'].includes(k)?undefined:v));
    if (kind==='edit' && fs.existsSync(file)) {
      const previous=load();
      for(let i=backups.length-1;i>0;i--) {
        if(fs.existsSync(backups[i-1])) fs.renameSync(backups[i-1],backups[i]);
      }
      atomic(backups[0],JSON.stringify(previous.filter(p=>!p.pendingRemoval)));
    }
    atomic(file,JSON.stringify(next));
  }
  function purge(id) {
    // Delete a damaged backup rather than leave recoverable profile data inside it.
    for(const f of backups) {
      fs.rmSync(f+'.tmp',{force:true});
      if(!fs.existsSync(f)) continue;
      let rows;
      try {rows=parseProfiles(fs.readFileSync(f,'utf8'));}
      catch (err) {if(err.code) throw err; fs.unlinkSync(f);continue;}
      const keep=rows.filter(p=>p.id.toLowerCase()!==id.toLowerCase());
      if(keep.length!==rows.length) {
        if(keep.length) atomic(f,JSON.stringify(keep));
        else fs.unlinkSync(f);
      }
    }
  }
  async function erase(id) {
    const dir=profileHome(root,id);
    purge(id);
    if (safeDirectory(dir)) await fs.promises.rm(dir,{recursive:true,force:true,maxRetries:3,retryDelay:150});
  }
  return {load,save,erase};
}
const owner='.ambulance-session';
function markPrivate(dir,pid) {
  fs.writeFileSync(path.join(dir,owner),String(pid),{flush:true});
}
async function cleanPrivate(home) {
  if(!safeDirectory(home))return;
  for(const name of fs.readdirSync(home)) {
    if(!/^private-[a-z0-9]{6}$/i.test(name))continue;
    const dir=path.join(home,name);
    if(!safeDirectory(dir)) continue;
    const file=path.join(dir,owner);
    if(!fs.lstatSync(file,{throwIfNoEntry:false})?.isFile())continue;
    const pid=Number(fs.readFileSync(file,'utf8'));
    if(!Number.isSafeInteger(pid)||pid<=0)continue;
    try {process.kill(pid,0);continue;} catch(err) {if(err.code!=='ESRCH')continue;}
    try {await fs.promises.rm(dir,{recursive:true,force:true,maxRetries:2});}
    catch(err){if(safeDirectory(dir))markPrivate(dir,pid);throw err;}
  }
}
module.exports={createStore,profileHome,parseProfiles,markPrivate,cleanPrivate,safeDirectory};
