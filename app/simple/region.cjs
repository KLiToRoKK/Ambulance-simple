const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {isIP}=require('node:net');
const path=require('node:path');
const run=promisify(execFile);
async function lookupRegion(port,signal){
  if(!Number.isInteger(port)||port<1||port>65535) throw Error('Нет подключения.');
  const curl=path.join(process.env.SystemRoot,'System32','curl.exe');
  const args=['--disable','--silent','--fail','--max-time','5','--max-filesize','32768',
    '--proxy','http://127.0.0.1:'+port,'--noproxy','','--user-agent','Ambulance-simple/0.1'];
  async function get(url){
    signal.throwIfAborted();
    const {stdout}=await run(curl,[...args,url],{windowsHide:true,maxBuffer:32768,signal});
    return stdout;
  }
  function result(ip,country,region='',zone){
    if(!isIP(ip)||!/^([A-Z]{2})$/.test(country)||country==='XX')throw Error('Нет региона.');
    let timezone;
    if(typeof zone==='string' && zone.length<100){
      try { timezone=new Intl.DateTimeFormat('en',{timeZone:zone}).resolvedOptions().timeZone; } catch {}
    }
    return {ip,country,timezone,region:typeof region==='string'?region.slice(0,100):'',checkedAt:Date.now()};
  }
  // Keep a valid country even if neither provider can determine the time zone.
  let partial;
  for (const url of ['https://ipinfo.io/json', 'https://api.ip.sb/geoip']) {
    try {
      const data = JSON.parse(await get(url));
      const info = result(data.ip, data.country_code || data.country, data.region, data.timezone);
      if (info.timezone) return info;
      partial ??= info;
    } catch {
      signal.throwIfAborted();
    }
  }
  if (partial) return partial;
  const body = await get('https://www.cloudflare.com/cdn-cgi/trace');
  const values = Object.fromEntries(body.trim().split(/\r?\n/).map(line => line.split('=')));
  return result(values.ip, values.loc);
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
module.exports={lookupRegion,measureRoute};
