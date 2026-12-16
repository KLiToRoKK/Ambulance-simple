const el=id=>document.getElementById(id);
const language=new URLSearchParams(location.search).get('lang')==='en'?'en':'ru';
const t=text=>translate(language,text);
document.documentElement.lang=language;
const languageSelect=el('language');
languageSelect.value=language;
languageSelect.onchange=async()=>{
  languageSelect.disabled=true;
  try { await settings.setLanguage(languageSelect.value); }
  catch { languageSelect.value=language; languageSelect.disabled=false;
    el(el('lock-screen').hidden?'error':'unlock-error').textContent=t('Не удалось сохранить язык интерфейса.');
  }
};
if(language==='en'){
  const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
  while(walker.nextNode()){
    const node=walker.currentNode;
    const key=node.data.trim();
    if(key && Object.hasOwn(english,key))node.data=node.data.replace(key,t(key));
  }
  for(const field of document.querySelectorAll('[aria-label]')){
    field.setAttribute('aria-label',t(field.getAttribute('aria-label')));
  }
}
function measurement(value){
  if(language!=='en')return value;
  return t(value).replace(/ мс$/,' ms').replace(/ Мбит\/с$/,' Mbps');
}
const modal=el('editor');
let editing=null;
const labels={socks:'SOCKS5',vless:'VLESS',hysteria2:'Hysteria 2',naive:'NaïveProxy'};
const protocols=el('editor').querySelector('form').elements.namedItem('protocol');
let knownProfiles=[];
const countries=new Intl.DisplayNames([language],{type:'region'});
let checkTimer,revision=0;
function locationLabel(region){
  if(!region || !/^[A-Z]{2}$/.test(region.country) || region.country==='XX')return t('Регион не проверен');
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
  void profiles.cancelProbe().catch(()=>{});
}
function updateTlsConsent(){
  const input=el('accept-unverified');
  let needsConsent=false;
  try{
    const url=new URL(el('link').value.trim());
    needsConsent=['hy2:','hysteria2:'].includes(url.protocol) && ['1','true'].includes(url.searchParams.get('insecure'));
  }catch{}
  input.checked=false;
  input.required=needsConsent;
  el('unverified-tls').hidden=!needsConsent;
}
el('accept-unverified').onchange=()=>scheduleProbe(0);
function scheduleProbe(delay=650){
  resetProbe();
  const ticket=revision;
  const link=el('link').value.trim();
  if(el('accept-unverified').required && !el('accept-unverified').checked){el('route-region').textContent='';return;}
  if(!link && !editing){el('route-region').textContent='';return;}
  el('route-region').textContent=t('Проверяем регион…');
  checkTimer=setTimeout(async()=>{
    try{
      const region=await profiles.checkRoute({id:editing?.id,link,force:delay===0,consent:el('accept-unverified').checked});
      if(ticket===revision)showRegion(el('route-region'),region);
    }catch(err){
      if(ticket!==revision)return;
      const reason=String(err.message);
      el('route-region').textContent=reason.includes('Неоднозначный')?message(err):
        reason.includes('За 15 секунд')?t('Время проверки истекло. Профиль можно сохранить.'):
        t('Регион недоступен. Профиль можно сохранить.');
    }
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
  el('hardware').textContent=hw?hw.cpu+t(' потоков CPU · ')+hw.gpu:'';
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
  el('title').textContent=p?t('Изменить профиль'):t('Создать профиль');
  el('link').value='';updateTlsConsent();el('link').required=!p;protocols.value=labels[p?.type]||'SOCKS5';
  hint();el('formerror').textContent='';modal.showModal();el('name').focus();
}
function hint(){el('link').placeholder=editing?t('Оставьте пустым, чтобы сохранить'):({'SOCKS5':'socks5://host:port','VLESS':'vless://… (TCP, WS, gRPC, XHTTP)', 'NaïveProxy':'naive+https://user:password@host:443','Hysteria 2':'hy2://…'})[protocols.value];}
function button(label,fn,disabled){const b=document.createElement('button');b.textContent=label;b.disabled=disabled;b.onclick=async()=>{el('error').textContent='';b.disabled=true;try{await fn();}catch(e){el('error').textContent=message(e);}finally{b.disabled=disabled;}};return b;}
function message(e){return t(String(e.message).replace(/^Error invoking remote method '[^']+': (?:Error: )?/,''));}
let deletionTarget;
function confirmRemoval(profile){
  deletionTarget=profile;
  el('delete-detail').textContent=t('Профиль «')+profile.name+t('» и его данные будут удалены без корзины, включая настройки в резервных копиях менеджера. Отменить это действие нельзя.');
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
  const list=el('list');
  const cards=new Map([...list.querySelectorAll('article')].map(card=>[card.dataset.id,card]));
  const ids=new Set(items.map(p=>p.id));
  for(const [id,card] of cards)if(!ids.has(id))card.remove();
  if(!cards.size)list.replaceChildren();
  list.classList.toggle('empty',!items.length);
  if(!items.length){list.textContent=t('Профилей пока нет.');return;}
  for(const p of items){
    const old=cards.get(p.id),signature=JSON.stringify(p);
    if(old?.dataset.signature===signature)continue;
    const row=document.createElement('article'),name=document.createElement('span'),sub=document.createElement('small');
    row.dataset.id=p.id;row.dataset.signature=signature;
    if(old)old.replaceWith(row);else list.append(row);
    name.className='identity';row.dataset.running=String(p.status==='Работает');
    name.textContent=p.name;sub.textContent=(labels[p.type]?labels[p.type]+' · ':'')+t(p.status);name.append(sub);
    if(p.mode==='incognito'){const indicator=document.createElement('span');indicator.className='private-mode';indicator.textContent=t('Инкогнито');sub.append(' · ',indicator);}
    const idle=p.status==='Остановлен';
    const pending=p.status==='Удаляется' || p.status==='Ожидает удаления';
    const actions=document.createElement('div');actions.className='actions';
    const start=button(idle || pending?t('Запустить'):t('Остановить'),()=>idle?launchProfile(p.id,row):profiles.stop(p.id),pending || p.status==='Останавливается');
    start.className='launch';
    const retry=p.status==='Ожидает удаления'&&!p.type;
    const remove=button(retry?t('Повторить удаление'):t('Удалить'),()=>retry?profiles.remove(p.id):confirmRemoval(p),!idle && p.status!=='Ожидает удаления');
    remove.className='remove';
    const editButton=button(t('Изменить'),()=>edit(p),!idle);
    editButton.className='edit-profile';
    editButton.prepend(el('edit-icon').content.cloneNode(true));
    start.dataset.action=idle?'launch':'stop';
    actions.append(editButton,start,remove);
    if(pending){actions.replaceChildren(remove);row.append(name,actions);continue;}
    const geo=button(p.checking?t('Проверяем регион…'):locationLabel(p.region),()=>profiles.refreshRegion(p.id),p.checking || (!idle && p.status!=='Работает'));
    geo.className='geo';
    if(p.region){
      showRegion(geo,p.region);
      if(p.checking)geo.append('…');
      else if(p.regionFailed)geo.append(t(' · не обновлено'));
    }else if(p.regionFailed && !p.checking){
      geo.textContent=t('Регион недоступен · повторить');
    }
    geo.title=(p.region?t('Выходной IP ')+p.region.ip+' · '+new Date(p.region.checkedAt).toLocaleString(language)+'. ':'')+t('Проверить регион выхода');
    name.append(geo);
    const zone=document.createElement('small');
    zone.textContent=t('Часовой пояс · ')+(p.timezone || p.region?.timezone || t('не определён'))+(p.manual?t(' · на этот сеанс'):'');
    name.append(zone);
    const tests=document.createElement('div');tests.className='route-tests';
    for(const [kind,label,title] of [['ping',t('Пинг'),t('Задержка ответа по HTTPS')],['speed',t('Скорость'),t('Скачивание 5 МБ через профиль')]]){
      const state=p.diagnostics || {};
      const caption=label+(state.busy===kind?'…':state[kind]?' · '+measurement(state[kind]):'');
      const test=button(caption,()=>profiles.measure(p.id,kind),pending || !!state.busy || !(idle || p.status==='Работает'));
      test.title=title+' · Cloudflare';tests.append(test);
    }
    name.append(tests);
    row.append(name,actions);showPulse(p.id,row);
  }
}
el('link').addEventListener('input',()=>{
  el('link').value=el('link').value.replace(/^(\s*)(vless|hy2|hysteria2|socks5|naive\+(?:https|quic)|https)\\:\/\//i,'$1$2://');
  updateTlsConsent();scheduleProbe();
  const scheme=el('link').value.trim().match(/^(socks5|vless|hy2|hysteria2|naive\+(?:https|quic)|https):\/\//i)?.[1].toLowerCase();
  if(scheme){protocols.value=({socks5:'SOCKS5',vless:'VLESS',hy2:'Hysteria 2',hysteria2:'Hysteria 2',https:'NaïveProxy','naive+https':'NaïveProxy','naive+quic':'NaïveProxy'})[scheme];hint();}
});
el('proto').onchange=hint;el('random').onclick=fresh;el('add').onclick=()=>edit(null);el('cancel').onclick=()=>modal.close();
modal.querySelector('form').onsubmit=async e=>{
  e.preventDefault();let link=el('link').value.trim();const proto=protocols.value;
  if(!link && editing && proto!==labels[editing.type]){el('formerror').textContent=t('Введите новое подключение.');return;}
  if(link && proto==='SOCKS5' && !link.includes('://')) link='socks5://'+link;
  if(link && !({'NaïveProxy':/^(naive\+(?:https|quic)|https):\/\//i,'SOCKS5':/^socks5:\/\//i,'VLESS':/^vless:\/\//i,'Hysteria 2':/^(hy2|hysteria2):\/\//i})[proto].test(link)){
    el('formerror').textContent=t('Ссылка должна соответствовать выбранному протоколу.');return;
  }
  const save=e.submitter;if(save)save.disabled=true;
  try{await profiles.save({id:editing?.id,name:el('name').value,seed:el('seed').value,mode:el('mode').value,link,consent:el('accept-unverified').checked});el('link').value='';modal.close();}
  catch(err){el('formerror').textContent=message(err);}finally{if(save)save.disabled=false;}
};
const zoneDialog=el('zone-dialog'), zoneQueue=[];
function presentZone(){
  if(zoneDialog.open||!zoneQueue.length)return;
  const request=zoneQueue[0];
  el('zone-profile').textContent=request.name;
  el('zone-detail').textContent=t(request.hasCountry
    ?'Страна определена, но часовой пояс неизвестен. Продолжить?'
    :'Проверка HTTPS пройдена, но регион и часовой пояс неизвестны. Продолжить?');
  const select=el('zone-select');
  const system=Intl.DateTimeFormat().resolvedOptions().timeZone;
  select.replaceChildren(new Option(t('Системный пояс')+' · '+system,'system'));
  for(const zone of ['UTC',...Intl.supportedValuesOf('timeZone')])select.add(new Option(zone,zone));
  zoneDialog.showModal();
}
profiles.onZone(request=>{zoneQueue.push(request);presentZone();});
profiles.closeZone(token=>{
  const i=zoneQueue.findIndex(r=>r.token===token);
  if(i<0)return;
  zoneQueue.splice(i,1);
  if(i===0){zoneDialog.close();presentZone();}
});
function replyZone(zone){
  if(zoneQueue.length)profiles.answerZone(zoneQueue[0].token,zone).catch(err=>{el('error').textContent=message(err);});
}
zoneDialog.oncancel=e=>{e.preventDefault();replyZone(null);};
el('zone-cancel').onclick=()=>replyZone(null);
el('zone-form').onsubmit=e=>{e.preventDefault();replyZone(el('zone-select').value);};
profiles.onNotice(text=>{el('error').textContent=t(text);});
profiles.onState(render);
let pinEnabled=false;
async function showAccess(state){
  pinEnabled=state.enabled;
  el('lock-screen').hidden=!state.locked;
  el('pin-settings').hidden=state.locked;
  document.querySelector('main').hidden=state.locked;
  if(state.locked){
    if(state.until>Date.now())el('unlock-error').textContent=t('Следующая попытка после ')+new Date(state.until).toLocaleTimeString(language)+'.';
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
  el('pin-description').textContent=pinEnabled?t('При запуске требуется PIN-код.'):t('Установите код для входа при следующем запуске.');
  el('pin-operation').hidden=!pinEnabled;
  el('current-label').hidden=!pinEnabled;
  el('current-code').disabled=!pinEnabled;
  el('new-fields').hidden=disabling;
  el('new-code').disabled=el('repeat-code').disabled=disabling;
  el('pin-apply').textContent=disabling?t('Отключить PIN'):(pinEnabled?t('Сменить PIN'):t('Установить PIN'));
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
    el('pin-settings').title=pinEnabled?t('PIN включён'):t('PIN выключен');
  }catch(err){el('pin-error').textContent=message(err);}
  finally{el('pin-apply').disabled=false;}
};
access.status().then(showAccess).catch(err=>{
  el('lock-screen').hidden=false;el('unlock-error').textContent=message(err);
});
