const fs=require('node:fs');
const path=require('node:path');
const {randomBytes,scryptSync,timingSafeEqual}=require('node:crypto');

const maxAttempts=3;
const cooldownMs=60000;

function createPinGate(root){
  const file=path.join(root,'app-pin.json');
  let state=null;
  try{
    state=JSON.parse(fs.readFileSync(file,'utf8'));
    if(state?.version!==1 || !/^[a-f0-9]{32}$/.test(state.salt) || !/^[a-f0-9]{64}$/.test(state.hash) ||
       !Number.isInteger(state.failures) || state.failures<0 || state.failures>4 ||
       !Number.isSafeInteger(state.until) || state.until<0)throw Error('Invalid PIN file');
  }catch(err){if(err.code!=='ENOENT')throw err;}
  let locked=Boolean(state);
  // Older versions stored up to four consecutive failures.
  if(state && state.failures>=maxAttempts){
    write({...state,failures:0,until:Math.max(state.until,Date.now()+cooldownMs)});
  }
  function write(next){
    if(next){
      fs.writeFileSync(file+'.tmp',JSON.stringify(next),{mode:0o600,flush:true});
      fs.renameSync(file+'.tmp',file);
    }else fs.unlinkSync(file);
    state=next;
  }
  function requireUnlocked(){
    if(locked)throw Error('Введите PIN-код для доступа к профилям.');
  }
  function status(){return {enabled:Boolean(state),locked,until:state?.until || 0};}
  function valid(pin){return typeof pin==='string' && /^[0-9]{4,6}$/.test(pin);}
  function derive(pin,salt){return scryptSync(pin,Buffer.from(salt,'hex'),32);}
  function verify(pin){
    if(state.until>Date.now())throw Error('Пауза после трёх ошибок. Повторите позже.');
    if(!valid(pin))throw Error('Введите от 4 до 6 цифр.');
    if(!timingSafeEqual(derive(pin,state.salt),Buffer.from(state.hash,'hex'))){
      const failures=state.failures+1;
      const pause=failures>=maxAttempts;
      write({...state,failures:pause?0:failures,until:pause?Date.now()+cooldownMs:0});
      throw Error(pause?'Три ошибки. Повторите через минуту.':'Неверный PIN-код.');
    }
  }
  function unlock(pin){
    if(locked){
      verify(pin);
      if(state.failures || state.until)write({...state,failures:0,until:0});
      locked=false;
    }
    return status();
  }
  function configure({current,next,repeat}){
    requireUnlocked();
    if(next!==null && (!valid(next) || next!==repeat))throw Error('Введите от 4 до 6 цифр и повторите тот же PIN.');
    if(state)verify(current);
    if(next===null){if(state)write(null);}
    else{
      const salt=randomBytes(16).toString('hex');
      write({version:1,salt,hash:derive(next,salt).toString('hex'),failures:0,until:0});
    }
    return status();
  }
  return {status,requireUnlocked,unlock,configure};
}
module.exports={createPinGate};
