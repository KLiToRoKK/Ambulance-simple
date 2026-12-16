const { parseProxyString } = require('../src/proxy-parse');
const { isIP } = require('node:net');

function parseNaive(raw) {
  let url;
  try { url = new URL(raw); } catch { throw Error('Некорректная ссылка NaïveProxy.'); }
  if (!url.hostname || (url.pathname && url.pathname !== '/') || Number(url.port || 443) < 1) {
    throw Error('Проверьте адрес и порт NaïveProxy.');
  }
  for (const key of url.searchParams.keys()) {
    if (key === 'security') continue;
    if (key !== 'sni') throw Error('Неподдерживаемый параметр NaïveProxy: ' + key);
  }
  if (url.searchParams.getAll('security').some(value => value.toLowerCase() !== 'tls')) {
    throw Error('NaïveProxy поддерживает только security=tls.');
  }
  const server = url.hostname.replace(/^\[|\]$/g, '');
  let username, password;
  try {
    username = decodeURIComponent(url.username);
    password = decodeURIComponent(url.password);
  } catch { throw Error('Некорректное кодирование логина или пароля NaïveProxy.'); }
  return {type:'naive', server, server_port:Number(url.port || 443), username, password,
    tls:{enabled:true, server_name:url.searchParams.get('sni') || server}};
}

const xhttpTuning = ['headers','xPaddingBytes','noGRPCHeader','noSSEHeader','scMaxEachPostBytes',
      'scMinPostsIntervalMs','scMaxBufferedPosts','scStreamUpServerSecs','xmux','xPaddingObfsMode',
      'xPaddingKey','xPaddingHeader','xPaddingPlacement','xPaddingMethod','uplinkHTTPMethod','sessionPlacement',
      'sessionKey','seqPlacement','seqKey','uplinkDataPlacement','uplinkDataKey','uplinkChunkSize'];

function checkedFields(value, allowed, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Ожидается объект ' + label + '.');
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw Error('Неподдерживаемый параметр ' + label + ': ' + key);
  }
  return {...value};
}

function downloadSettings(value) {
  const down = checkedFields(value, ['address','port','network','security','tlsSettings','realitySettings','xhttpSettings'], 'downloadSettings');
  if (down.network && !['xhttp','splithttp'].includes(down.network)) throw Error('Канал загрузки должен использовать XHTTP.');
  down.network = 'xhttp';
  if (down.address !== undefined && (typeof down.address !== 'string' || !down.address || /[\s/@?#]/.test(down.address))) throw Error('Некорректный адрес канала загрузки XHTTP.');
  if (down.port !== undefined && (!Number.isInteger(down.port) || down.port < 1 || down.port > 65535)) throw Error('Некорректный порт канала загрузки XHTTP.');
  if (down.security && !['none','tls','reality'].includes(down.security)) throw Error('Неизвестный режим защиты канала загрузки.');
  if (down.tlsSettings) {
    down.tlsSettings = checkedFields(down.tlsSettings,['serverName','alpn','fingerprint','allowInsecure'], 'downloadSettings.tlsSettings');
    if (down.tlsSettings.allowInsecure !== undefined && down.tlsSettings.allowInsecure !== false) throw Error('Требуется проверка сертификата.');
  }
  if (down.realitySettings) down.realitySettings = checkedFields(down.realitySettings,
    ['serverName','fingerprint','publicKey','password','shortId','spiderX'], 'downloadSettings.realitySettings');
  if (down.xhttpSettings) down.xhttpSettings = checkedFields(down.xhttpSettings,
    ['host','path','mode',...xhttpTuning], 'downloadSettings.xhttpSettings');
  return down;
}

function xhttpSettings(query) {
  const mode = query.get('mode') || 'auto';
  if (!['auto','packet-up','stream-up','stream-one'].includes(mode)) throw Error('Неизвестный режим XHTTP.');
  const settings = {path:query.get('path') || '/', host:query.get('host') || '', mode};
  if (query.get('extra')) {
    let extra;
    try { extra = JSON.parse(query.get('extra')); } catch { throw Error('В параметре extra ожидается JSON-объект.'); }
    if (!extra || typeof extra !== 'object' || Array.isArray(extra)) throw Error('В параметре extra ожидается JSON-объект.');
    for (const [key, value] of Object.entries(extra)) {
      if (key === 'downloadSettings') {
        if (value !== null) settings.downloadSettings = downloadSettings(value);
        continue;
      }
      if (!xhttpTuning.includes(key)) throw Error('Неподдерживаемый параметр XHTTP extra: ' + key);
      settings[key] = value;
    }
  }
  return settings;
}

function outbound(line) {
  const raw = String(line || '').trim().replace(/^(vless|hy2|hysteria2|socks5|naive\+(?:https|quic)|https)\\:\/\//i,'$1://');
  if (!raw || raw.length > 8192) throw Error('Введите ссылку подключения.');
  if (/^naive\+quic:/i.test(raw)) throw Error('Для NaïveProxy требуется ссылка HTTPS. Версия QUIC пока не поддерживается.');
  if (/^(naive\+https|https):\/\//i.test(raw)) return parseNaive(raw);
  if (!/^(vless|hy2|hysteria2):/i.test(raw)) {
    const value=raw.replace(/^["']|["']$/g,'').trim().replace(/^socks5?:\/\//i,'').replace(/\/+$/,'');
    if(!/[@\s;|,]/.test(value)){
      const parts=value.replace(/\[[^\]]+\]/g,'ipv6').split(':');
      const port=v=>/^\d{1,5}$/.test(v) && Number(v)>0 && Number(v)<=65535;
      if(parts.length>=4 && port(parts[1]) && port(parts.at(-1)))
        throw Error('Неоднозначный адрес SOCKS5. Укажите socks5://логин:пароль@сервер:порт.');
    }
    const p = parseProxyString(raw, 'socks5');
    if (p.type !== 'socks5') throw Error('Выберите SOCKS5, VLESS или Hysteria 2.');
    return { type:'socks', version:'5', server:p.host.replace(/^\[|\]$/g,''), server_port:Number(p.port), username:p.username, password:p.password };
  }
  let u;
  try { u = new URL(raw); } catch { throw Error('Некорректная ссылка.'); }
  const q = u.searchParams;
  const hy = u.protocol !== 'vless:';
  const allowed = hy ? ['security','sni','alpn','obfs','obfs-password','insecure'] : ['encryption','flow','security','sni','fp','pbk','sid','type','path','host','serviceName','alpn','allowInsecure','spx','headerType','support-x25519mlkem768','packetEncoding','packet_encoding'];
  if (!hy && ['xhttp','splithttp'].includes((q.get('type') || '').toLowerCase())) allowed.push('mode','extra');
  const unsupported = [...new Set(q.keys())].filter(key => !allowed.includes(key));
  if (unsupported.length) throw Error('Неподдерживаемые параметры подключения: ' + unsupported.join(', '));
  const headerType = (q.get('headerType') || 'none').trim().toLowerCase();
  const transportType = (q.get('type') || 'tcp').toLowerCase();
  if (!['none','http'].includes(headerType)) throw Error('Неподдерживаемый headerType: ' + headerType);
  if (headerType === 'http' && !['tcp','raw'].includes(transportType)) throw Error('headerType=http поддерживается с type=tcp или raw.');
  const insecure = hy && ['1','true'].includes(q.get('insecure'));
  if (q.getAll('insecure').length > 1 || (!insecure && [q.get('insecure'),q.get('allowInsecure')].some(v=>v && !['0','false'].includes(v)))) throw Error('Требуется проверка сертификата.');
  const o = {type:hy?'hysteria2':'vless',server:u.hostname.replace(/^\[|\]$/g,''), server_port:Number(u.port || 443)};
  if (!o.server || !u.username || u.pathname && u.pathname !== '/') throw Error('Проверьте адрес и данные подключения.');
  const secret = decodeURIComponent(u.username);
  if (hy && q.has('security') && q.get('security').toLowerCase() !== 'tls') {
    throw Error('Hysteria 2 поддерживает только security=tls.');
  }
  const security = hy ? 'tls' : q.get('security') || 'none';
  if (security === 'reality' && q.get('spx') && q.get('spx') !== '/') {
    let spiderPath = q.get('spx');
    if (/^%2f/i.test(spiderPath)) spiderPath = decodeURIComponent(spiderPath);
    if (!spiderPath.startsWith('/')) throw Error('В VLESS-ссылке spx должен содержать путь, начинающийся с /.');
    o.spiderPath = spiderPath;
  }
  if (headerType === 'http') {
    const hosts = (q.get('host') || '').split(',').map(s => s.trim()).filter(Boolean);
    const paths = (q.get('path') || '/').split(',').map(s => s.trim());
    o.httpHeader = {type:'http',request:{path:paths,headers:hosts.length ? {Host:hosts} : {}}};
  }
  if (q.has('support-x25519mlkem768')) {
    const value = q.get('support-x25519mlkem768').toLowerCase();
    if (!['true','false','1','0'].includes(value)) throw Error('Параметр support-x25519mlkem768 принимает true или false.');
    if (value === 'true' || value === '1') {
      if (security !== 'reality') throw Error('Режим X25519MLKEM768 требует REALITY.');
      o.hybridReality = true;
    }
  }
  if (!['none','tls','reality'].includes(security)) throw Error('Неизвестный режим TLS.');
  if (security !== 'none') {
    const serverName = (q.get('sni') || o.server).replace(/\\\./g,'.');
    o.tls = {enabled:true,server_name:serverName};
    if (insecure) o.tls.insecure=true;
    if (q.get('alpn')) o.tls.alpn = q.get('alpn').split(',');
    if (q.get('fp') || security === 'reality') o.tls.utls = {enabled:true,fingerprint:q.get('fp') || 'chrome'};
    if (security === 'reality') {
      if (!q.get('pbk')) throw Error('Отсутствует открытый ключ REALITY.');
      o.tls.reality = {enabled:true,public_key:q.get('pbk'),short_id:q.get('sid') || ''};
    }
  }
  if (hy) {
    o.password = secret + (u.password ? ':' + decodeURIComponent(u.password) : '');
    if (q.has('obfs') || q.has('obfs-password')) {
      const type = (q.get('obfs') ?? 'salamander').toLowerCase();
      if (!['salamander','gecko'].includes(type)) throw Error('Для Hysteria 2 поддерживаются obfs=salamander и obfs=gecko.');
      const password = q.get('obfs-password');
      if (!password) throw Error('Укажите пароль обфускации в obfs-password.');
      o.obfs = {type,password};
    }
  } else {
    if (u.password || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(secret)) throw Error('Неверный UUID VLESS.');
    if (q.get('encryption') && q.get('encryption') !== 'none') throw Error('Этот тип шифрования VLESS не поддерживается.');
    // The sing-box JSON field distinguishes an absent setting (default) from an empty string (native UDP).
    const modes = new Map([['auto', undefined], ['', ''], ['none', ''], ['xudp', 'xudp'],
      ['packet', 'packetaddr'], ['packetaddr', 'packetaddr']]);
    const values = [...q.getAll('packetEncoding'), ...q.getAll('packet_encoding')];
    const encodings = new Set(values.map(value => {
      const mode = value.trim().toLowerCase();
      if (!modes.has(mode)) throw Error('Неизвестное значение packetEncoding. Поддерживаются auto, none, xudp, packet и packetaddr.');
      return modes.get(mode);
    }));
    if (encodings.size > 1) throw Error('В ссылке указаны разные значения packetEncoding.');
    const [encoding] = encodings;
    if (encoding !== undefined) o.packet_encoding = encoding;
    o.uuid = secret;
    if (q.get('flow')) o.flow=q.get('flow');
    const transport=transportType;
    if (['xhttp','splithttp'].includes(transport)) {
      o.xhttp = xhttpSettings(q);
    } else if (transport==='ws') o.transport={type:'ws',path:q.get('path')||'/',headers:q.get('host')?{Host:q.get('host')} : {}};
    else if (transport==='grpc') o.transport={type:'grpc',service_name:q.get('serviceName') || ''};
    else if (!['tcp','raw'].includes(transport)) throw Error('Неподдерживаемый транспорт VLESS: '+transport);
  }
  return o;
}

function usesXray(o) {
  const visionTcp = o.type === 'vless' && o.flow === 'xtls-rprx-vision' && o.tls?.reality && !o.transport;
  return Boolean(visionTcp || o.hybridReality || o.spiderPath || o.httpHeader || o.xhttp);
}
function config(o, port) {
  if (usesXray(o)) {

    // The Xray ingress is HTTP over TCP only. UDP packet encoding does not apply to that route.
    const streamSettings = {network:o.xhttp ? 'xhttp' : o.transport?.type || 'raw',security:'none'};
    if (o.tls?.reality) {
      streamSettings.security='reality';
      streamSettings.realitySettings={serverName:o.tls.server_name,fingerprint:o.tls.utls.fingerprint,
        password:o.tls.reality.public_key,shortId:o.tls.reality.short_id,spiderX:o.spiderPath || '/'};
    } else if (o.tls) {
      streamSettings.security='tls';
      streamSettings.tlsSettings={serverName:o.tls.server_name,fingerprint:o.tls.utls?.fingerprint,alpn:o.tls.alpn};
    }
    const down = o.xhttp?.downloadSettings;
    const downUsesDomain = down && !isIP(down.address || o.server);
    if (o.xhttp) {
      streamSettings.xhttpSettings = downUsesDomain ? {...o.xhttp,downloadSettings:{...down,sockopt:{domainStrategy:'ForceIPv4v6'}}} : o.xhttp;
    }
    if (o.httpHeader) streamSettings.rawSettings={header:o.httpHeader};
    if (o.transport?.type === 'ws') streamSettings.wsSettings = {path:o.transport.path,host:o.transport.headers.Host};
    if (o.transport?.type === 'grpc') streamSettings.grpcSettings = {serviceName:o.transport.service_name};
    const user = {id:o.uuid,encryption:'none',flow:o.flow};
    const dns=isIP(o.server) && !downUsesDomain?{}:{dns:{servers:['https+local://1.1.1.1/dns-query']}};
    if(!isIP(o.server))streamSettings.sockopt={domainStrategy:'ForceIPv4v6'};
    return {...dns,log:{loglevel:'error'},inbounds:[{listen:'127.0.0.1',port,protocol:'http'}],
      outbounds:[{protocol:'vless',settings:{vnext:[{address:o.server,port:o.server_port,users:[user]}]},streamSettings}]};
  }
  const tunnel = {...o,tag:'tunnel'};
  const result={log:{level:'error'},inbounds:[{type:'http',listen:'127.0.0.1',listen_port:port}],outbounds:[tunnel],route:{final:'tunnel'}};
  if (!isIP(o.server)) {
    result.dns={servers:[{type:'https',tag:'bootstrap',server:'1.1.1.1',tls:{enabled:true,server_name:'cloudflare-dns.com'}}]};
    tunnel.domain_resolver={server:'bootstrap',strategy:'prefer_ipv4'};

  }
  return result;
}
module.exports={outbound,config,usesXray};
