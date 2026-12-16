const { app,BrowserWindow,ipcMain,safeStorage,Tray,Menu }=require('electron');
const path=require('node:path');
const fs=require('node:fs');
const crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const {outbound}=require('./routes.cjs');
const {translate}=require('./locale.js');
const {startNetwork,browserArgs}=require('./session.cjs');

const base=path.dirname(process.execPath);
const root=process.env.AMBULANCE_SIMPLE_DATA || path.join(base,'data');
fs.mkdirSync(root,{recursive:true});
app.setPath('userData',root);
app.setPath('sessionData',path.join(root,'manager'));
app.disableHardwareAcceleration();
const {createStore,profileHome,cleanPrivate,markPrivate,safeDirectory}=require('./store.cjs');
const store=createStore(root);
const {lookupRegion,measureRoute,CHECK_LIMIT_MS,timeoutMessage}=require('./region.cjs');
const shutdown=new AbortController();
const probes=new Map();
let editorProbe;
const background=new Set();
function childSignal(...signals){return AbortSignal.any([shutdown.signal,...signals]);}
function notify(text){if(!closing && win && !win.isDestroyed())win.webContents.send('notice',text);}
function track(job){background.add(job);const done=()=>background.delete(job);job.then(done,done);return job;}

let recentCheck;
const records=new Map(),sessions=new Map();

let win,gate,tray,closing=false;
const languageFile=path.join(root,'interface-language.txt');
let language='ru';
function loadLanguage() {
  try { if (fs.readFileSync(languageFile,'utf8').trim()==='en') language='en'; }
  catch (error) { if (error.code !== 'ENOENT') console.warn('Could not read interface language'); }
}
const diagnostics=new Map();
function persist(kind){
  try{store.save(records,kind);}
  catch{throw Error('Не удалось записать настройки профилей. Проверьте свободное место и права на папку data.');}
}
const removing=new Set();
function cancelTasks(id){
  const jobs=[probes.get(id),diagnostics.get(id),editorProbe?.id===id?editorProbe:null].filter(Boolean);
  for(const j of jobs)j.controller?.abort();
  return Promise.allSettled(jobs.map(j=>j.done));
}
async function removeProfile(id){
  const p=records.get(id);
  if(!p)return;
  if(sessions.has(id)||removing.has(id))throw Error('Для удаления остановите профиль.');
  profileHome(root,id);
  const pending={schema:1,id,pendingRemoval:true,deletion:'permanent'};
  records.set(id,pending);
  try{persist();}catch(err){records.set(id,p);throw err;}
  removing.add(id);recentCheck=undefined;update();
  try{
    await cancelTasks(id);
    diagnostics.delete(id);
    await store.erase(id);
    records.delete(id);
    try{persist();}catch(err){records.set(id,pending);throw err;}
  }catch{
    throw Error('Удаление не завершено. Менеджер повторит его при следующем входе.');
  }finally{removing.delete(id);update();}
}
function connection(p){
  let link;
  try{link=safeStorage.decryptString(Buffer.from(p.secret,'base64'));}
  catch{throw Error('Не удалось расшифровать подключение. Проверьте учётную запись Windows.');}
  return outbound(link);
}
function parseNew(link,consent){
  const options=outbound(link);
  if(options.tls?.insecure && consent!==true)throw Error('Подтвердите отключение проверки сертификата.');
  return options;
}
async function checkRoute(options,port,force,signal,session){
  const deadline=session?.deadline??(performance.now()+CHECK_LIMIT_MS);
  const key=crypto.createHash('sha256').update(JSON.stringify(options)).digest('hex');
  signal.throwIfAborted();
  if(!force && recentCheck?.result.timezone && recentCheck.key===key && Date.now()-recentCheck.result.checkedAt<60000)return recentCheck.result;
  let relay;
  try{
    if(!port)relay=await startNetwork(path.join(base,'network','sing-box.exe'),options,null,signal);
    const result=await lookupRegion(port||relay.port,signal,{launch:!!session,deadline});
    signal.throwIfAborted();
    if(result.timezone)recentCheck={key,result};
    return result;
  }finally{relay?.child.kill();}
}
function refreshRegion(id,force=false,session){
  const p=records.get(id);
  if(!p||p.pendingRemoval||closing)return;
  const previous=probes.get(id);
  if(previous && !force)return previous.done;
  previous?.controller.abort();
  const controller=new AbortController();
  const signal=childSignal(controller.signal,...(session?[session.controller.signal]:[]));
  const job={controller};
  probes.set(id,job);update();
  job.done=track((async()=>{
    try{
      await Promise.resolve();
      const fresh=await checkRoute(connection(p),sessions.get(id)?.port,force,signal,session);
      signal.throwIfAborted();
      if(records.get(id)!==p)return;
      if(fresh.connected){p.regionFailed=true;return fresh;}
      const cached=p.region;
      const sameExit=cached?.ip===fresh.ip && cached.country===fresh.country;
      // Only a live time zone can be used automatically at launch.
      const region={...fresh,region:fresh.region||(sameExit?cached.region:''),
        timezoneCheckedAt:fresh.timezone?fresh.checkedAt:undefined};
      p.region=region;delete p.regionFailed;
      try{persist();}
      catch{
        await new Promise(resolve=>setTimeout(resolve,200));
        signal.throwIfAborted();
        if(records.get(id)!==p)return;
        try{persist();}catch{notify('Подключение проверено. Регион не удалось сохранить на диске.');}
      }
      return region;
    }catch(err){
      if(!signal.aborted && records.get(id)===p){
        p.regionFailed=true;
        if(session)throw err;
        if(err.message?.startsWith('Не удалось расшифровать')||force&&err.message===timeoutMessage)notify(err.message);
      }
    }finally{
      if(probes.get(id)===job){probes.delete(id);}
      update();
    }
  })());
  return job.done;
}
function chooseZone(s,id,hasCountry){
  return new Promise(resolve=>{
    const token=crypto.randomUUID();
    const finish=value=>{
      clearTimeout(timer);
      s.controller.signal.removeEventListener('abort',cancel);
      delete s.choice;
      if(win && !win.isDestroyed())win.webContents.send('zone-close',token);
      resolve(value);
    };
    const cancel=()=>finish(null);
    const timer=setTimeout(cancel,120000);
    s.choice={finish,token};
    s.controller.signal.addEventListener('abort',cancel,{once:true});
    win.webContents.send('zone-request',{token,id,hasCountry,name:records.get(id).name});
  });
}
async function measure(id,kind){
  const profile=records.get(id),session=sessions.get(id);
  if(!profile || profile.pendingRemoval || closing || !['ping','speed'].includes(kind)) throw Error('Профиль недоступен.');
  if(session && session.status!=='Работает') throw Error('Дождитесь окончания запуска или остановки.');
  const state=diagnostics.get(id) || {};
  if(state.busy) throw Error('Проверка уже запущена.');
  state.busy=kind;state.controller=new AbortController();
  const signal=childSignal(state.controller.signal);
  let complete;
  state.done=new Promise(resolve=>{complete=resolve;});
  diagnostics.set(id,state);update();
  let relay;
  try{
    if(!session) relay=await startNetwork(path.join(base,'network','sing-box.exe'),connection(profile),'speed.cloudflare.com:443',signal);
    state[kind]=await measureRoute(session?.port || relay.port,kind,signal);
  }catch{ if(signal.aborted)return;state[kind]='Ошибка';throw Error('Измерение не завершилось. Проверьте доступ к speed.cloudflare.com через профиль.'); }
  finally{relay?.child.kill();delete state.busy;delete state.done;delete state.controller;complete();update();}
}
function view(){return [...records.values()].map(({id,name,seed,type,hardwareVersion,mode='standard',pendingRemoval,region,regionFailed})=>({id,name:name||translate(language,'Удаление профиля'),seed,type,mode,hardwareVersion,region,regionFailed,timezone:sessions.get(id)?.timezone,manual:sessions.get(id)?.manual,diagnostics:diagnostics.has(id)?{ping:diagnostics.get(id).ping,speed:diagnostics.get(id).speed,busy:diagnostics.get(id).busy}:undefined,checking:probes.has(id),status:pendingRemoval?(removing.has(id)?'Удаляется':'Ожидает удаления'):(sessions.get(id)?.status || 'Остановлен')}));}
function update(){if(!gate?.status().locked && win && !win.isDestroyed()) win.webContents.send('state',view());}
function prepareDirectory(profile,session){
  const home=profileHome(root,profile.id);
  fs.mkdirSync(home,{recursive:true});
  const isPrivate=profile.mode==='incognito';
  const dir=isPrivate ? fs.mkdtempSync(path.join(home,'private-')) : home;
  if(isPrivate){session.privateDir=dir;markPrivate(dir,process.pid);}
  const prefDir=path.join(dir,'Default');
  safeDirectory(prefDir);
  fs.mkdirSync(prefDir,{recursive:true});
  const prefFile=path.join(prefDir,'Preferences');
  const prefs=fs.existsSync(prefFile)?JSON.parse(fs.readFileSync(prefFile,'utf8')):{};
  prefs.profile ??= {};
  prefs.profile.default_content_setting_values ??= {};
  prefs.profile.default_content_setting_values.geolocation=2;
  if(!isPrivate){
    prefs.session ??= {};
    prefs.session.restore_on_startup=1;
  }
  fs.writeFileSync(prefFile+'.ambulance-tmp',JSON.stringify(prefs),'utf8');
  fs.renameSync(prefFile+'.ambulance-tmp',prefFile);
  return dir;
}
function stop(id){
  const s=sessions.get(id);
  if(!s || s.cancelled) return s?.done;
  s.cancelled=true;
  if(!s.browser)s.controller.abort();
  void cancelTasks(id);
  s.status='Останавливается';
  if(s.browser && s.browser.exitCode===null){
    // A private inherited pipe lets Chromium flush its session and cookie stores.
    s.browser.stdio[3].write('{"id":1,"method":"Browser.close"}\0',()=>{});
    s.timer=setTimeout(()=>s.browser.kill(),15000);
  }
  update();
  return s.done;
}
async function launch(id){
  const p=records.get(id);
  if (!p || p.pendingRemoval || sessions.has(id) || closing) throw Error('Профиль недоступен.');
  const s={status:'Подключение…',controller:new AbortController()};
  const signal=s.controller.signal;
  let resolveDone;
  s.done=new Promise(resolve=>{resolveDone=resolve;});
  sessions.set(id,s);update();
  async function finish(){
    if(s.finished) return s.done;
    s.finished=true;
    clearTimeout(s.timer);
    s.controller.abort();
    await cancelTasks(id);
    if(s.network && s.network.exitCode===null && s.network.signalCode===null){
      await new Promise(resolve=>{
        const timer=setTimeout(resolve,2000);
        s.network.once('exit',()=>{clearTimeout(timer);resolve();});
        s.network.kill();
      });
    }
    try{
      if(s.privateDir){
        const home=profileHome(root,id);
        if(path.dirname(path.resolve(s.privateDir))!==home || !/^private-[a-z0-9]{6}$/i.test(path.basename(s.privateDir))) throw Error('Недопустимый путь временного сеанса.');
        await fs.promises.rm(s.privateDir,{recursive:true,force:true,maxRetries:8,retryDelay:200});
      }
    }catch{
      try{if(safeDirectory(s.privateDir))markPrivate(s.privateDir,process.pid);}catch{}
      if(win && !win.isDestroyed()) win.webContents.send('notice','Не удалось удалить временную папку приватного сеанса. Следующий запуск создаст новую папку.');
    }finally{
      sessions.delete(id);update();resolveDone();
    }
  }
  try {
    s.deadline=performance.now()+CHECK_LIMIT_MS;
    await cancelTasks(id);
    signal.throwIfAborted();
    const options=connection(p);
    const {port,child}=await startNetwork(path.join(base,'network','sing-box.exe'),options,null,signal);
    s.network=child;s.port=port;
    if(closing || s.cancelled) throw Error('Запуск отменён.');
    child.once('exit',()=>{
      if(!s.finished&&!s.cancelled){notify('Сетевой клиент завершил работу. Профиль остановлен.');void stop(id);}
    });
    const region=await refreshRegion(id,true,s);
    signal.throwIfAborted();
    if(!region)throw Error('Запуск отменён.');
    if(!region?.timezone){
      s.timezone=await chooseZone(s,id,!!region?.country);
      if(!s.timezone){await finish();return;}
      s.manual=true;
    }else s.timezone=region.timezone;
    if(closing || s.cancelled || child.exitCode!==null || child.signalCode!==null) throw Error('Запуск отменён.');
    const dir=prepareDirectory(p,s);
    const args=['--remote-debugging-pipe','--timezone='+s.timezone,...browserArgs(dir,port,p.seed,p.mode,p.hardwareVersion)];
    s.browser=spawn(path.join(base,'engine','chrome.exe'),args,{stdio:['ignore','ignore','ignore','pipe','pipe']});
    s.browser.stdio[3].on('error',()=>{});
    s.browser.stdio[4].on('error',()=>{}).resume();
    s.browser.once('exit',finish);
    await new Promise((ok,fail)=>s.browser.once('spawn',ok).once('error',fail));
    if(s.privateDir && s.browser.pid && !s.finished){
      try{markPrivate(s.privateDir,s.browser.pid);}
      catch{notify('Не удалось записать данные для очистки инкогнито.');await stop(id);return;}
    }
    if(child.exitCode!==null || child.signalCode!==null) stop(id);
    if(!s.cancelled && !s.finished){s.status='Работает';update();}
  }catch(err){await finish();if(!s.cancelled)throw err;}
}
if(!app.requestSingleInstanceLock()){app.quit();}else{
function showManager(){if(!win || win.isDestroyed())return;if(win.isMinimized())win.restore();win.show();win.focus();}
app.on('second-instance',showManager);
app.whenReady().then(async()=>{
  loadLanguage();
  try{
    for(const p of store.load())records.set(p.id,p);
  }catch{require('electron').dialog.showErrorBox('Ambulance simple',translate(language,'Не удалось прочитать profiles.json.'));return app.quit();}
  try{gate=require('./pin.cjs').createPinGate(root);}
  catch{require('electron').dialog.showErrorBox('Ambulance simple',translate(language,'Не удалось прочитать настройки PIN-кода.'));return app.quit();}
  let started=false;
  async function startTasks(){
    if(started || gate.status().locked)return;
    started=true;
    const queue=[...records.values()].sort((a,b)=>Number(!!b.pendingRemoval)-Number(!!a.pendingRemoval));
    for(const p of queue){
      if(closing || shutdown.signal.aborted)break;
      if(p.pendingRemoval){
        if(p.deletion==='permanent')await track(removeProfile(p.id)).catch(err=>notify(err.message));
        continue;
      }
      if(records.get(p.id)!==p)continue;
      if(!sessions.has(p.id)){
        try{await cleanPrivate(profileHome(root,p.id));}
        catch{notify('Не удалось очистить временные данные инкогнито.');}
      }
      if(!p.region&&!sessions.has(p.id))await refreshRegion(p.id);
    }
  }
  function register(channel,handler){
    ipcMain.handle(channel,(event,...args)=>{
      if(!win||win.isDestroyed()||event.sender!==win.webContents||!event.senderFrame||
         event.senderFrame!==win.webContents.mainFrame)throw Error('Invalid sender');
      return handler(event,...args);
    });
  }
  function profileCommand(channel,handler){
    register(channel,(event,...args)=>{
      gate.requireUnlocked();
      return handler(event,...args);
    });
  }
  register('pin-status',()=>gate.status());
  register('pin-unlock',(_e,pin)=>{const state=gate.unlock(pin);void startTasks();return state;});
  register('pin-configure',(_e,options)=>gate.configure(options));
  profileCommand('remove',(_e,id)=>track(removeProfile(id)));
  profileCommand('list',view);
  profileCommand('measure',(_e,id,kind)=>track(measure(id,kind)));
  profileCommand('refresh-region',(_e,id)=>{
    if(sessions.has(id)&&sessions.get(id).status!=='Работает')return;
    return refreshRegion(id,true);
  });
  profileCommand('zone-answer',(_e,{token,zone})=>{
    for(const s of sessions.values()){
      if(!s.choice||s.choice.token!==token)continue;
      if(zone===null){s.choice.finish(null);return;}
      if(zone==='system')zone=Intl.DateTimeFormat().resolvedOptions().timeZone;
      if(typeof zone!=='string'||!zone||zone.length>100)throw Error('Invalid time zone');
      s.choice.finish(new Intl.DateTimeFormat('en',{timeZone:zone}).resolvedOptions().timeZone);
      return;
    }
  });
  profileCommand('cancel-probe',()=>editorProbe?.controller.abort());
  profileCommand('check-route',(_e,{id,link,force,consent})=>{
    editorProbe?.controller.abort();
    const p=records.get(id);
    const options=link?parseNew(link,consent):connection(p);
    const job={id,controller:new AbortController()};editorProbe=job;
    const signal=childSignal(job.controller.signal);
    job.done=track(checkRoute(options,undefined,force===true,signal)
      .catch(err=>{if(err.message===timeoutMessage)throw err;throw Error('Проверить регион не удалось. Проверьте подключение.');})
      .finally(()=>{if(editorProbe===job)editorProbe=null;}));
    return job.done;
  });
  profileCommand('save',(_e,{id,name,seed,link,mode,consent})=>{
    const prev=records.get(id);
    if(id && !prev || prev?.pendingRemoval || sessions.has(id)) throw Error('Для изменений остановите профиль.');
    mode ??= prev?.mode || 'standard';
    if(!['standard','incognito'].includes(mode)) throw Error('Неизвестный режим профиля.');
    name=String(name||'').trim();seed=Number(seed);
    if(!name || name.length>80 || !Number.isInteger(seed) || seed<1 || seed>2147483646)throw Error('Проверьте название и номер отпечатка.');
    let secret=prev?.secret,type=prev?.type;
    if(link || !secret){
      type=parseNew(link,consent).type;
      if(!safeStorage.isEncryptionAvailable())throw Error('Хранилище ключей Windows недоступно.');
      secret=safeStorage.encryptString(link).toString('base64');
    }
    const next={id:prev?.id || crypto.randomUUID(),name,seed,secret,type,mode,hardwareVersion:prev?.seed===seed?prev.hardwareVersion:1};
    if(prev && !link)next.region=prev.region;
    if(prev)void cancelTasks(prev.id);
    records.set(next.id,next);
    try{persist('edit');}catch(err){if(prev)records.set(prev.id,prev);else records.delete(next.id);throw err;}
    if(link)diagnostics.delete(next.id);
    update();if(!next.region)void refreshRegion(next.id);return next.id;
  });
  profileCommand('launch',(_e,id)=>launch(id));
  profileCommand('stop',(_e,id)=>stop(id));
  win=new BrowserWindow({title:'Easy Way',titleBarStyle:'hidden',titleBarOverlay:{color:'#303447',symbolColor:'#c3c6df',height:30},backgroundColor:'#202435',width:900,height:660,minWidth:660,minHeight:500,autoHideMenuBar:true,webPreferences:{preload:path.join(__dirname,'preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}});
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  win.webContents.on('will-navigate',e=>e.preventDefault());
  win.webContents.once('did-finish-load',startTasks);
  tray=new Tray(path.join(__dirname,'tray-icon.ico'));
  tray.setToolTip('Ambulance simple');
  function updateTray() {
    tray.setContextMenu(Menu.buildFromTemplate([
      {label:translate(language,'Открыть Ambulance simple'),click:showManager},
      {type:'separator'},
      {label:translate(language,'Выход'),click:()=>app.quit()}
    ]));
  }
  updateTray();
  register('set-language', async (event, next) => {
    if (event.senderFrame !== win.webContents.mainFrame || !['ru','en'].includes(next)) throw Error('Invalid language');
    fs.writeFileSync(languageFile+'.tmp',next,'utf8');
    fs.renameSync(languageFile+'.tmp',languageFile);
    editorProbe?.controller.abort();
    for(const s of sessions.values())s.choice?.finish(null);
    language=next;
    updateTray();
    await win.loadFile(path.join(__dirname,'index.html'),{query:{lang:language}});
  });
  tray.on('click',showManager);
  win.on('close',event=>{if(!closing){event.preventDefault();win.hide();}});
  win.loadFile(path.join(__dirname,'index.html'),{query:{lang:language}});
});
app.on('will-quit',()=>shutdown.abort());
app.on('before-quit',event=>{
  shutdown.abort();
  if(!sessions.size&&!background.size){closing=true;return;}
  event.preventDefault();
  if(closing) return;
  closing=true;
  Promise.allSettled([...background,...[...sessions.keys()].map(stop)]).then(()=>{closing=false;app.quit();});
});
app.on('window-all-closed',()=>app.quit());
}
