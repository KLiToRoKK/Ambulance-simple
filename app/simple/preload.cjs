const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('settings', {
 setLanguage: language => ipcRenderer.invoke('set-language', language)
});
contextBridge.exposeInMainWorld('access',{
 status:()=>ipcRenderer.invoke('pin-status'),
 unlock:pin=>ipcRenderer.invoke('pin-unlock',pin),
 configure:options=>ipcRenderer.invoke('pin-configure',options)
});
contextBridge.exposeInMainWorld('profiles',{
 cancelProbe:()=>ipcRenderer.invoke('cancel-probe'),
 answerZone:(token,zone)=>ipcRenderer.invoke('zone-answer',{token,zone}),
 onZone:fn=>ipcRenderer.on('zone-request',(_e,params)=>fn(params)),
 closeZone:fn=>ipcRenderer.on('zone-close',(_e,token)=>fn(token)),
 checkRoute:params=>ipcRenderer.invoke('check-route',params),
 measure:(id,kind)=>ipcRenderer.invoke('measure',id,kind),
 refreshRegion:id=>ipcRenderer.invoke('refresh-region',id),
 list:()=>ipcRenderer.invoke('list'),save:p=>ipcRenderer.invoke('save',p),
 remove:id=>ipcRenderer.invoke('remove',id),
 launch:id=>ipcRenderer.invoke('launch',id),stop:id=>ipcRenderer.invoke('stop',id),
 onNotice:fn=>ipcRenderer.on('notice',(_e,text)=>fn(text)),
 onState:fn=>ipcRenderer.on('state',(_e,list)=>fn(list))
});
