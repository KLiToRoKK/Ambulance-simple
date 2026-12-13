const { app,BrowserWindow,ipcMain,safeStorage,shell,Tray,Menu }=require('electron');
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
const {lookupRegion,measureRoute}=require('./region.cjs');
const shutdown=new AbortController();
const routeChecks=new Map();
const profileChecks=new Map();
let recentCheck;
const records=new Map(),sessions=new Map();
const file=path.join(root,'profiles.json');
let win,gate,tray,closing=false;
const languageFile=path.join(root,'interface-language.txt');
let language='ru';
function loadLanguage() {
  try { if (fs.readFileSync(languageFile,'utf8').trim()==='en') language='en'; }
  catch (error) { if (error.code !== 'ENOENT') console.warn('Could not read interface language'); }
}
const diagnostics=new Map();
function persist(){
  const tmp=file+'.tmp';
  fs.writeFileSync(tmp,JSON.stringify([...records.values()],(key,value)=>['checkToken','regionFailed'].includes(key)?undefined:value),'utf8');
  fs.renameSync(tmp,file);
}
const removing=new Set();
async function removeProfile(id){
  const profile=records.get(id);
  if(!profile) return;
  if(typeof id!=='string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) throw Error('Некорректный идентификатор профиля.');
  if(sessions.has(id) || removing.has(id)) throw Error('Для удаления остановите профиль.');
  // A durable marker lets the next launch finish an interrupted removal.
  const pending={id,name:profile.name,type:profile.type,pendingRemoval:true};
  records.set(id,pending);
  try{persist();}catch(err){records.set(id,profile);throw err;}
  removing.add(id);update();
  try{
    const folder=path.join(root,'profiles',id);
    if(fs.existsSync(folder)) await shell.trashItem(folder);
    records.delete(id);diagnostics.delete(id);
    try{persist();}catch(err){records.set(id,pending);throw err;}
  }catch{
    throw Error('Не удалось завершить удаление. Закройте окно профиля и повторите попытку.');
  }finally{removing.delete(id);update();}
}
function connection(profile){
  return outbound(safeStorage.decryptString(Buffer.from(profile.secret,'base64')));
}
async function checkRoute(options,port,force=false){
  const key=crypto.createHash('sha256').update(JSON.stringify(options)).digest('hex');
  if(!force && recentCheck?.result.timezone && recentCheck.key===key && Date.now()-recentCheck.result.checkedAt<60000)return recentCheck.result;
  const jobKey=key+'|'+(port||0);
  if(routeChecks.has(jobKey))return routeChecks.get(jobKey);
  const job=(async()=>{
    let relay;
    try{
      if(!port)relay=await startNetwork(path.join(base,'network','sing-box.exe'),options,null,shutdown.signal);
      const result=await lookupRegion(port || relay.port,shutdown.signal);
      recentCheck={key,result};
      return result;
    }finally{relay?.child.kill();}
  })();
  routeChecks.set(jobKey,job);
  try{return await job;}finally{routeChecks.delete(jobKey);}
}
async function refreshRegion(id,force=false){
  const p=records.get(id);
  if(!p || p.pendingRemoval || closing)return;
  if(profileChecks.get(id)===p && !force)return;
  const token={};
  p.checkToken=token;
  profileChecks.set(id,p);update();
  try{
    const fresh=await checkRoute(connection(p),sessions.get(id)?.port,force);
    const cached=p.region;
    const sameExit = cached?.ip === fresh.ip && cached.country === fresh.country;
    const region = sameExit ? {
      ...fresh,
      region: fresh.region || cached.region,
      timezone: fresh.timezone || cached.timezone
    } : fresh;
    if(records.get(id)===p && p.checkToken===token){
      const previous=p.region;delete p.regionFailed;
      p.region=region;
      try{persist();}catch(err){p.region=previous;throw err;}
    }
    return region;
  }catch{
    if(records.get(id)===p && p.checkToken===token)p.regionFailed=true;
  }finally{
    if(p.checkToken===token && profileChecks.get(id)===p){profileChecks.delete(id);delete p.checkToken;}
    update();
  }
}
async function measure(id,kind){
  const profile=records.get(id),session=sessions.get(id);
  if(!profile || profile.pendingRemoval || closing || !['ping','speed'].includes(kind)) throw Error('Профиль недоступен.');
  if(session && session.status!=='Работает') throw Error('Дождитесь окончания запуска или остановки.');
  const state=diagnostics.get(id) || {};
  if(state.busy) throw Error('Проверка уже запущена.');
  state.busy=kind;diagnostics.set(id,state);update();
  let relay;
  try{
    if(!session) relay=await startNetwork(path.join(base,'network','sing-box.exe'),connection(profile),'speed.cloudflare.com:443',shutdown.signal);
    state[kind]=await measureRoute(session?.port || relay.port,kind,shutdown.signal);
  }catch{ state[kind]='Ошибка';throw Error('Измерение не завершилось. Проверьте доступ к speed.cloudflare.com через профиль.'); }
  finally{relay?.child.kill();delete state.busy;update();}
}
function view(){return [...records.values()].map(({id,name,seed,type,hardwareVersion,mode='standard',pendingRemoval,region,regionFailed})=>({id,name,seed,type,mode,hardwareVersion,region,regionFailed,timezone:sessions.get(id)?.timezone,diagnostics:diagnostics.get(id),checking:profileChecks.has(id),status:pendingRemoval?(removing.has(id)?'Удаляется':'Ожидает удаления'):(sessions.get(id)?.status || 'Остановлен')}));}
function update(){if(!gate?.status().locked && win && !win.isDestroyed()) win.webContents.send('state',view());}
function prepareDirectory(profile,session){
  const home=path.join(root,'profiles',profile.id);
  fs.mkdirSync(home,{recursive:true});
  const isPrivate=profile.mode==='incognito';
  const dir=isPrivate ? fs.mkdtempSync(path.join(home,'private-')) : home;
  if(isPrivate) session.privateDir=dir;
  const prefDir=path.join(dir,'Default');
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
  const s={status:'Подключение…'};
  let resolveDone;
  s.done=new Promise(resolve=>{resolveDone=resolve;});
  sessions.set(id,s);update();
  async function finish(){
    if(s.finished) return s.done;
    s.finished=true;
    clearTimeout(s.timer);
    s.network?.kill();
    try{
      if(s.privateDir){
        const home=path.resolve(root,'profiles',id);
        if(path.dirname(path.resolve(s.privateDir))!==home || !/^private-[a-z0-9]{6}$/i.test(path.basename(s.privateDir))) throw Error('Недопустимый путь временного сеанса.');
        await fs.promises.rm(s.privateDir,{recursive:true,force:true,maxRetries:8,retryDelay:200});
      }
    }catch{
      if(win && !win.isDestroyed()) win.webContents.send('notice','Не удалось удалить временную папку приватного сеанса. Следующий запуск создаст новую папку.');
    }finally{
      sessions.delete(id);update();resolveDone();
    }
  }
  try {
    const options=connection(p);
    const {port,child}=await startNetwork(path.join(base,'network','sing-box.exe'),options,null);
    s.network=child;s.port=port;
    if(closing || s.cancelled) throw Error('Запуск отменён.');
    const region=await refreshRegion(id,true);
    if(!region) throw Error('Не удалось проверить выходной IP через профиль. Проверьте подключение и повторите попытку.');
    if(!region.timezone) throw Error('Не удалось определить часовой пояс выходного IP. Повторите запуск профиля.');
    s.timezone=region.timezone;
    if(closing || s.cancelled || child.exitCode!==null || child.signalCode!==null) throw Error('Запуск отменён.');
    const dir=prepareDirectory(p,s);
    const args=['--remote-debugging-pipe','--timezone='+s.timezone,...browserArgs(dir,port,p.seed,p.mode,p.hardwareVersion)];
    s.browser=spawn(path.join(base,'engine','chrome.exe'),args,{stdio:['ignore','ignore','ignore','pipe','pipe']});
    s.browser.stdio[3].on('error',()=>{});
    s.browser.stdio[4].on('error',()=>{}).resume();
    s.browser.once('exit',finish);
    child.once('exit',()=>{if(!s.finished) stop(id);});
    await new Promise((ok,fail)=>s.browser.once('spawn',ok).once('error',fail));
    if(child.exitCode!==null || child.signalCode!==null) stop(id);
    if(!s.cancelled && !s.finished){s.status='Работает';update();}
  }catch(err){await finish();throw err;}
}
if(!app.requestSingleInstanceLock()){app.quit();}else{
function showManager(){if(!win || win.isDestroyed())return;if(win.isMinimized())win.restore();win.show();win.focus();}
app.on('second-instance',showManager);
app.whenReady().then(async()=>{
  loadLanguage();
  try{
    for(const p of fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):[]){
      // A cached region from the old fixed-IP route may describe a different exit.
      if(p.endpoint)delete p.region;
      delete p.endpoint;
      records.set(p.id,p);
    }
  }catch{require('electron').dialog.showErrorBox('Ambulance simple',translate(language,'Не удалось прочитать profiles.json.'));return app.quit();}
  try{gate=require('./pin.cjs').createPinGate(root);}
  catch{require('electron').dialog.showErrorBox('Ambulance simple',translate(language,'Не удалось прочитать настройки PIN-кода.'));return app.quit();}
  let started=false;
  async function startTasks(){
    if(started || gate.status().locked)return;
    started=true;
    for(const p of [...records.values()]){
      if(closing || shutdown.signal.aborted)break;
      if(p.pendingRemoval)await removeProfile(p.id).catch(()=>{});
      else if(!p.region)await refreshRegion(p.id);
    }
  }
  function profileCommand(channel,handler){
    ipcMain.handle(channel,(event,...args)=>{
      gate.requireUnlocked();
      return handler(event,...args);
    });
  }
  ipcMain.handle('pin-status',()=>gate.status());
  ipcMain.handle('pin-unlock',(_e,pin)=>{const state=gate.unlock(pin);void startTasks();return state;});
  ipcMain.handle('pin-configure',(_e,options)=>gate.configure(options));
  profileCommand('remove',(_e,id)=>removeProfile(id));
  profileCommand('list',view);
  profileCommand('measure',(_e,id,kind)=>measure(id,kind));
  profileCommand('refresh-region',(_e,id)=>refreshRegion(id,true));
  profileCommand('check-route',async(_e,{id,link,force})=>{
    try{
      const p=records.get(id);
      const options=link?outbound(link):outbound(safeStorage.decryptString(Buffer.from(p.secret,'base64')));
      return await checkRoute(options,undefined,force===true);
    }catch{throw Error('Проверить регион не удалось. Проверьте подключение.');}
  });
  profileCommand('save',(_e,{id,name,seed,link,mode})=>{
    const prev=records.get(id);
    if(id && !prev || prev?.pendingRemoval || sessions.has(id)) throw Error('Для изменений остановите профиль.');
    mode ??= prev?.mode || 'standard';
    if(!['standard','incognito'].includes(mode)) throw Error('Неизвестный режим профиля.');
    name=String(name||'').trim();seed=Number(seed);
    if(!name || name.length>80 || !Number.isInteger(seed) || seed<1 || seed>2147483646)throw Error('Проверьте название и номер отпечатка.');
    let secret=prev?.secret,type=prev?.type;
    if(link || !secret){
      type=outbound(link).type;
      if(!safeStorage.isEncryptionAvailable())throw Error('Хранилище ключей Windows недоступно.');
      secret=safeStorage.encryptString(link).toString('base64');
    }
    const next={id:prev?.id || crypto.randomUUID(),name,seed,secret,type,mode,hardwareVersion:prev?.seed===seed?prev.hardwareVersion:1};
    if(prev && !link)next.region=prev.region;
    records.set(next.id,next);
    try{persist();}catch(err){if(prev)records.set(prev.id,prev);else records.delete(next.id);throw err;}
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
  ipcMain.handle('set-language', async (event, next) => {
    if (event.senderFrame !== win.webContents.mainFrame || !['ru','en'].includes(next)) throw Error('Invalid language');
    fs.writeFileSync(languageFile+'.tmp',next,'utf8');
    fs.renameSync(languageFile+'.tmp',languageFile);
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
  if(!sessions.size){closing=true;return;}
  event.preventDefault();
  if(closing) return;
  closing=true;
  Promise.all([...sessions.keys()].map(stop)).then(()=>app.quit());
});
app.on('window-all-closed',()=>app.quit());
}
