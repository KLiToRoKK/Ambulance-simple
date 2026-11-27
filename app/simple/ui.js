const el=id=>document.getElementById(id);
const modal=el('editor');
let editing=null;
const labels={socks:'SOCKS5',vless:'VLESS',hysteria2:'Hysteria 2',naive:'NaïveProxy'};
const protocols=el('editor').querySelector('form').elements.namedItem('protocol');
let knownProfiles=[];
const countries=new Intl.DisplayNames(['ru'],{type:'region'});
let checkTimer,revision=0;
function locationLabel(region){
  if(!region || !/^[A-Z]{2}$/.test(region.country) || region.country==='XX')return 'Регион не проверен';
  const country=countries.of(region.country);
  return region.country+' · '+country+(region.region && region.region!==country?' · '+region.region:'');
}
function showRegion(element,region){
  element.textContent=locationLabel(region);
  if(!region?.ip || !/^[A-Z]{2}$/.test(region.country) || region.country==='XX')return;
  const flag=document.createElement('img');
  flag.className='exit-flag';flag.alt='';
  flag.addEventListener('error',()=>flag.remove(),{once:true});
  flag.src='flags/'+region.country.toLowerCase()+'.svg';
  element.prepend(flag);
}
function resetProbe(){
  clearTimeout(checkTimer);revision++;
}
function scheduleProbe(delay=650){
  resetProbe();
  const ticket=revision;
  const link=el('link').value.trim();
  if(!link && !editing){el('route-region').textContent='';return;}
  el('route-region').textContent='Проверяем регион…';
  checkTimer=setTimeout(async()=>{
    try{
      const region=await profiles.checkRoute({id:editing?.id,link});
      if(ticket===revision)showRegion(el('route-region'),region);
    }catch{if(ticket===revision)el('route-region').textContent='Регион недоступен. Профиль можно сохранить.';}
  },delay);
}
modal.addEventListener('close',resetProbe);
el('retry-region').onclick=()=>scheduleProbe(0);
function currentHardware(){
  const seed=el('seed').valueAsNumber;
  if(!Number.isInteger(seed) || !el('seed').validity.valid)return null;
  return Fingerprint.hardware(seed,editing?.seed===seed?editing.hardwareVersion:1);
}
function preview(){
  const hw=currentHardware();
  el('hardware').textContent=hw?hw.cpu+' потоков CPU · '+hw.gpu:'';
}
function fresh(){
  el('seed').value=Fingerprint.pick(knownProfiles,currentHardware());
  preview();
}
el('seed').oninput=preview;
function edit(p){
  resetProbe();el('route-region').textContent='';if(p)showRegion(el('route-region'),p.region);
  el('mode').value=p?.mode || 'standard';
  editing=p;el('name').value=p?.name||'';if(p){el('seed').value=p.seed;preview();}else{el('seed').value='';fresh();}
  el('title').textContent=p?'Изменить профиль':'Создать профиль';
  el('link').value='';el('link').required=!p;protocols.value=labels[p?.type]||'SOCKS5';
  hint();el('formerror').textContent='';modal.showModal();el('name').focus();
}
function hint(){el('link').placeholder=editing?'Оставьте пустым, чтобы сохранить':({'SOCKS5':'socks5://host:port','VLESS':'vless://… (TCP, WS, gRPC, XHTTP)', 'NaïveProxy':'naive+https://user:password@host:443','Hysteria 2':'hy2://…'})[protocols.value];}
function button(label,fn,disabled){const b=document.createElement('button');b.textContent=label;b.disabled=disabled;b.onclick=async()=>{el('error').textContent='';b.disabled=true;try{await fn();}catch(e){el('error').textContent=message(e);}finally{b.disabled=disabled;}};return b;}
function message(e){return String(e.message).replace(/^Error invoking remote method '[^']+': (?:Error: )?/,'');}
let deletionTarget;
function confirmRemoval(profile){
  deletionTarget=profile;
  el('delete-detail').textContent='Профиль «'+profile.name+'» будет удалён из списка. Если у него есть папка с данными браузера, она переместится в корзину Windows.';
  el('deletion').showModal();
  el('keep').focus();
}
el('keep').onclick=()=>el('deletion').close();
el('deletion').addEventListener('close',()=>{deletionTarget=null;});
el('confirm-delete').onclick=async()=>{
  if(!deletionTarget)return;
  const id=deletionTarget.id;
  el('deletion').close();
  try{await profiles.remove(id);}catch(err){el('error').textContent=message(err);}
};
const pulseStarts=new Map();
const pulseDuration=1650;
function launchProfile(id,row){
  pulseStarts.set(id,performance.now());
  showPulse(id,row);
  return profiles.launch(id);
}
function showPulse(id,row){
  if(!pulseStarts.has(id))return;
  const elapsed=performance.now()-pulseStarts.get(id);
  if(elapsed>=pulseDuration){pulseStarts.delete(id);return;}
  const svg=el('ecg').content.firstElementChild.cloneNode(true);
  row.append(svg);
  const frames=matchMedia('(prefers-reduced-motion: reduce)').matches
    ? [{opacity:.65},{opacity:.65}]
    : [{opacity:0,strokeDashoffset:'.25'},{offset:.1,opacity:1},{offset:.87,opacity:1},{opacity:0,strokeDashoffset:'-1'}];
  const animation=svg.querySelector('path').animate(frames,{duration:pulseDuration,easing:'linear'});
  animation.currentTime=elapsed;
  animation.onfinish=()=>svg.remove();
}
function render(items){
  knownProfiles=items;
  const list=el('list');list.replaceChildren();
  list.classList.toggle('empty',!items.length);
  if(!items.length){list.textContent='Профилей пока нет.';return;}
  for(const p of items){
    const row=document.createElement('article'),name=document.createElement('span'),sub=document.createElement('small');
    name.className='identity';row.dataset.running=String(p.status==='Работает');
    name.textContent=p.name;sub.textContent=labels[p.type]+' · '+p.status;name.append(sub);
    if(p.mode==='incognito'){const indicator=document.createElement('span');indicator.className='private-mode';indicator.textContent='Инкогнито';sub.append(' · ',indicator);}
    const idle=p.status==='Остановлен';
    const pending=p.status==='Удаляется' || p.status==='Ожидает удаления';
    const actions=document.createElement('div');actions.className='actions';
    const start=button(idle || pending?'Запустить':'Остановить',()=>idle?launchProfile(p.id,row):profiles.stop(p.id),pending || p.status==='Останавливается');
    start.className='launch';
    const remove=button('Удалить',()=>confirmRemoval(p),!idle && p.status!=='Ожидает удаления');
    remove.className='remove';
    const editButton=button('Изменить',()=>edit(p),!idle);
    editButton.className='edit-profile';
    editButton.prepend(el('edit-icon').content.cloneNode(true));
    start.dataset.action=idle?'launch':'stop';
    actions.append(editButton,start,remove);
    const geo=button(p.checking?'Проверяем регион…':locationLabel(p.region),()=>profiles.refreshRegion(p.id),pending || p.checking);
    geo.className='geo';
    if(!p.checking && !p.regionFailed)showRegion(geo,p.region);
    if(p.regionFailed && !p.checking)geo.textContent=p.region?locationLabel(p.region)+' · не обновлено':'Регион недоступен · повторить';
    geo.title=(p.region?'Выходной IP '+p.region.ip+' · '+new Date(p.region.checkedAt).toLocaleString('ru-RU')+'. ':'')+'Проверить регион выхода';
    name.append(geo);
    const zone=document.createElement('small');
    zone.textContent='Часовой пояс · '+(p.timezone || p.region?.timezone || 'не определён');
    name.append(zone);
    const tests=document.createElement('div');tests.className='route-tests';
    for(const [kind,label,title] of [['ping','Пинг','Задержка ответа по HTTPS'],['speed','Скорость','Скачивание 5 МБ через профиль']]){
      const state=p.diagnostics || {};
      const caption=label+(state.busy===kind?'…':state[kind]?' · '+state[kind]:'');
      const test=button(caption,()=>profiles.measure(p.id,kind),pending || !!state.busy || !(idle || p.status==='Работает'));
      test.title=title+' · Cloudflare';tests.append(test);
    }
    name.append(tests);
    row.append(name,actions);list.append(row);showPulse(p.id,row);
  }
}
el('link').addEventListener('input',()=>{
  el('link').value=el('link').value.replace(/^(\s*)(vless|hy2|hysteria2|socks5|naive\+(?:https|quic)|https)\\:\/\//i,'$1$2://');
  scheduleProbe();
  const scheme=el('link').value.trim().match(/^(socks5|vless|hy2|hysteria2|naive\+(?:https|quic)|https):\/\//i)?.[1].toLowerCase();
  if(scheme){protocols.value=({socks5:'SOCKS5',vless:'VLESS',hy2:'Hysteria 2',hysteria2:'Hysteria 2',https:'NaïveProxy','naive+https':'NaïveProxy','naive+quic':'NaïveProxy'})[scheme];hint();}
});
el('proto').onchange=hint;el('random').onclick=fresh;el('add').onclick=()=>edit(null);el('cancel').onclick=()=>modal.close();
modal.querySelector('form').onsubmit=async e=>{
  e.preventDefault();let link=el('link').value.trim();const proto=protocols.value;
  if(!link && editing && proto!==labels[editing.type]){el('formerror').textContent='Введите новое подключение.';return;}
  if(link && proto==='SOCKS5' && !link.includes('://')) link='socks5://'+link;
  if(link && !({'NaïveProxy':/^(naive\+(?:https|quic)|https):\/\//i,'SOCKS5':/^socks5:\/\//i,'VLESS':/^vless:\/\//i,'Hysteria 2':/^(hy2|hysteria2):\/\//i})[proto].test(link)){
    el('formerror').textContent='Ссылка должна соответствовать выбранному протоколу.';return;
  }
  const save=e.submitter;if(save)save.disabled=true;
  try{await profiles.save({id:editing?.id,name:el('name').value,seed:el('seed').value,mode:el('mode').value,link});el('link').value='';modal.close();}
  catch(err){el('formerror').textContent=message(err);}finally{if(save)save.disabled=false;}
};
profiles.onNotice(text=>{el('error').textContent=text;});
profiles.onState(render);
let pinEnabled=false;
async function showAccess(state){
  pinEnabled=state.enabled;
  el('lock-screen').hidden=!state.locked;
  el('pin-settings').hidden=state.locked;
  document.querySelector('main').hidden=state.locked;
  if(state.locked){
    if(state.until>Date.now())el('unlock-error').textContent='Следующая попытка после '+new Date(state.until).toLocaleTimeString('ru-RU')+'.';
    el('unlock-code').focus();
  }else render(await profiles.list());
}
el('unlock-form').onsubmit=async event=>{
  event.preventDefault();
  const submit=event.submitter;
  if(submit)submit.disabled=true;
  try{const state=await access.unlock(el('unlock-code').value);await showAccess(state);}
  catch(err){el('unlock-error').textContent=message(err);el('unlock-code').focus();}
  finally{el('unlock-code').value='';if(submit)submit.disabled=false;}
};
function pinFields(){
  const disabling=pinEnabled && el('pin-action').value==='disable';
  el('pin-description').textContent=pinEnabled?'При запуске требуется PIN-код.':'Установите код для входа при следующем запуске.';
  el('pin-operation').hidden=!pinEnabled;
  el('current-label').hidden=!pinEnabled;
  el('current-code').disabled=!pinEnabled;
  el('new-fields').hidden=disabling;
  el('new-code').disabled=el('repeat-code').disabled=disabling;
  el('pin-apply').textContent=disabling?'Отключить PIN':(pinEnabled?'Сменить PIN':'Установить PIN');
}
el('pin-settings').onclick=()=>{
  el('pin-form').reset();el('pin-error').textContent='';pinFields();
  el('pin-dialog').showModal();el(pinEnabled?'current-code':'new-code').focus();
};
el('pin-dialog').onclose=()=>el('pin-form').reset();
el('pin-action').onchange=pinFields;
el('pin-cancel').onclick=()=>el('pin-dialog').close();
el('pin-form').onsubmit=async event=>{
  event.preventDefault();
  el('pin-apply').disabled=true;
  try{
    const next=el('new-code').disabled?null:el('new-code').value;
    const state=await access.configure({current:el('current-code').value,next,repeat:el('repeat-code').value});
    pinEnabled=state.enabled;el('pin-dialog').close();
    el('pin-settings').title=pinEnabled?'PIN включён':'PIN выключен';
  }catch(err){el('pin-error').textContent=message(err);}
  finally{el('pin-apply').disabled=false;}
};
access.status().then(showAccess).catch(err=>{
  el('lock-screen').hidden=false;el('unlock-error').textContent=message(err);
});
