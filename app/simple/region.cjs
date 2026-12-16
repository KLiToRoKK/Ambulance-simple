const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {isIP}=require('node:net');
const path=require('node:path');
const run=promisify(execFile);
const {setTimeout:delay}=require('node:timers/promises');
const CHECK_LIMIT_MS=15000;
const timeoutMessage='За 15 секунд не удалось подтвердить HTTPS через прокси. Повторите попытку.';
const failureMessage='Не удалось подтвердить HTTPS через прокси. Проверьте подключение.';

function regionResult(ip,country,region='',zone){
  if(typeof ip!=='string'||!isIP(ip)||typeof country!=='string'||!/^[A-Z]{2}$/.test(country)||country==='XX')
    throw Error('Нет региона.');
  let timezone;
  if(typeof zone==='string' && zone.length<100){
    try { timezone=new Intl.DateTimeFormat('en',{timeZone:zone}).resolvedOptions().timeZone; } catch {}
  }
  return {ip,country,timezone,region:typeof region==='string'?region.slice(0,100):'',checkedAt:Date.now()};
}

async function lookupRegion(port,parent,{launch=false,deadline=performance.now()+CHECK_LIMIT_MS}={}){
  if(!Number.isInteger(port)||port<1||port>65535)throw Error('Нет подключения.');
  parent.throwIfAborted();
  const remaining=()=>Math.ceil(deadline-performance.now());
  if(remaining()<=0)throw Error(timeoutMessage);
  const controller=new AbortController();
  const signal=AbortSignal.any([parent,controller.signal]);
  let expired=false, partial, trace, connected=false;
  const timer=setTimeout(()=>{expired=true;controller.abort();},remaining());
  const curl=path.join(process.env.SystemRoot,'System32','curl.exe');
  async function get(url,statusOnly=false){
    signal.throwIfAborted();
    const ms=remaining();
    if(ms<=0){expired=true;throw Error(timeoutMessage);}
    const args=['--disable','--silent','--fail','--max-time',String(ms/1000),'--max-filesize','32768',
      '--proxy','http://127.0.0.1:'+port,'--noproxy','','--user-agent','Ambulance-simple/0.1'];
    if(statusOnly)args.push('--output','NUL','--write-out','%{http_code}');
    try{
      const {stdout}=await run(curl,[...args,url],{windowsHide:true,maxBuffer:32768,signal});
      signal.throwIfAborted();
      return stdout;
    }catch(err){
      if(err.code===28)expired=true;
      throw err;
    }
  }
  async function provider(url){
    const data=JSON.parse(await get(url));
    const info=regionResult(data.ip,data.country_code||data.country,data.region,data.timezone);
    if(info.timezone)return info;
    partial??=info;
    throw Error('Нет часового пояса.');
  }
  // Start recovery early enough to share the same deadline, but avoid extra
  // requests for fast connections. A partial answer never wins over a full one.
  async function recovery(primary){
    const ready=await Promise.race([delay(1000,null,{signal}),primary.catch(()=>null)]);
    if(ready||signal.aborted||partial)return;
    const country=async()=>{
      const raw=await get('https://www.cloudflare.com/cdn-cgi/trace');
      const values=Object.fromEntries(raw.trim().split(/\r?\n/).map(line=>line.split('=')));
      trace=regionResult(values.ip,values.loc);
    };
    const confirm=async()=>{
      if((await get('https://example.com/',true)).trim()!=='200')throw Error(failureMessage);
      connected=true;
    };
    const location=country();
    if(!launch)return location;
    await Promise.any([location,confirm()]);
    if(connected&&!trace)await Promise.race([location.catch(()=>{}),delay(250,null,{signal})]);
  }
  try{
    const primary=Promise.any([provider('https://ipinfo.io/json'),provider('https://api.ip.sb/geoip')]);
    const backup=recovery(primary).catch(()=>{});
    const full=await primary.catch(()=>null);
    parent.throwIfAborted();
    if(full)return full;
    if(!partial&&!trace&&!connected)await backup;
    parent.throwIfAborted();
    if(partial||trace)return partial||trace;
    if(launch&&connected)return {connected:true};
    throw Error(expired?timeoutMessage:failureMessage);
  }finally{
    clearTimeout(timer);
    controller.abort();
  }
}
async function measureRoute(port,kind,signal){
  if(!Number.isInteger(port)||port<1||port>65535||!['ping','speed'].includes(kind)) throw Error('Нет подключения.');
  const bytes=kind==='speed'?5000000:0;
  const url='https://speed.cloudflare.com/__down?bytes='+bytes;
  const curl=path.join(process.env.SystemRoot,'System32','curl.exe');
  const args=['--disable','--silent','--fail','--max-time','30','--max-filesize',String(bytes || 1024),
    '--proxy','http://127.0.0.1:'+port,'--noproxy','','--output','NUL',
    '--write-out','%{http_code} %{size_download} %{time_starttransfer} %{time_pretransfer} %{speed_download}',url];
  const {stdout}=await run(curl,args,{windowsHide:true,maxBuffer:2048,signal});
  const [status,size,first,ready,speed]=stdout.trim().split(/\s+/).map(Number);
  if(status!==200 || size!==bytes || !Number.isFinite(speed) || !Number.isFinite(first-ready)) throw Error('Неполный ответ.');
  return kind==='speed'?(speed*8/1e6).toFixed(1)+' Мбит/с':Math.max(1,Math.round((first-ready)*1000))+' мс';
}
module.exports={lookupRegion,measureRoute,CHECK_LIMIT_MS,timeoutMessage};
