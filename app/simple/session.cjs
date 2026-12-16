const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { config, usesXray } = require('./routes.cjs');

function freePort() {
  return new Promise((resolve,reject)=>{
    const server=net.createServer().once('error',reject);
    server.listen(0,'127.0.0.1',()=>{
      const port=server.address().port;
      server.close(()=>resolve(port));
    });
  });
}
function connectThrough(port,destination='example.com:443',signal) {
  return new Promise((resolve,reject)=>{
    signal?.throwIfAborted();
    const client=net.connect({port,host:'127.0.0.1',signal});
    const timer=setTimeout(()=>client.destroy(Error('Истекло время проверки маршрута.')),6000);
    let header='';
    client.once('error',reject);
    client.once('connect',()=>{
      // The region lookup performs its own end-to-end HTTPS check through this port.
      if (destination === null) {
        resolve();
        client.destroy();
        return;
      }
      client.write('CONNECT '+destination+' HTTP/1.1\r\nHost: '+destination+'\r\n\r\n');
    });
    client.on('data',data=>{
      header+=data.toString('latin1');
      if (!header.includes('\r\n\r\n') && header.length<8192) return;
      if (/^HTTP\/1\.[01] 200\b/.test(header)) resolve();
      else reject(Error('Сервер отклонил соединение.'));
      client.destroy();
    });
    client.once('close',()=>{clearTimeout(timer);reject(Error('Проверочное соединение закрыто.'));});
  });
}
async function startNetwork(exe,out,destination,signal) {
  const port=await freePort();
  signal?.throwIfAborted();
  const settings=config(out,port);
  const binary=usesXray(out) ? path.join(path.dirname(exe),'xray.exe') : exe;
  const args=usesXray(out) ? ['run','-format','json','-c','stdin:'] : ['run','-c','stdin'];
  const child=spawn(binary,args,{signal,windowsHide:true,stdio:['pipe','ignore','ignore']});
  let failed=false;
  child.on('error',()=>{failed=true;});
  child.stdin.on('error',()=>{failed=true;});
  child.stdin.end(JSON.stringify(settings));
  try {
    for (let n=0;n<16;n++) {
      if (failed || child.exitCode!==null) throw Error('Сетевой клиент не принял конфигурацию.');
      signal?.throwIfAborted();
      try { await connectThrough(port,destination,signal);return {child,port}; }
      catch(err){if(err.code!=='ECONNREFUSED') throw err;}
      await delay(150,undefined,{signal});
    }
    throw Error('Сетевой клиент не запустился.');
  } catch(err){child.kill();throw err;}
}
const Fingerprint=require('./fingerprint.js');
function browserArgs(data,port,seed,mode='standard',hardwareVersion) {
  const hasSession=fs.existsSync(path.join(data,'Default','Sessions'));
  const startup=mode==='incognito'?['--incognito','about:blank']:(hasSession?['--restore-last-session']:['about:blank']);
  return ['--user-data-dir='+data,'--load-extension='+path.join(__dirname,'search-provider'),'--fingerprint='+seed,'--proxy-server=http://127.0.0.1:'+port,
    '--proxy-bypass-list=<-loopback>','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp','--disable-non-proxied-udp',
    '--force-dark-mode','--enable-features=WebContentsForceDark',
    '--disable-quic','--disable-background-networking','--disable-component-update','--disable-sync',
    // Skip Chromium startup infobars while keeping the local DNS block active.
    '--test-type','--lang=en-US','--accept-lang=en-US,en','--no-first-run','--no-default-browser-check',
    ...(hardwareVersion===1?['--fingerprint-hardware-concurrency='+Fingerprint.hardware(seed,1).cpu]:[]),
    ...startup];
}
module.exports={startNetwork,connectThrough,browserArgs,freePort};
