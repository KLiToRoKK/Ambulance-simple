// Windows WebGL configuration order in Fingerprint Chromium 148.0.7778.215.
const Fingerprint = (() => {
  const gpu = ['Intel Iris Xe','Intel Iris Xe','GeForce RTX 3060 Laptop','Intel Iris Xe',
    'Intel Iris Xe','AMD Radeon Graphics','Intel UHD Graphics','Intel Iris Xe','Intel Arc',
    'Intel Iris Xe','Intel UHD Graphics 620','GeForce RTX 4060 Laptop','Intel UHD Graphics'];
  const threads = [8,12,16,20,24,32];
  const period = gpu.length * threads.length;
  const maxSeed = 2147483646;
  function hardware(seed, version) {
    const slot = seed % gpu.length;
    const cpu = version === 1 ? threads[Math.floor(seed / gpu.length) % threads.length] : (slot + 4) * 2;
    return {gpu:gpu[slot],cpu};
  }
  function pick(profiles, previous) {
    const pairs=new Map(), graphics=new Map(), processors=new Map(), used=new Set();
    function count(map,key){map.set(key,(map.get(key)||0)+1);}
    for(const p of profiles){
      if(!Number.isInteger(p.seed))continue;
      used.add(p.seed);
      const {cpu,gpu:model}=hardware(p.seed,p.hardwareVersion);
      count(pairs,model+'|'+cpu);count(graphics,model);count(processors,cpu);
    }
    const random=n=>crypto.getRandomValues(new Uint32Array(1))[0]%n;
    const candidates=[];
    for(const model of new Set(gpu))for(const cpu of threads){
      if(previous && previous.gpu===model && previous.cpu===cpu)continue;
      const uses=pairs.get(model+'|'+cpu)||0;
      const componentUses=(graphics.get(model)||0)+(processors.get(cpu)||0);
      candidates.push({model,cpu,uses,componentUses});
    }
    candidates.sort((a,b)=>a.uses-b.uses || a.componentUses-b.componentUses);
    const best=candidates[0];
    const tied=candidates.filter(x=>x.uses===best.uses && x.componentUses===best.componentUses);
    const chosen=tied[random(tied.length)];
    const slots=gpu.flatMap((model,i)=>model===chosen.model?[i]:[]);
    const residue=threads.indexOf(chosen.cpu)*gpu.length+slots[random(slots.length)];
    const first=residue || period;
    const size=1+Math.floor((maxSeed-first)/period);
    let seed;
    do{seed=first+period*random(size);}while(used.has(seed));
    return seed;
  }
  return {hardware,pick};
})();
if(typeof module!=='undefined')module.exports=Fingerprint;
