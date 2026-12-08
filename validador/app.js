
// ═════════════════════════════════════════════════════════════
//  CONFIGURACIÓN
// ═════════════════════════════════════════════════════════════
// La hoja de Google NO se escribe aquí: este repositorio y la página son públicos.
// Se configura desde “Base de médicos → Conexión con Google Sheets” (queda en el navegador)
// o con un enlace del tipo  …/validador/#hoja=ID_DE_LA_HOJA  que se comparte solo con el equipo.
// Si prefiere dejarla fija para todos, escriba aquí el ID (es la parte entre /d/ y /edit del enlace).
const CONFIG = {
  SHEET_ID: '',
  GAS_URL: '',              // Respaldo opcional: Apps Script que devuelve la base en JSON
  CONN_KEY: 'cmc_validador_conexion_v1',
  WORK_KEY: 'cmc_validador_trabajo_v1',
  // Pestaña con el personal interno / autorizado (columnas Nombre, Correo). Se prueban estos nombres en orden.
  STAFF_SHEETS: ['Hoja 2','Hoja2','Sheet2','Internos','Autorizados','Personal'],
  STAFF_KEY: 'cmc_personal_interno_v1',
  DB_KEY: 'cmc_medicos_db_v2',
  SET_KEY: 'cmc_validador_settings_v2'
};

const state = {
  db: null,                 // {map:Map, list:[], index:Map, count, source, updatedAt}
  staff: null,              // {byEmail:Map, list:[{nombre,correo,tk}], count, source, updatedAt}
  fileName: '', raw: null,  // raw = {headers, rows}
  attendees: [], byKey: new Map(),
  overrides: {},            // key -> código corregido
  accepted: {},             // key -> código aceptado manualmente
  filter: 'all',
  vSort: {col:'nombreCompleto', dir:'asc'},
  wSort: {col:'apellido', dir:'asc'},
  prov: null,
  sesion: null,             // duración de la actividad {inicio, fin, min, origen}
  settings: {minTime:0, evento:'', dur:'', pct:''},
  // Aprobación de inscritos (reporte de inscripción de Zoom)
  reg: {fileName:'', raw:null, list:[], byKey:new Map(), overrides:{}, accepted:{}, filter:'all', sort:{col:'nombreCompleto',dir:'asc'}, hasZoom:false, fresh:false}
};

// ═════════════════════════════════════════════════════════════
//  UTILIDADES
// ═════════════════════════════════════════════════════════════
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const stripAccents = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const normHeader = h => stripAccents(h).replace(/\uFEFF/g,'').toLowerCase().replace(/[^a-z0-9()]+/g,' ').trim();
const lowerSearch = s => stripAccents(s).toLowerCase();
// Nombre propio con partículas en minúscula: “María de los Ángeles Mora y Solís”
const PARTICLES = new Set(['de','del','la','las','los','y','e','da','das','do','dos','van','von','di']);
function titleCase(s){
  s = String(s ?? '').trim().replace(/\s+/g,' ').toLowerCase();
  s = s.replace(/(^|[\s\-'])([a-zñáéíóúü])/g, (m,a,b) => a + b.toUpperCase());
  return s.split(' ').map((w,i) => i>0 && PARTICLES.has(w.toLowerCase()) ? w.toLowerCase() : w).join(' ');
}
function fmtDate(iso){ if(!iso) return '—'; const d=new Date(iso); return d.toLocaleDateString('es-CR')+' '+d.toLocaleTimeString('es-CR',{hour:'2-digit',minute:'2-digit'}); }
function toast(msg){ const t=$('toast'); t.textContent=msg; t.classList.add('show'); clearTimeout(t._h); t._h=setTimeout(()=>t.classList.remove('show'),2600); }
function showMsg(id, type, html){ const el=$(id); if(!type){el.className='msg';el.innerHTML='';return;} el.className='msg '+type; el.innerHTML=html; }
function safeName(s, def){ return (String(s||'').trim() || def).replace(/[\\/:*?"<>|]+/g,'-'); }
function lsGet(k){ try{ return JSON.parse(localStorage.getItem(k)); }catch(e){ return null; } }
function lsSet(k,v){ try{ localStorage.setItem(k, JSON.stringify(v)); return true; }catch(e){ return false; } }
const plural = (n, uno, varios) => n===1 ? uno : varios;

// ── Conexión con la hoja de Google (configurable, sin escribirla en el código)
const conn = {sheetId:'', gasUrl:''};
function parseSheetId(v){
  v = String(v||'').trim(); if (!v) return '';
  const m = v.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/) || v.match(/^([a-zA-Z0-9_-]{20,})$/);
  return m ? m[1] : null;
}
function cleanGasUrl(v){
  v = String(v||'').trim(); if (!v) return '';
  return /^https:\/\/script\.google(usercontent)?\.com\//.test(v) ? v : null;
}
function loadConn(){
  const saved = lsGet(CONFIG.CONN_KEY) || {};
  conn.sheetId = saved.sheetId || CONFIG.SHEET_ID || '';
  conn.gasUrl  = saved.gasUrl  ?? CONFIG.GAS_URL ?? '';
  // Enlace para el equipo: #hoja=ID (&respaldo=URL). Se guarda y se quita de la barra de direcciones.
  const h = new URLSearchParams(location.hash.replace(/^#/,''));
  const hid = parseSheetId(h.get('hoja')), hgas = cleanGasUrl(h.get('respaldo'));
  if (hid){
    const changed = hid!==conn.sheetId;
    conn.sheetId = hid; if (hgas) conn.gasUrl = hgas;
    lsSet(CONFIG.CONN_KEY, {...conn});
    try{ history.replaceState(null, '', location.pathname + location.search); }catch(e){}
    return changed ? 'link' : '';
  }
  return '';
}
const sheetUrl = (extra='') => `https://docs.google.com/spreadsheets/d/${conn.sheetId}/gviz/tq?tqx=out:csv&headers=1${extra}&t=${Date.now()}`;
// Provincias: siempre en este orden. Se reconocen sin importar tildes o mayúsculas (“san jose”, “LIMON”).
const PROV_ORDER = ['San José','Alajuela','Cartago','Heredia','Guanacaste','Puntarenas','Limón','Fuera de Costa Rica'];
function canonProv(v){
  const k = lowerSearch(v).replace(/[^a-z ]/g,' ').replace(/\s+/g,' ').trim();
  if (!k) return '';
  const hit = PROV_ORDER.find(x => lowerSearch(x)===k);
  if (hit) return hit;
  if (/fuera|extranjer|otro pais|exterior|internacional|outside|abroad/.test(k)) return 'Fuera de Costa Rica';
  return titleCase(v);
}
const provRank = p => { const i=PROV_ORDER.indexOf(p); return i>=0 ? i : (p ? 50 : 99); };

// Normaliza el código profesional: quita "MED", espacios, puntos, ceros a la izquierda
function normCode(raw){
  let s = stripAccents(String(raw ?? '')).toUpperCase().trim();
  if (!s) return '';
  if (/^(N\/?A|NO|NINGUNO|NINGUNA|NO TENGO|SIN CODIGO|PENDIENTE|-+|\.+|X+|0+)$/.test(s)) return '';
  s = s.replace(/^(MED|CMC|COD|CODIGO|CODIGO PROFESIONAL)[\s.:#\-]*/,'');
  const d = s.replace(/\D/g,'');
  return d ? d.replace(/^0+/,'') : '';
}

// ── CSV robusto: comillas, comillas escapadas, CRLF, separador , ; o tab
function detectDelimiter(text){
  const sample = text.slice(0, 20000); const c = {',':0,';':0,'\t':0}; let q=false;
  for (const ch of sample){ if(ch==='"') q=!q; else if(!q && ch in c) c[ch]++; }
  return Object.entries(c).sort((a,b)=>b[1]-a[1])[0][0];
}
function parseCSV(text){
  const delim = detectDelimiter(text);
  const rows=[]; let row=[], f='', q=false;
  for (let i=0;i<text.length;i++){
    const ch=text[i];
    if (q){ if(ch==='"'){ if(text[i+1]==='"'){f+='"';i++;} else q=false; } else f+=ch; continue; }
    if (ch==='"') q=true;
    else if (ch===delim){ row.push(f); f=''; }
    else if (ch==='\n'){ row.push(f); rows.push(row); row=[]; f=''; }
    else if (ch!=='\r') f+=ch;
  }
  if (f!=='' || row.length){ row.push(f); rows.push(row); }
  return rows.map(r=>r.map(c=>c.trim())).filter(r=>r.some(c=>c!==''));
}
// Lee archivo en cualquier codificación (UTF-8, UTF-16 de WebEx, Windows-1252) o Excel
async function fileToRows(file){
  const buf = new Uint8Array(await file.arrayBuffer());
  if (/\.xlsx?$/i.test(file.name)){
    if (typeof XLSX==='undefined') throw new Error('No se pudo cargar la librería de Excel (requiere internet). Use el CSV.');
    const wb = XLSX.read(buf, {type:'array'});
    const ws = wb.Sheets[wb.SheetNames[0]];
    return XLSX.utils.sheet_to_json(ws,{header:1,raw:false,defval:''}).map(r=>r.map(c=>String(c).trim())).filter(r=>r.some(c=>c!==''));
  }
  let text;
  if (buf[0]===0xFF && buf[1]===0xFE) text = new TextDecoder('utf-16le').decode(buf);
  else if (buf[0]===0xFE && buf[1]===0xFF) text = new TextDecoder('utf-16be').decode(buf);
  else {
    let zeros=0; for(let i=1;i<Math.min(buf.length,600);i+=2) if(buf[i]===0) zeros++;
    if (zeros>120) text = new TextDecoder('utf-16le').decode(buf);
    else { text = new TextDecoder('utf-8').decode(buf); if (text.includes('�')) text = new TextDecoder('windows-1252').decode(buf); }
  }
  return parseCSV(text.replace(/^\uFEFF/,''));
}

// ── Coincidencia de nombres (tolera tildes, orden, segundo nombre, 1 error de tipeo)
const STOP = new Set(['DE','DEL','LA','LAS','LOS','Y','DR','DRA','DOCTOR','DOCTORA','LIC','LICDA','MSC','MD','DRE']);
function tokens(s){ return stripAccents(s).toUpperCase().replace(/[^A-Z\s]/g,' ').split(/\s+/).filter(t=>t.length>1 && !STOP.has(t)); }
function lev1(a,b){
  if (a.length>b.length) [a,b]=[b,a];
  let i=0,j=0,d=0;
  while(i<a.length && j<b.length){ if(a[i]===b[j]){i++;j++;continue;} if(++d>1) return false; if(a.length===b.length) i++; j++; }
  return d + (b.length-j) + (a.length-i) <= 1;
}
function tokMatch(a,b){
  if (a===b) return true;
  if (a.length>=4 && b.length>=4){
    if (a.startsWith(b) || b.startsWith(a)) return true;
    if (Math.abs(a.length-b.length)<=1 && lev1(a,b)) return true;
  }
  return false;
}
function nameScore(ta, tb){
  if (!ta.length || !tb.length) return {score:0, matches:0};
  const used=new Set(); let m=0;
  for (const x of ta) for (let k=0;k<tb.length;k++){ if(!used.has(k) && tokMatch(x,tb[k])){ used.add(k); m++; break; } }
  return {score: m/Math.min(ta.length,tb.length), matches:m};
}
const namesAgree = (ta,tb,r) => r.matches >= Math.min(2, ta.length, tb.length) && r.matches>0;

// ── Tiempos: “95”, “1:35:00”, “1 h 35 min”, “1h35m”, columnas en segundos u horas
function timeUnit(header){
  const h = normHeader(header||'');
  if (/segundo|second|\(s\)|\(seg\)/.test(h)) return 's';
  if (/\(horas?\)|\(hours?\)|\(h\)/.test(h)) return 'h';
  return 'min';
}
function parseTime(v, unit='min'){
  v = stripAccents(String(v??'')).trim().toLowerCase(); if(!v) return 0;
  let m;
  if ((m=v.match(/^(\d+):(\d{1,2}):(\d{1,2})$/))) return +m[1]*60 + +m[2] + +m[3]/60;
  if ((m=v.match(/^(\d+):(\d{1,2})$/))) return +m[1]*60 + +m[2];
  const num = x => parseFloat(String(x).replace(',','.'));
  const h  = v.match(/(\d+(?:[.,]\d+)?)\s*(?:horas?|hrs?|hours?|h)(?![a-z])/);
  const mi = v.match(/(\d+(?:[.,]\d+)?)\s*(?:minutos?|minutes?|mins?|m)(?![a-z])/);
  const s  = v.match(/(\d+(?:[.,]\d+)?)\s*(?:segundos?|seconds?|secs?|seg|s)(?![a-z])/);
  if (h || mi || s) return (h?num(h[1])*60:0) + (mi?num(mi[1]):0) + (s?num(s[1])/60:0);
  const n = num(v.replace(/[^\d.,]/g,'')); if (isNaN(n)) return 0;
  return unit==='s' ? n/60 : unit==='h' ? n*60 : n;
}
// ── Fechas y horas de entrada/salida (para no contar dos veces las conexiones simultáneas)
function detectDateOrder(vals){
  let dm=0, md=0;
  for (const v of vals){ const m=String(v).match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})/); if(!m) continue; if(+m[1]>12) dm++; else if(+m[2]>12) md++; }
  return dm>md ? 'dmy' : 'mdy';
}
function parseDT(v, order){
  v = String(v??'').trim().toLowerCase().replace(/a\.\s*m\./g,'am').replace(/p\.\s*m\./g,'pm');
  if (!v) return NaN;
  let y=1970, mo=1, d=1, rest=v, m;
  if ((m=v.match(/^(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})[\sT,]*(.*)$/))){ y=+m[1]; mo=+m[2]; d=+m[3]; rest=m[4]; }
  else if ((m=v.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})[\s,]*(.*)$/))){
    if (order==='dmy'){ d=+m[1]; mo=+m[2]; } else { mo=+m[1]; d=+m[2]; }
    y=+m[3]; if (y<100) y+=2000; rest=m[4];
  }
  const t = rest.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?/);
  if (!t) return NaN;
  let h=+t[1]; const mi=+t[2], s=+(t[3]||0);
  if (t[4]==='pm' && h<12) h+=12; if (t[4]==='am' && h===12) h=0;
  const ms = Date.UTC(y, mo-1, d, h, mi, s);
  return isNaN(ms) ? NaN : ms;
}
// Minutos cubiertos por un conjunto de intervalos [inicio, fin] (los traslapes cuentan una vez)
function unionMin(iv){
  if (!iv || !iv.length) return 0;
  const s=[...iv].sort((a,b)=>a[0]-b[0]); let tot=0, cs=s[0][0], ce=s[0][1];
  for (let i=1;i<s.length;i++){ const [a,b]=s[i]; if (a<=ce){ if (b>ce) ce=b; } else { tot+=ce-cs; cs=a; ce=b; } }
  return (tot + ce - cs) / 60000;
}

// ═════════════════════════════════════════════════════════════
//  BASE DE DATOS
// ═════════════════════════════════════════════════════════════
function pairsFromRows(rows){
  let hi = rows.findIndex((r,i)=> i<20 && r.some(c=>/codigo|profesional/.test(normHeader(c))));
  let ci=0, ni=1;
  if (hi>=0){
    const H=rows[hi].map(normHeader);
    ci = H.findIndex(h=>h.includes('codigo')||h.includes('profesional')); if(ci<0) ci=0;
    ni = H.findIndex(h=>h.includes('nombre')); if(ni<0) ni = ci===0?1:0;
  }
  const out=[], seen=new Set();
  for (let i=hi+1;i<rows.length;i++){
    const r=rows[i]; const c=normCode(r[ci]); if(!c || seen.has(c)) continue;
    seen.add(c); out.push([c, String(r[ni]||'').trim()]);
  }
  return out;
}
function setDB(pairs, source, updatedAt, save=true){
  const map=new Map(), list=[], index=new Map();
  pairs.forEach(([c,n],i)=>{
    const tk=tokens(n); map.set(c,n); list.push({codigo:c, nombre:n, tk, s:tk.join(' ')});
    for (const t of new Set(tk)){ let a=index.get(t); if(!a){a=[];index.set(t,a);} a.push(i); }
  });
  state.db = {map, list, index, count:list.length, source, updatedAt};
  if (save) lsSet(CONFIG.DB_KEY, {source, updatedAt, pairs});
  renderDBInfo();
  revalidateAll();
}
function setPill(cls, text){
  $('db-status').dataset.state=cls; $('db-status-text').textContent=text;
  if (cls==='loading') $('db-status-sub').textContent='Google Sheets'; else updatePillSub();
}
function renderDBInfo(){
  const db=state.db;
  $('badge-db').textContent = db ? db.count.toLocaleString('es-CR') : 0;
  $('db-count').textContent = db ? db.count.toLocaleString('es-CR') : '—';
  $('db-source').textContent = db ? db.source : '—';
  $('db-date').textContent = db ? fmtDate(db.updatedAt) : '—';
}
async function fetchFromSheet(){
  if (!conn.sheetId) throw new Error('no se ha configurado la hoja');
  const r = await fetch(sheetUrl(), {cache:'no-store'});
  if (!r.ok) throw new Error('HTTP '+r.status);
  const t = await r.text();
  if (/^\s*</.test(t)) throw new Error('la hoja no es pública');
  return pairsFromRows(parseCSV(t));
}
async function fetchFromGAS(){
  if (!conn.gasUrl) throw new Error('sin respaldo configurado');
  const r = await fetch(conn.gasUrl); if(!r.ok) throw new Error('HTTP '+r.status);
  const j = await r.json(); if(!Array.isArray(j)||!j.length) throw new Error('respuesta vacía');
  const keys=Object.keys(j[0]); return pairsFromRows([keys, ...j.map(o=>keys.map(k=>String(o[k]??'')))]);
}
async function refreshDB(manual=false){
  renderConn();
  if (!conn.sheetId && !conn.gasUrl){
    if (state.db){ setPill('warn','Usando copia guardada'); return; }
    setPill('err','Configure la base');
    $('db-status-sub').textContent='Toque para conectar la hoja';
    showMsg('db-msg','info','Para empezar, pegue abajo el enlace de la hoja de Google con la base de médicos, o cárguela desde un archivo CSV o Excel.');
    showMsg('val-msg','info','Antes de validar, conecte la base de médicos en <b>Base de médicos</b> (menú lateral).');
    $('conn-panel').open=true;
    return;
  }
  setPill('loading','Sincronizando base…');
  const errors=[];
  for (const [fn,label] of [[fetchFromSheet,'Google Sheets'],[fetchFromGAS,'Apps Script (respaldo)']]){
    try{
      const pairs = await fn();
      if (pairs.length < 10) throw new Error('muy pocos registros ('+pairs.length+')');
      setDB(pairs, label, new Date().toISOString());
      setPill('ok', `${pairs.length.toLocaleString('es-CR')} médicos`);
      showMsg('db-msg', null);
      if ($('val-msg').textContent.includes('conecte la base') || $('val-msg').textContent.includes('No hay base de médicos')) showMsg('val-msg', null);
      if (manual) toast('Base actualizada: '+pairs.length.toLocaleString('es-CR')+' registros');
      return;
    }catch(e){ errors.push(label+': '+e.message); }
  }
  const detail = errors.map(esc).join('<br>');
  if (state.db){
    setPill('warn', 'Usando copia guardada');
    showMsg('db-msg','warn',`No se pudo sincronizar; se usa la copia guardada.<br><span style="font-size:12px">${detail}</span><br>Verifique que la hoja esté compartida como <b>“Cualquier persona con el enlace – Lector”</b>.`);
  } else {
    setPill('err','Sin base de médicos');
    showMsg('db-msg','err',`No se pudo cargar la base de datos.<br><span style="font-size:12px">${detail}</span><br>Compártala como <b>“Cualquier persona con el enlace – Lector”</b> o cárguela manualmente con un CSV/Excel.`);
    showMsg('val-msg','err','No hay base de médicos para validar. Ábrala desde <b>Base de médicos</b> en el menú.');
  }
  if (manual) toast('No se pudo actualizar la base');
}
function loadDBCache(){
  const c = lsGet(CONFIG.DB_KEY);
  if (c && Array.isArray(c.pairs) && c.pairs.length){ setDB(c.pairs, c.source+' (caché)', c.updatedAt, false); setPill('warn',`${c.pairs.length.toLocaleString('es-CR')} médicos`); }
}
function searchDB(q){
  const db=state.db; if(!db) return [];
  const raw=q.trim(); if (raw.length<2) return [];
  const asCode = normCode(raw);
  if (asCode && /^[\sA-Za-z.:#-]*\d[\d\s.\-]*$/.test(raw)){
    const exact = db.map.has(asCode) ? [{codigo:asCode,nombre:db.map.get(asCode)}] : [];
    const pref = db.list.filter(r=>r.codigo!==asCode && r.codigo.startsWith(asCode)).slice(0,49);
    return exact.concat(pref);
  }
  const t = tokens(raw); if(!t.length) return [];
  return db.list.filter(r=>t.every(x=>r.tk.some(y=>y.startsWith(x)))).slice(0,100);
}
// Sugerencias de código buscando el nombre de la persona en la BD
function suggestByName(tk){
  const db=state.db; if(!db || tk.length<2) return [];
  const counts=new Map();
  for (const t of new Set(tk)){ const p=db.index.get(t); if(!p) continue; for(const i of p) counts.set(i,(counts.get(i)||0)+1); }
  const cands=[];
  for (const [i,c] of counts){ if(c<2) continue; const r=db.list[i]; const s=nameScore(tk, r.tk); if(s.matches>=2 && s.score>=0.75) cands.push({codigo:r.codigo, nombre:r.nombre, score:s.score, matches:s.matches}); }
  cands.sort((a,b)=> b.matches-a.matches || b.score-a.score);
  return cands.slice(0,3);
}

// ═════════════════════════════════════════════════════════════
//  PERSONAL INTERNO / AUTORIZADO (Hoja 2: Nombre, Correo)
// ═════════════════════════════════════════════════════════════
function staffFromRows(rows){
  const hi = rows.findIndex((r,i)=> i<20 && r.some(c=>/correo|email/.test(normHeader(c))));
  if (hi<0) return null;
  const H=rows[hi].map(normHeader);
  // Si la pestaña pedida no existe, Google devuelve la primera (la base de médicos): se descarta
  if (H.some(h=>h.includes('codigo')||h.includes('profesional'))) return null;
  const ei=H.findIndex(h=>h.includes('correo')||h.includes('email'));
  let ni=H.findIndex(h=>h.includes('nombre')); if(ni<0) ni = ei===0?1:0;
  const out=[], seen=new Set();
  for (let i=hi+1;i<rows.length;i++){
    const nombre=String(rows[i][ni]||'').trim().replace(/\s+/g,' ');
    const correo=String(rows[i][ei]||'').trim().toLowerCase();
    if (!nombre && !correo.includes('@')) continue;
    const k = correo.includes('@') ? correo : 'n:'+tokens(nombre).join(' ');
    if (seen.has(k)) continue; seen.add(k);
    out.push([nombre, correo.includes('@')?correo:'']);
  }
  return out;
}
function setStaff(pairs, source, updatedAt, save=true){
  const byEmail=new Map(), list=[];
  pairs.forEach(([nombre,correo])=>{ const r={nombre, correo, tk:tokens(nombre)}; list.push(r); if(correo) byEmail.set(correo,r); });
  state.staff={byEmail, list, count:list.length, source, updatedAt};
  if (save) lsSet(CONFIG.STAFF_KEY,{source,updatedAt,pairs});
  renderStaffInfo();
  revalidateAll();
}
function renderStaffInfo(){
  const st=state.staff;
  $('staff-count').textContent = st ? st.count.toLocaleString('es-CR') : '—';
  $('staff-source').textContent = st ? st.source : 'No cargada';
  $('staff-date').textContent = st ? fmtDate(st.updatedAt) : '—';
  updatePillSub();
}
function updatePillSub(){
  if ($('db-status').dataset.state==='loading') return;
  const db=state.db, st=state.staff;
  $('db-status-sub').textContent = (db ? 'Actualizada '+fmtDate(db.updatedAt) : 'Toque para resolverlo') + (st ? ' · '+st.count+' internos' : '');
}
async function fetchStaff(){
  const errs=[];
  for (const name of CONFIG.STAFF_SHEETS){
    try{
      const r=await fetch(sheetUrl('&sheet='+encodeURIComponent(name)),{cache:'no-store'}); if(!r.ok) throw new Error('HTTP '+r.status);
      const t=await r.text(); if(/^\s*</.test(t)) throw new Error('no pública');
      const pairs=staffFromRows(parseCSV(t));
      if (pairs && pairs.length) return {pairs, name};
      errs.push(name+': no existe o no tiene columna Correo');
    }catch(e){ errs.push(name+': '+e.message); }
  }
  throw new Error(errs.join('; '));
}
async function refreshStaff(manual=false){
  if (!conn.sheetId){ if (!state.staff) renderStaffInfo(); return; }
  try{
    const {pairs,name}=await fetchStaff();
    setStaff(pairs,'Google Sheets · '+name,new Date().toISOString());
    if (manual) toast('Personal interno actualizado: '+pairs.length+' personas');
  }catch(e){
    if (!state.staff) renderStaffInfo();
    if (manual) toast('No se pudo leer la lista de personal interno');
  }
}
function loadStaffCache(){
  const c=lsGet(CONFIG.STAFF_KEY);
  if (c && Array.isArray(c.pairs) && c.pairs.length) setStaff(c.pairs, c.source+' (caché)', c.updatedAt, false);
  else renderStaffInfo();
}
// ¿Es personal interno? Primero por correo; si no, por nombre completo (todas las palabras de la lista interna, mínimo 2)
function matchStaff(a){
  const st=state.staff; if(!st) return null;
  if (a.correo && st.byEmail.has(a.correo)) return {r:st.byEmail.get(a.correo), via:'correo'};
  if (a.tk.length<2) return null;
  let best=null;
  for (const r of st.list){
    if (r.tk.length<2) continue;
    const m=nameScore(r.tk,a.tk);
    if (m.matches>=2 && m.matches===r.tk.length && (!best || m.matches>best.m)) best={r,m:m.matches};
  }
  return best ? {r:best.r, via:'nombre'} : null;
}

// ═════════════════════════════════════════════════════════════
//  LECTURA DE REPORTES (asistencia e inscripción)
// ═════════════════════════════════════════════════════════════
const ALIASES = {
  entrada:['hora de entrada','hora de ingreso','hora de union','hora de conexion','fecha y hora de entrada','join time','entrada','ingreso','join'],
  salida:['hora de salida','hora de desconexion','fecha y hora de salida','leave time','salida','leave'],
  segundoApellido:['segundo apellido','2do apellido','second last name'],
  nombreCompleto:['nombre completo','nombre (nombre original)','nombre del participante','nombre del asistente','participante','asistente','display name','full name','name','nombre para mostrar','nombre y apellidos'],
  nombre:['nombre','nombres','first name','nombre de pila'],
  apellido:['apellido','apellidos','primer apellido','last name'],
  correo:['correo electronico','correo','email','e mail','correo electronico del usuario','direccion de correo electronico','email address','correo del asistente'],
  tiempo:['tiempo en la sesion (minutos)','duracion (minutos)','duration (minutes)','duracion (segundos)','duration (seconds)','tiempo en la reunion (minutos)','tiempo de asistencia (minutos)','duracion de asistencia','attendance duration','minutos','tiempo en la sesion','duracion','duration','tiempo'],
  codigo:['codigo profesional','cod profesional','codigo','codigo medico','codigo de colegiado','numero de colegiado','colegiado'],
  provincia:['provincia','province'],
  estadoZoom:['estado de aprobacion','estado de la aprobacion','approval status','aprobacion','approval'],
  fechaReg:['fecha y hora de registro','fecha de registro','hora de registro','registration time','fecha y hora de inscripcion','fecha de inscripcion']
};
// Columnas que se parecen pero no son (p. ej. “Código postal” no es el código profesional)
const EXCLUDE = {
  codigo:/postal|zip|pais|area|telefono|phone/,
  tiempo:/hora de|join|leave|entrada|salida|registro|inscripcion/,
  nombre:/usuario|user name|archivo/
};
function mapColumns(headers){
  const H=headers.map(normHeader), map={}, used=new Set();
  const ok=(f,k)=>!used.has(k) && !(EXCLUDE[f] && EXCLUDE[f].test(H[k]));
  for (const f in ALIASES) for (const a of ALIASES[f]){ const i=H.findIndex((h,k)=>ok(f,k)&&h===a); if(i>=0){map[f]=i;used.add(i);break;} }
  for (const f in ALIASES){ if(map[f]!==undefined) continue;
    for (const a of ALIASES[f]){ if(a.length<5) continue; const i=H.findIndex((h,k)=>ok(f,k)&&h.includes(a)); if(i>=0){map[f]=i;used.add(i);break;} } }
  return map;
}
function findHeader(rows){
  let best=-1, bestMap=null, bestScore=0;
  for (let i=0;i<Math.min(rows.length,40);i++){
    const m=mapColumns(rows[i]); const sc=Object.keys(m).length + (m.correo!==undefined?2:0);
    if (sc>bestScore && (m.correo!==undefined || m.nombre!==undefined || m.nombreCompleto!==undefined)){ best=i; bestMap=m; bestScore=sc; }
  }
  return {best, map:bestMap, score:bestScore};
}
// Nombre y clave de una fila: por correo si lo tiene; si no, por nombre
function personFromRow(get){
  const correo=get('correo').toLowerCase();
  const nombre=titleCase(get('nombre')), apellido=titleCase(get('apellido')), seg=titleCase(get('segundoApellido'));
  let full=titleCase(get('nombreCompleto')) || [nombre,apellido,seg].filter(Boolean).join(' ');
  const validEmail = correo.includes('@');
  if (!validEmail && !full) return null;
  const key = validEmail ? correo : 'n:'+tokens(full).join(' ');
  if (key==='n:') return null;
  return {key, nombre: nombre || (!apellido ? full : ''), apellido, segundoApellido:seg, nombreCompleto:full, correo: validEmail?correo:''};
}
const fillBlanks = (a, p) => { for (const k of ['nombre','apellido','segundoApellido','nombreCompleto','correo']) if(!a[k] && p[k]) a[k]=p[k]; };

function processRows(rows){
  const {best, map:m, score} = findHeader(rows);
  if (best<0 || score<3) throw new Error('No se reconocieron las columnas del reporte. Debe tener al menos nombre/correo y tiempo o código.');
  const body=rows.slice(best+1);
  const get=(r,f)=> m[f]!==undefined ? String(r[m[f]]??'').trim() : '';
  const hasIv = m.entrada!==undefined && m.salida!==undefined;
  const order = hasIv ? detectDateOrder(body.flatMap(r=>[get(r,'entrada'),get(r,'salida')])) : 'mdy';
  const unit = m.tiempo!==undefined ? timeUnit(rows[best][m.tiempo]) : 'min';
  const data=new Map(); let used=0;
  for (const r of body){
    const p = personFromRow(f=>get(r,f)); if(!p) continue;
    used++;
    let dur = m.tiempo!==undefined ? parseTime(get(r,'tiempo'), unit) : 0;
    let iv=null;
    if (hasIv){ const s=parseDT(get(r,'entrada'),order), e=parseDT(get(r,'salida'),order); if(!isNaN(s) && !isNaN(e) && e>s) iv=[s,e]; }
    if (m.tiempo===undefined && iv) dur=(iv[1]-iv[0])/60000;
    const codigo=get(r,'codigo'), provincia=canonProv(get(r,'provincia'));
    let a=data.get(p.key);
    if (!a){ a={...p, tiempo:0, codigo, provincia, sesiones:0, ivs:[], ivOk:true}; data.set(p.key,a); }
    else { fillBlanks(a,p); if(!a.codigo&&codigo)a.codigo=codigo; if(!a.provincia&&provincia)a.provincia=provincia; }
    a.tiempo+=dur; a.sesiones++;
    if (iv) a.ivs.push(iv); else a.ivOk=false;
  }
  const list=[...data.values()];
  list.forEach(a=>{
    a.tiempoBruto=a.tiempo; a.traslape=false;
    if (!a.ivOk || !a.ivs.length) a.ivs=null;
    // Conexiones simultáneas (dos dispositivos): se cuenta el tiempo real cubierto.
    // Tolerancia de 1 min por conexión, porque Zoom redondea cada duración hacia arriba.
    if (a.ivs && a.sesiones>1){ const u=unionMin(a.ivs); if (a.tiempo-u > a.sesiones){ a.tiempo=u; a.traslape=true; } }
    a.tiempo=Math.round(a.tiempo*10)/10; a.tiempoBruto=Math.round(a.tiempoBruto*10)/10;
    a.tk=tokens(a.nombreCompleto);
  });
  return {list, map:m, headers:rows[best], dataRows:body, usedRows:used, hasIv, sesion:sessionSpan(rows, best, body, get, hasIv, order)};
}

// ── Duración de la actividad: desde que inició hasta que finalizó.
// 1) Si el reporte trae el bloque de datos de la reunión (Zoom: “Hora de inicio”, “Hora de finalización”), se usa ese.
// 2) Si no, desde la primera entrada hasta la última salida de los asistentes.
function sessionSpan(rows, best, body, get, hasIv, order){
  for (let i=0;i<best;i++){
    const H=rows[i].map(normHeader);
    const si=H.findIndex(h=>/(^| )(hora|fecha y hora|fecha) de inicio|start time|^inicio$/.test(h));
    const ei=H.findIndex(h=>/finalizacion|(hora|fecha y hora) de (fin|termino|cierre)|end time|^fin$/.test(h));
    const di=H.findIndex(h=>/^(duracion|duration)/.test(h));
    if (si<0 && di<0) continue;
    const v=rows[i+1]; if (!v) continue;
    const ord=detectDateOrder([v[si],v[ei]].filter(Boolean).concat(body.slice(0,50).flatMap(r=>[get(r,'entrada')])));
    const ini = si>=0 ? parseDT(v[si], ord) : NaN, fin = ei>=0 ? parseDT(v[ei], ord) : NaN;
    if (!isNaN(ini) && !isNaN(fin) && fin>ini) return {inicio:ini, fin, min:(fin-ini)/60000, origen:'Hora de inicio y de finalización que indica el reporte'};
    const d = di>=0 ? parseTime(v[di], timeUnit(rows[i][di])) : 0;
    if (d>0) return {inicio: isNaN(ini)?null:ini, fin: isNaN(ini)?null:ini+d*60000, min:d, origen:'Duración que indica el reporte'};
  }
  if (hasIv){
    let ini=Infinity, fin=-Infinity;
    for (const r of body){ const a=parseDT(get(r,'entrada'),order), b=parseDT(get(r,'salida'),order); if(!isNaN(a)&&!isNaN(b)&&b>a){ if(a<ini) ini=a; if(b>fin) fin=b; } }
    if (fin>ini) return {inicio:ini, fin, min:(fin-ini)/60000, origen:'Desde la primera entrada hasta la última salida de los asistentes'};
  }
  return null;
}
const durText = m => { m=Math.round(m||0); const h=Math.floor(m/60), r=m%60; return (h ? h+' h ' : '') + (h ? String(r).padStart(2,'0') : r) + ' min'; };
const fmtClock = ms => new Date(ms).toLocaleTimeString('es-CR',{timeZone:'UTC',hour:'numeric',minute:'2-digit'});
const fmtDay = ms => new Date(ms).getUTCFullYear()>1970 ? new Date(ms).toLocaleDateString('es-CR',{timeZone:'UTC'}) : '';
function sesionTxt(full){
  const x=state.sesion; if (!x) return '';
  const rango = x.inicio!=null ? ` (${fmtClock(x.inicio)} – ${fmtClock(x.fin)})` : '';
  return full ? `${durText(x.min)}${rango}` : `Duración de la actividad: ${durText(x.min)}${rango}`;
}

async function handleAttendeeFile(file){
  if (!file) return;
  if (!checkFile(file, 'val-msg')) return;
  showMsg('val-msg', null);
  try{
    const rows = await fileToRows(file);
    loadAttendees(rows, file.name);
    toast(state.attendees.length+' asistentes cargados');
  }catch(e){ showMsg('val-msg','err',esc(e.message)); }
  $('file-att').value='';
}
// Carga un reporte ya leído (desde un archivo o desde el trabajo guardado)
function loadAttendees(rows, fileName, saved){
    const res = processRows(rows);
    if (!res.list.length) throw new Error('No se encontraron asistentes en el archivo.');
    state.fileName=fileName; state.raw={headers:res.headers, rows:res.dataRows}; state.rows=rows;
    state.attendees=res.list; state.byKey=new Map(res.list.map(a=>[a.key,a]));
    state.overrides=saved?.overrides||{}; state.accepted=saved?.accepted||{}; state.filter='all'; state.prov=null;
    // El nombre de la actividad se toma siempre del archivo nuevo, para no arrastrar el del evento anterior
    if (!saved){ $('set-evento').value = fileName.replace(/\.[^.]+$/,''); saveSettings(); }
    state.fresh=true;
    $('att-name').textContent=fileName;
    $('att-info').textContent=`${res.usedRows} registros, ${res.list.length} personas`;
    state.sesion=res.sesion;
    $('att-dur').textContent = res.sesion ? 'Duró '+sesionTxt(true) : 'Duración no disponible en el reporte';
    $('btn-use-dur').hidden = !res.sesion || Math.round(res.sesion.min)===parseFloat($('set-dur').value);
    const miss=[];
    if (res.map.correo===undefined) miss.push('correo');
    if (res.map.tiempo===undefined && !res.hasIv) miss.push('tiempo');
    if (res.map.codigo===undefined) miss.push('código profesional');
    const parts=[];
    if (miss.length) parts.push(['warn','No se encontró la(s) columna(s): <b>'+miss.join(', ')+'</b>. Los resultados pueden estar incompletos.']);
    if (!state.db) parts.push(['err','El reporte se cargó, pero no hay base de datos para validar. Ábrala desde <b>Base de médicos</b> en el menú.']);
    const t=state.settings.minTime;
    parts.push(['info', `Confirme el <b>nombre de la actividad</b> (arriba) y la regla: tiempo mínimo <b>${t ? t+' min' : 'sin definir'}</b>`+
      (t ? ', que es el que quedó guardado de la última vez. Si esta actividad usa otro, cámbielo en el menú lateral.' : '. Defínalo en el menú lateral.')]);
    if (saved){ parts.length=0; parts.push(['info', restoredText(saved, fileName)]); if (!state.db) parts.push(['err','No hay base de médicos para validar. Ábrala desde <b>Base de médicos</b> en el menú.']); }
    const type = parts.some(p=>p[0]==='err') ? 'err' : parts.some(p=>p[0]==='warn') ? 'warn' : 'info';
    showMsg('val-msg', type, parts.map(p=>p[1]).join('<br>'));
    revalidate();
    saveWorkSoon();
}

// ═════════════════════════════════════════════════════════════
//  TRABAJO GUARDADO (el último reporte de cada sección y sus correcciones)
//  Se guarda solo en este navegador. “Cerrar reporte” lo borra.
// ═════════════════════════════════════════════════════════════
const MAX_FILE_MB = 25;
function checkFile(file, msgId){
  if (file.size > MAX_FILE_MB*1024*1024){ showMsg(msgId,'err',`El archivo pesa ${(file.size/1048576).toFixed(1)} MB. El máximo es ${MAX_FILE_MB} MB: exporte solo la actividad que necesita.`); return false; }
  if (!/\.(csv|txt|tsv|xlsx|xls)$/i.test(file.name)){ showMsg(msgId,'err','Formato no reconocido: «'+esc(file.name)+'». Use un archivo CSV o Excel (.xlsx, .xls).'); return false; }
  return true;
}
let saveTimer=null, saveWarned=false;
function saveWorkSoon(){ clearTimeout(saveTimer); saveTimer=setTimeout(saveWork, 400); }
function saveWork(){
  const pack = (fileName, rows, o, a) => rows ? {fileName, rows, overrides:o, accepted:a, savedAt:new Date().toISOString()} : null;
  const w = {
    att: state.attendees.length ? pack(state.fileName, state.rows, state.overrides, state.accepted) : null,
    reg: state.reg.list.length ? pack(state.reg.fileName, state.reg.rows, state.reg.overrides, state.reg.accepted) : null
  };
  if (!w.att && !w.reg){ try{ localStorage.removeItem(CONFIG.WORK_KEY); }catch(e){} return; }
  if (!lsSet(CONFIG.WORK_KEY, w) && !saveWarned){
    saveWarned=true; toast('El reporte es muy grande para guardarse en el navegador: si recarga la página tendrá que importarlo de nuevo.');
  }
}
function restoredText(saved, fileName){
  const n = Object.keys(saved.overrides||{}).length + Object.keys(saved.accepted||{}).length;
  return `Se recuperó el trabajo que dejó pendiente: <b>${esc(fileName)}</b>, guardado el ${esc(fmtDate(saved.savedAt))}` +
    (n ? `, con ${n} ${plural(n,'corrección','correcciones')} a mano` : '') + '. Use <b>Cerrar reporte</b> cuando termine.';
}
function restoreWork(){
  const w = lsGet(CONFIG.WORK_KEY); if (!w) return;
  try{ if (w.att?.rows?.length) loadAttendees(w.att.rows, w.att.fileName, w.att); }catch(e){ console.warn('No se pudo recuperar la asistencia', e); }
  try{ if (w.reg?.rows?.length) loadReg(w.reg.rows, w.reg.fileName, w.reg); }catch(e){ console.warn('No se pudo recuperar la inscripción', e); }
}
function closeAttendees(){
  if (!confirm('¿Cerrar el reporte de asistentes? Se borran de este navegador los datos y las correcciones que hizo. Descargue antes el Excel si lo necesita.')) return;
  Object.assign(state, {fileName:'', raw:null, rows:null, attendees:[], byKey:new Map(), overrides:{}, accepted:{}, filter:'all', prov:null, sesion:null});
  $('val-search').value=''; showMsg('val-msg', null); renderAll(); saveWork(); toast('Reporte cerrado');
}
function closeReg(){
  if (!confirm('¿Cerrar el reporte de inscripción? Se borran de este navegador los datos y las correcciones que hizo.')) return;
  Object.assign(state.reg, {fileName:'', raw:null, rows:null, list:[], byKey:new Map(), overrides:{}, accepted:{}, filter:'all', hasZoom:false});
  $('reg-search').value=''; showMsg('reg-msg', null); renderReg(); saveWork(); toast('Reporte cerrado');
}

// ═════════════════════════════════════════════════════════════
//  VALIDACIÓN DE CÓDIGO (común a asistencia e inscripción)
// ═════════════════════════════════════════════════════════════
function checkCode(a, raw, acceptedCode){
  const db=state.db;
  const o={codigoUsado: raw ?? '', codigoNorm: normCode(raw), dbNombre:'', coinciden:null, nota:'', aceptado:false, estado:''};
  if (!o.codigoNorm){
    o.estado='nocode'; if (String(raw??'').trim()) o.nota='“'+String(raw).trim()+'” no es un código válido';
  } else if (db && db.map.has(o.codigoNorm)){
    o.dbNombre=db.map.get(o.codigoNorm);
    const tb=tokens(o.dbNombre), r=nameScore(a.tk,tb);
    o.coinciden = a.tk.length ? r.matches : null;
    if (a.tk.length>=2 && namesAgree(a.tk,tb,r)) o.estado='valid';
    else if (acceptedCode===o.codigoNorm){ o.estado='valid'; o.aceptado=true; o.nota='Aceptado manualmente'; }
    else if (a.tk.length===0){ o.estado='verify'; o.nota='No tiene nombre para comparar con el dueño del código ('+titleCase(o.dbNombre)+')'; }
    else if (a.tk.length===1 && r.matches===1){ o.estado='verify'; o.nota='Escribió una sola palabra del nombre; confirme que es '+titleCase(o.dbNombre); }
    else o.estado='mismatch';
  } else {
    o.estado = db ? 'notfound' : 'nodb';
    if (o.codigoNorm.length>=9) o.nota='Parece un número de cédula, no un código';
  }
  return o;
}
function attachSuggestions(a){
  if (state.db && a._sugDb!==state.db){ a._sug=null; a._sugDb=state.db; }
  if (a.estado!=='valid'){ if(!a._sug) a._sug=suggestByName(a.tk); a.sugerencias=a._sug.filter(s=>s.codigo!==a.codigoNorm); }
  else a.sugerencias=[];
}
function attachStaff(a){
  if (a._stf===undefined || a._stfSrc!==state.staff){ a._stf=matchStaff(a); a._stfSrc=state.staff; }
  a.interno=!!a._stf; a.internoVia=a._stf?.via||''; a.internoNombre=a._stf?.r.nombre||'';
}
function revalidateAll(){ if (state.attendees.length) revalidate(); if (state.reg.list.length) revalidateReg(); }

// ═════════════════════════════════════════════════════════════
//  VALIDACIÓN DE ASISTENCIA
// ═════════════════════════════════════════════════════════════
const P = a => !a.secundario;   // cuenta como persona (no es otra conexión de alguien ya listado)
function validateRow(a){
  const raw = state.overrides[a.key] !== undefined ? state.overrides[a.key] : a.codigo;
  Object.assign(a, checkCode(a, raw, state.accepted[a.key]));
  a.editado = state.overrides[a.key]!==undefined;
  attachSuggestions(a);
  attachStaff(a);
}
function revalidate(){
  const A=state.attendees; if (!A.length) return;
  A.forEach(validateRow);
  // Un mismo médico que entró con varios correos: las filas válidas con el mismo código son la misma persona.
  // Se unen: su tiempo se suma (sin traslapes) y recibe un solo certificado, en la fila principal.
  const groups=new Map();
  A.forEach(a=>{
    a.secundario=false; a.principal=null; a.otros=[]; a.tiempoEval=a.tiempo; a.traslapeGrupo=false;
    if (a.estado==='valid'){ let g=groups.get(a.codigoNorm); if(!g){ g=[]; groups.set(a.codigoNorm,g); } g.push(a); }
  });
  for (const g of groups.values()){
    if (g.length<2) continue;
    g.sort((x,y)=> y.tiempo-x.tiempo || (x.correo?0:1)-(y.correo?0:1));
    const p=g[0], sum=g.reduce((s,x)=>s+x.tiempo,0); let t=sum;
    if (g.every(x=>x.ivs)){ const u=unionMin(g.flatMap(x=>x.ivs)); if (sum-u > g.reduce((s,x)=>s+x.sesiones,0)){ t=u; p.traslapeGrupo=true; } }
    t=Math.round(t*10)/10;
    g.forEach(x=>{ x.tiempoEval=t; });
    p.otros=g.slice(1);
    g.slice(1).forEach(x=>{ x.secundario=true; x.principal=p; });
  }
  const owners=new Map(); A.forEach(a=>{ if(a.estado==='valid' && !a.secundario) owners.set(a.codigoNorm,a); });
  const min=state.settings.minTime||0, dur=parseFloat(state.settings.dur)||0;
  A.forEach(a=>{
    a.codigoDe = (a.estado==='mismatch' && owners.has(a.codigoNorm)) ? owners.get(a.codigoNorm) : null;
    a.cumpleTiempo = Math.round(a.tiempoEval) >= min;
    a.excede = dur>0 && a.tiempoEval > dur + 15;
    a.aprobado = a.estado==='valid' && !a.secundario && a.cumpleTiempo;
    a.internoSin = a.interno && !a.aprobado && !a.secundario;   // personal autorizado que no recibe certificado: no es un problema a corregir
    a.motivo = motivo(a);
    a.search = lowerSearch([a.nombreCompleto,a.correo,a.codigoUsado,a.codigoNorm,a.dbNombre,a.provincia,
      a.interno?'interno autorizado':'', a.estado==='verify'?'verificar':'', (a.secundario||a.otros.length)?'unida misma persona':''].join(' '));
  });
  renderAll();
  saveWorkSoon();
}

const ESTADOS = {valid:'Válido', mismatch:'Nombre no coincide', notfound:'Código inexistente', nocode:'Sin código', nodb:'Sin base', verify:'Verificar nombre'};
// Pestañas de filtro: [clave, etiqueta, función]
const FILTERS = [
  ['all','Todos',a=>true],
  ['aprobado','Con certificado',a=>a.aprobado],
  ['revisar','Sin certificado',a=>P(a) && !a.aprobado && !a.interno],
  ['interno','Personal interno',a=>P(a) && a.interno],
  ['verify','Verificar nombre',a=>P(a) && a.estado==='verify'],
  ['mismatch','Nombre no coincide',a=>P(a) && a.estado==='mismatch'],
  ['notfound','No en BD',a=>P(a) && a.estado==='notfound'],
  ['nocode','Sin código',a=>P(a) && a.estado==='nocode' && !a.interno],
  ['unido','Conexiones unidas',a=>a.secundario || a.otros.length>0],
  ['lowtime','Tiempo insuficiente',a=>P(a) && !a.cumpleTiempo],
];
const ALWAYS_TABS = new Set(['all','aprobado','revisar']);
// Segmentos de la tira: [clave, color, etiqueta, función]
const SEGS = [
  ['aprobado','ok','Reciben certificado',a=>a.aprobado],
  ['interno-sin','int','Personal interno, sin certificado',a=>a.internoSin],
  ['otros','muted','Válidos, sin el tiempo mínimo',a=>P(a) && !a.aprobado && !a.interno && a.estado==='valid'],
  ['verify','blue','Nombre por verificar',a=>P(a) && !a.interno && a.estado==='verify'],
  ['mismatch','plum','El nombre no coincide',a=>P(a) && !a.interno && a.estado==='mismatch'],
  ['notfound','warn','El código no existe',a=>P(a) && !a.interno && a.estado==='notfound'],
  ['nocode','err','Sin código',a=>P(a) && !a.interno && (a.estado==='nocode'||a.estado==='nodb')],
];
const fnFor = (k, filters, segs) => (filters.find(f=>f[0]===k)||[])[2] || (segs.find(s=>s[0]===k)||[])[3] || (()=>true);
function getValFiltered(){
  const q=lowerSearch($('val-search').value.trim());
  const fn=fnFor(state.filter, FILTERS, SEGS);
  return state.attendees.filter(a=>fn(a) && (!q || a.search.includes(q))).sort(sorter(state.vSort));
}
function sorter(s){
  const ord={nocode:0,notfound:1,mismatch:2,verify:3,nodb:4,valid:5};
  const dord={rechazar:0,verificar:1,'aprobar-int':2,aprobar:3};
  const dir=s.dir==='asc'?1:-1;
  if (s.col==='estado') return (a,b)=> dir*(((a.aprobado?9:a.internoSin?8:a.secundario?7:0)+ord[a.estado])-((b.aprobado?9:b.internoSin?8:b.secundario?7:0)+ord[b.estado]));
  if (s.col==='provincia') return (a,b)=> dir*(provRank(a.provincia)-provRank(b.provincia)) || String(a.provincia||'').localeCompare(String(b.provincia||''),'es');
  if (s.col==='decision') return (a,b)=> dir*((dord[a.decision]*10+ord[a.estado])-(dord[b.decision]*10+ord[b.estado]));
  return (a,b)=>{
    const va=a[s.col], vb=b[s.col];
    if (typeof va==='number' || typeof vb==='number' || s.col==='codigoNorm' || s.col==='codigo'){
      const na=parseFloat(va), nb=parseFloat(vb);
      if (!isNaN(na)||!isNaN(nb)) return dir*((isNaN(na)?-1:na)-(isNaN(nb)?-1:nb));
    }
    return dir*String(va??'').localeCompare(String(vb??''),'es',{sensitivity:'base'});
  };
}

// ═════════════════════════════════════════════════════════════
//  RENDER: piezas comunes
// ═════════════════════════════════════════════════════════════
function renderAll(){ renderValidation(); renderWx(); }
function renderStrip(stripId, legendId, list, segs, current, total){
  const strip=$(stripId);
  strip.classList.toggle('filtered', segs.some(s=>s[0]===current));
  strip.innerHTML = segs.map(([k,c,l,fn])=>{
    const n=list.filter(fn).length; if(!n) return '';
    const w=n/total*100;
    return `<button class="seg seg-${c} ${current===k?'on':''}" data-filter="${k}" style="--w:${w}%" title="${l}: ${n}" aria-label="${l}: ${n}" type="button">${w>6?n:''}</button>`;
  }).join('');
  $(legendId).innerHTML = segs.map(([k,c,l,fn])=>{
    const n=list.filter(fn).length; if(!n) return '';
    return `<button class="lg ${current===k?'on':''}" data-filter="${k}" type="button"><i class="sw sw-${c}"></i>${l} <b>${n}</b></button>`;
  }).join('');
}
function renderTabs(id, list, filters, current, always, hidden=new Set()){
  $(id).innerHTML = filters.filter(f=>!hidden.has(f[0])).map(([k,l,fn])=>{
    const n=list.filter(fn).length;
    if (!n && !always.has(k) && current!==k) return '';
    return `<button class="tab ${current===k?'on':''}" data-filter="${k}" role="tab" aria-selected="${current===k}" type="button">${l}<span>${n}</span></button>`;
  }).join('');
}
function sugButtons(a){
  return (a.sugerencias||[]).map(s=>`<button class="use" type="button" data-apply="${esc(s.codigo)}" data-key="${esc(a.key)}">Usar el código ${esc(s.codigo)}<span>${esc(titleCase(s.nombre))}, coincide ${Math.round(s.score*100)}%</span></button>`).join('');
}
function dbCell(a){
  if (!a.dbNombre) return '<span class="dash">—</span>';
  const c = a.coinciden!=null ? `<div class="sub">Coinciden ${a.coinciden} ${plural(a.coinciden,'palabra','palabras')} del nombre</div>` : '';
  return `<div class="nm-db">${esc(titleCase(a.dbNombre))}</div>${c}`;
}
function codeLinks(a){
  const links=[];
  if (a.estado==='mismatch') links.push(`<button class="tl" type="button" data-accept="${esc(a.key)}">Aceptar de todos modos</button>`);
  if (a.estado==='verify') links.push(`<button class="tl" type="button" data-accept="${esc(a.key)}">Confirmar que es la misma persona</button>`);
  if (a.aceptado) links.push(`<button class="tl" type="button" data-unaccept="${esc(a.key)}">Deshacer aceptación</button>`);
  if (a.editado) links.push(`<button class="tl" type="button" data-revert="${esc(a.key)}">Restaurar original</button>`);
  return links.length ? `<div class="tlinks">${links.join('')}</div>` : '';
}
const codeInput = a => `<input class="code ${a.editado?'edited':''}" data-key="${esc(a.key)}" value="${esc(a.codigoUsado)}" placeholder="Vacío" aria-label="Código de ${esc(a.nombreCompleto)}">`;
const flagsHtml = flags => flags.length ? `<div class="flags">${flags.map(f=>f.startsWith('<')?f:`<span class="flag">${f}</span>`).join('')}</div>` : '';
const nameOf = a => a.nombreCompleto || a.correo || 'otro asistente';

// ═════════════════════════════════════════════════════════════
//  RENDER: Revisión de asistencia
// ═════════════════════════════════════════════════════════════
function renderValidation(){
  const A=state.attendees, has=A.length>0;
  $('val-results').hidden=!has; $('drop-att').hidden=has; $('att-chip').hidden=!has;
  const PA=A.filter(P), tot=PA.length;
  $('badge-val').textContent = has ? tot : '';
  if (!has) return;
  const apr=PA.filter(a=>a.aprobado).length, ints=PA.filter(a=>a.internoSin).length, sec=A.length-tot;
  const pend=tot-apr-ints;
  $('val-summary').innerHTML = `<strong>${apr} de ${tot}</strong> asistentes reciben certificado` +
    (ints ? `. ${ints} ${ints===1?'es personal interno':'son personal interno'} sin certificado` : '') +
    (pend ? `. ${pend} no lo ${pend===1?'recibe':'reciben'} por ahora.` : (ints ? '.' : '. Todos cumplen la regla.')) +
    (sec ? ` <span style="font-size:15px;color:var(--ink2)">Se ${plural(sec,'unió','unieron')} ${sec} ${plural(sec,'conexión','conexiones')} de médicos que entraron con otro correo.</span>` : '');
  $('val-warn').hidden = !!state.settings.minTime;

  renderStrip('strip','strip-legend', A, SEGS, state.filter, tot);
  if (state.fresh){ const s=$('strip'); s.classList.remove('fresh'); void s.offsetWidth; s.classList.add('fresh'); state.fresh=false; }
  renderTabs('val-filters', A, FILTERS, state.filter, ALWAYS_TABS);

  const rows=getValFiltered();
  $('val-count').textContent = `${rows.length} de ${A.length} filas en esta vista`;
  setSortHeaders('val-table', state.vSort);
  if (!rows.length){ $('val-tbody').innerHTML='<tr><td colspan="7" class="empty-row">Ningún asistente coincide con este filtro o búsqueda.</td></tr>'; return; }
  $('val-tbody').innerHTML = rows.map((a,i)=>{
    const rs = a.aprobado ? 'ok' : a.secundario ? 'muted' : a.internoSin ? 'int' : (a.estado==='valid' ? 'muted' : a.estado);
    const label = a.aprobado ? 'Con certificado' : a.secundario ? 'Misma persona' : a.internoSin ? 'Personal interno' : ESTADOS[a.estado];
    const stc = a.aprobado ? 'ok' : a.secundario ? 'valid' : a.internoSin ? 'int' : a.estado;
    const flags=[];
    if (a.interno && !a.secundario) flags.push(a.aprobado ? '<span class="flag int">Personal interno</span>' : `<span class="flag int">Reconocido por ${a.internoVia}</span>`);
    if (a.internoSin && a.estado!=='valid') flags.push(ESTADOS[a.estado]);
    if (a.otros.length) flags.push(`Unida con ${a.otros.length} ${plural(a.otros.length,'correo','correos')} más`);
    if (!a.cumpleTiempo && !a.secundario) flags.push('Tiempo insuficiente');
    if (a.aceptado) flags.push('Aceptado a mano');
    if (a.traslape || a.traslapeGrupo) flags.push('Conexiones simultáneas');
    if (a.excede && !a.secundario) flags.push('Más tiempo que la actividad');
    if (a.codigoDe) flags.push('Código de otro asistente');
    let note='';
    if (a.secundario) note = `<div class="note int">Otra conexión de ${esc(nameOf(a.principal))}${a.principal.correo&&a.principal.nombreCompleto?' ('+esc(a.principal.correo)+')':''}. Su tiempo se sumó a esa fila y se certifica una sola vez.</div>`;
    else if (a.otros.length) note = `<div class="note int">También entró como: ${a.otros.map(o=>esc(o.correo||o.nombreCompleto)).join(', ')}</div>`;
    if (a.internoSin) note += `<div class="note int">${esc(internoHint(a))}</div>`;
    const act = note + (a.secundario ? '' : sugButtons(a)) + (a.nota?`<div class="note">${esc(a.nota)}</div>`:'') + (a.codigoDe?`<div class="note">El código es de ${esc(nameOf(a.codigoDe))}, que también asistió.</div>`:'') + codeLinks(a);
    const tSub = [];
    if (a.sesiones>1) tSub.push(`${a.sesiones} conexiones`);
    if (a.otros.length || a.secundario) tSub.push('suma de varios correos');
    if (a.traslape || a.traslapeGrupo) tSub.push('sin contar traslapes');
    return `<tr data-state="${rs}">
      <td class="c-n">${i+1}</td>
      <td><div class="nm">${esc(a.nombreCompleto)||'<span class="dash">Sin nombre</span>'}</div><div class="sub">${esc(a.correo)}${a.provincia?(a.correo?', ':'')+esc(a.provincia):''}</div></td>
      <td class="num ${a.cumpleTiempo||a.secundario?'':'low'}">${Math.round(a.tiempoEval)}<small> min</small>${tSub.length?`<div class="sub">${tSub.join(' · ')}</div>`:''}</td>
      <td>${codeInput(a)}</td>
      <td>${dbCell(a)}</td>
      <td><span class="st st-${stc}">${label}</span>${flagsHtml(flags)}</td>
      <td class="act">${act||'<span class="dash">—</span>'}</td>
    </tr>`;
  }).join('');
}

function setSortHeaders(tableId, s){
  document.querySelectorAll(`#${tableId} th[data-sort]`).forEach(th=>{
    if (!th.dataset.label) th.dataset.label=th.textContent;
    const on=th.dataset.sort===s.col; th.classList.toggle('sorted',on);
    th.setAttribute('aria-sort', on ? (s.dir==='asc'?'ascending':'descending') : 'none');
    th.textContent = th.dataset.label + (on ? (s.dir==='asc'?'  ↑':'  ↓') : '');
  });
}

// ── Asistentes consolidados
function getWxFiltered(){
  const q=lowerSearch($('wx-search').value.trim());
  const tmin=parseFloat($('wx-tmin').value), tmax=parseFloat($('wx-tmax').value);
  return state.attendees.filter(a=>{
    if (q && !lowerSearch([a.nombreCompleto,a.correo,a.provincia,a.codigo].join(' ')).includes(q)) return false;
    if (!isNaN(tmin) && a.tiempo<tmin) return false;
    if (!isNaN(tmax) && a.tiempo>tmax) return false;
    if (state.prov && (!asistio(a) || (a.provincia||'Sin provincia')!==state.prov)) return false;
    return true;
  }).sort(sorter(state.wSort));
}
// Asistió de verdad: tiene más de 0 minutos conectado (los reportes a veces incluyen inscritos que nunca entraron)
const asistio = a => P(a) && (a.tiempoEval ?? a.tiempo) > 0;
// Las 8 provincias siempre aparecen y en el orden fijo (aunque tengan 0); otras respuestas y “Sin provincia” van al final
function provCounts(){
  const c=new Map(PROV_ORDER.map(p=>[p,0]));
  state.attendees.filter(asistio).forEach(a=>{ const p=a.provincia||'Sin provincia'; c.set(p,(c.get(p)||0)+1); });
  return [...c.entries()].sort((a,b)=> provRank(a[0])-provRank(b[0]) || b[1]-a[1]);
}
function renderWx(){
  const A=state.attendees, has=A.length>0;
  $('wx-results').hidden=!has; $('wx-empty').hidden=has;
  $('badge-wx').textContent = has ? A.length : '';
  if (!has) return;
  const rows=getWxFiltered();
  const t=A.map(a=>a.tiempo).sort((x,y)=>x-y);
  const avg=t.reduce((s,x)=>s+x,0)/t.length, med=t[Math.floor(t.length/2)];
  const m=(l,v,u='')=>`<div><dt>${l}</dt><dd>${v}${u?`<small>${u}</small>`:''}</dd></div>`;
  $('wx-stats').innerHTML = (state.sesion ? m('Duración de la actividad',durText(state.sesion.min)) : '') + m('Filas únicas',A.length) + m('Tiempo promedio',Math.round(avg),'min') + m('Mediana',Math.round(med),'min') + m('Máximo',Math.round(t[t.length-1]),'min') + m('Se reconectaron',A.filter(a=>a.sesiones>1).length) + m('Con conexiones simultáneas',A.filter(a=>a.traslape).length);
  const pc=provCounts(), max=Math.max(1,...pc.map(x=>x[1]));
  $('wx-prov').innerHTML = pc.map(([p,n])=>`<button class="prov ${state.prov===p?'on':''}" data-prov="${esc(p)}" type="button"><span>${esc(p)}</span><b>${n}</b><i style="--w:${Math.round(n/max*100)}%"></i></button>`).join('');
  $('wx-clear-prov').hidden=!state.prov;
  setSortHeaders('wx-table', state.wSort);
  $('wx-tbody').innerHTML = rows.length ? rows.map((a,i)=>`<tr>
    <td class="c-n">${i+1}</td>
    <td><div class="nm">${esc(a.nombreCompleto)||'—'}</div><div class="sub">${esc(a.correo)}</div></td>
    <td class="num">${Math.round(a.tiempo)}<small> min</small>${a.traslape?`<div class="sub">${Math.round(a.tiempoBruto)} min sumando, con traslapes</div>`:''}</td>
    <td>${a.sesiones}</td>
    <td>${esc(a.codigo)||'<span class="dash">—</span>'}</td>
    <td>${esc(a.provincia)||'<span class="dash">—</span>'}</td></tr>`).join('')
    : '<tr><td colspan="6" class="empty-row">Ningún asistente coincide con estos filtros.</td></tr>';
}

// ═════════════════════════════════════════════════════════════
//  APROBACIÓN DE INSCRITOS (reporte de inscripción de Zoom)
// ═════════════════════════════════════════════════════════════
function zoomStatus(v){
  const s=lowerSearch(v);
  if (/aprob|approv/.test(s)) return 'aprobado';
  if (/pend/.test(s)) return 'pendiente';
  if (/rechaz|deneg|deni|deny|declin|cancel/.test(s)) return 'rechazado';
  return '';
}
function processRegRows(rows){
  const {best, map:m, score} = findHeader(rows);
  if (best<0 || score<3) throw new Error('No se reconocieron las columnas del reporte de inscripción. Debe tener al menos nombre o correo, y la pregunta del código profesional.');
  const body=rows.slice(best+1);
  const get=(r,f)=> m[f]!==undefined ? String(r[m[f]]??'').trim() : '';
  const data=new Map(); let used=0;
  for (const r of body){
    const p = personFromRow(f=>get(r,f)); if(!p) continue;
    used++;
    const codigo=get(r,'codigo'), provincia=canonProv(get(r,'provincia')), zoom=zoomStatus(get(r,'estadoZoom')), fecha=get(r,'fechaReg');
    let x=data.get(p.key);
    if (!x){ x={...p, codigo, provincia, zoom, fecha, veces:0, codigos:new Set()}; data.set(p.key,x); }
    else {
      fillBlanks(x,p); if(!x.provincia&&provincia) x.provincia=provincia;
      if (normCode(codigo)) x.codigo=codigo;   // si se inscribió dos veces, vale el último código escrito
      if (zoom) x.zoom=zoom;
    }
    x.veces++; const nc=normCode(codigo); if (nc) x.codigos.add(nc);
  }
  const list=[...data.values()];
  list.forEach(x=>{ x.tk=tokens(x.nombreCompleto); x.codigos=[...x.codigos]; });
  return {list, map:m, headers:rows[best], dataRows:body, usedRows:used};
}
async function handleRegFile(file){
  if (!file) return;
  if (!checkFile(file, 'reg-msg')) return;
  showMsg('reg-msg', null);
  try{
    const rows = await fileToRows(file);
    loadReg(rows, file.name);
    toast(state.reg.list.length+' inscritos cargados');
  }catch(e){ showMsg('reg-msg','err',esc(e.message)); }
  $('file-reg').value='';
}
function loadReg(rows, fileName, saved){
    const res = processRegRows(rows);
    if (!res.list.length) throw new Error('No se encontraron inscritos en el archivo.');
    const R=state.reg;
    R.fileName=fileName; R.raw={headers:res.headers, rows:res.dataRows}; R.rows=rows;
    R.list=res.list; R.byKey=new Map(res.list.map(x=>[x.key,x]));
    R.overrides=saved?.overrides||{}; R.accepted=saved?.accepted||{}; R.filter='all'; R.hasZoom=res.map.estadoZoom!==undefined; R.fresh=true;
    $('reg-name').textContent=fileName;
    $('reg-info').textContent=`${res.usedRows} registros, ${res.list.length} inscritos`;
    const parts=[];
    if (res.map.codigo===undefined) parts.push(['warn','No se encontró la columna del <b>código profesional</b> (la pregunta personalizada del formulario de Zoom). Todos quedarán como “sin código”.']);
    if (res.map.correo===undefined) parts.push(['warn','No se encontró la columna de <b>correo</b>. Los inscritos se reconocen solo por nombre.']);
    if (!state.db) parts.push(['err','No hay base de médicos para validar. Ábrala desde <b>Base de médicos</b> en el menú.']);
    if (saved) parts.unshift(['info', restoredText(saved, fileName)]);
    if (parts.length) showMsg('reg-msg', parts.some(p=>p[0]==='err')?'err':parts.some(p=>p[0]==='warn')?'warn':'info', parts.map(p=>p[1]).join('<br>'));
    revalidateReg();
    saveWorkSoon();
}
function validateReg(x){
  const R=state.reg;
  const raw = R.overrides[x.key]!==undefined ? R.overrides[x.key] : x.codigo;
  Object.assign(x, checkCode(x, raw, R.accepted[x.key]));
  x.editado = R.overrides[x.key]!==undefined;
  attachSuggestions(x);
  attachStaff(x);
}
const DECISION = {aprobar:'Aprobar', 'aprobar-int':'Aprobar (interno)', verificar:'Verificar', rechazar:'No aprobar'};
const ZOOM_TXT = {aprobado:'Aprobado', pendiente:'Pendiente', rechazado:'Rechazado'};
function revalidateReg(){
  const L=state.reg.list; if (!L.length) return;
  L.forEach(validateReg);
  const byCode=new Map();
  L.forEach(x=>{ if (x.estado==='valid'){ let g=byCode.get(x.codigoNorm); if(!g){ g=[]; byCode.set(x.codigoNorm,g); } g.push(x); } });
  L.forEach(x=>{
    x.otrosInscritos = x.estado==='valid' ? byCode.get(x.codigoNorm).filter(y=>y!==x) : [];
    x.codigoDe = (x.estado==='mismatch' && byCode.has(x.codigoNorm)) ? byCode.get(x.codigoNorm)[0] : null;
    x.decision = x.estado==='valid' ? 'aprobar' : x.interno ? 'aprobar-int' : (x.estado==='verify'||x.estado==='nodb') ? 'verificar' : 'rechazar';
    x.alerta = (x.decision==='rechazar' && x.zoom==='aprobado') ? 'Ya está aprobado en Zoom'
             : (x.decision.startsWith('aprobar') && x.zoom==='rechazado') ? 'Está rechazado en Zoom' : '';
    x.motivo = regMotivo(x);
    x.search = lowerSearch([x.nombreCompleto,x.correo,x.codigoUsado,x.codigoNorm,x.dbNombre,x.provincia,DECISION[x.decision],x.interno?'interno autorizado':''].join(' '));
  });
  renderReg();
  saveWorkSoon();
}
function regMotivo(x){
  const n=titleCase(x.dbNombre), c=x.codigoNorm; let t='';
  if (x.decision==='aprobar') t = x.aceptado ? `Confirmado a mano: código ${c} de ${n}.` : `Código ${c} válido; el nombre coincide con ${n}.`;
  else if (x.decision==='aprobar-int') t = `Personal interno autorizado (reconocido por ${x.internoVia}). ` + (
      x.estado==='nocode' ? 'No tiene código: puede entrar, pero no recibe certificado.'
    : x.estado==='verify' ? x.nota+'.'
    : x.estado==='mismatch' ? `El código ${c} es de ${n}: con ese código no recibe certificado.`
    : 'El código escrito no es válido: no recibe certificado.');
  else if (x.decision==='verificar') t = x.estado==='nodb' ? 'No hay base de médicos para validar.' : x.nota+'.';
  else if (x.estado==='nocode') t = x.nota ? x.nota+'.' : 'No escribió código profesional.';
  else if (x.estado==='notfound') t = `El código ${c} no existe en la base del Colegio.` + (x.nota ? ' '+x.nota+'.' : '');
  else if (x.estado==='mismatch') t = `El código ${c} pertenece a ${n}, no a este inscrito` + (x.codigoDe ? ' (que también se inscribió)' : '') + '.';
  if (x.otrosInscritos.length) t += ' También se inscribió con: '+x.otrosInscritos.map(y=>y.correo||y.nombreCompleto).join(', ')+'.';
  if (x.codigos.length>1) t += ' Escribió códigos distintos al inscribirse: '+x.codigos.join(', ')+'.';
  if (x.decision!=='aprobar' && x.sugerencias.length) t += ' Posible código por nombre: '+x.sugerencias.map(s=>s.codigo+' ('+titleCase(s.nombre)+')').join(', ')+'.';
  return t;
}
const REG_FILTERS = [
  ['all','Todos',x=>true],
  ['aprobar','Aprobar',x=>x.decision.startsWith('aprobar')],
  ['rechazar','No aprobar',x=>x.decision==='rechazar'],
  ['verificar','Verificar',x=>x.decision==='verificar'],
  ['interno','Personal interno',x=>x.interno],
  ['pendiente','Pendientes en Zoom',x=>x.zoom==='pendiente'],
  ['alerta','Revisar en Zoom',x=>!!x.alerta],
  ['editado','Corregidos a mano',x=>x.editado||x.aceptado],
];
const REG_ALWAYS = new Set(['all','aprobar','rechazar']);
const REG_SEGS = [
  ['aprobar-ok','ok','Aprobar: código válido',x=>x.decision==='aprobar'],
  ['aprobar-int','int','Aprobar: personal interno',x=>x.decision==='aprobar-int'],
  ['verificar','blue','Verificar el nombre',x=>x.decision==='verificar'],
  ['r-mismatch','plum','No aprobar: el código es de otra persona',x=>x.decision==='rechazar' && x.estado==='mismatch'],
  ['r-notfound','warn','No aprobar: el código no existe',x=>x.decision==='rechazar' && x.estado==='notfound'],
  ['r-nocode','err','No aprobar: sin código',x=>x.decision==='rechazar' && x.estado==='nocode'],
];
const regRowState = x => x.decision==='aprobar' ? 'ok' : x.decision==='aprobar-int' ? 'int' : x.decision==='verificar' ? 'verify' : x.estado;
function getRegFiltered(){
  const R=state.reg, q=lowerSearch($('reg-search').value.trim());
  const fn=fnFor(R.filter, REG_FILTERS, REG_SEGS);
  return R.list.filter(x=>fn(x) && (!q || x.search.includes(q))).sort(sorter(R.sort));
}
function renderReg(){
  const R=state.reg, L=R.list, has=L.length>0;
  $('reg-results').hidden=!has; $('reg-drop').hidden=has; $('reg-chip').hidden=!has;
  $('badge-reg').textContent = has ? L.length : '';
  if (!has) return;
  const tot=L.length, ok=L.filter(x=>x.decision==='aprobar').length, oi=L.filter(x=>x.decision==='aprobar-int').length;
  const ver=L.filter(x=>x.decision==='verificar').length, no=L.filter(x=>x.decision==='rechazar').length, al=L.filter(x=>x.alerta).length;
  $('reg-summary').innerHTML = `<strong>${ok+oi} de ${tot}</strong> inscritos se pueden aprobar` + (oi ? ` (${oi} del personal interno)` : '') +
    `. ${no} no se ${plural(no,'debe','deben')} aprobar` + (ver ? ` y ${ver} ${plural(ver,'requiere','requieren')} verificación.` : '.') +
    (al ? ` <span style="font-size:15px;color:var(--err)">${al} ${plural(al,'tiene','tienen')} en Zoom un estado distinto al que corresponde.</span>` : '');
  renderStrip('reg-strip','reg-legend', L, REG_SEGS, R.filter, tot);
  if (R.fresh){ const s=$('reg-strip'); s.classList.remove('fresh'); void s.offsetWidth; s.classList.add('fresh'); R.fresh=false; }
  renderTabs('reg-filters', L, REG_FILTERS, R.filter, REG_ALWAYS, R.hasZoom ? new Set() : new Set(['pendiente','alerta']));
  const rows=getRegFiltered();
  $('reg-count').textContent = `${rows.length} de ${tot} inscritos en esta vista`;
  setSortHeaders('reg-table', R.sort);
  if (!rows.length){ $('reg-tbody').innerHTML='<tr><td colspan="7" class="empty-row">Ningún inscrito coincide con este filtro o búsqueda.</td></tr>'; return; }
  $('reg-tbody').innerHTML = rows.map((x,i)=>{
    const stc = x.decision==='aprobar' ? 'ok' : x.decision==='aprobar-int' ? 'int' : x.decision==='verificar' ? 'verify' : 'err';
    const flags=[];
    if (x.zoom) flags.push(`En Zoom: ${ZOOM_TXT[x.zoom]}`);
    if (x.alerta) flags.push(`<span class="flag alert">${esc(x.alerta)}</span>`);
    if (x.interno && x.decision==='aprobar') flags.push('<span class="flag int">Personal interno</span>');
    if (x.aceptado) flags.push('Confirmado a mano');
    if (x.veces>1) flags.push(`Se inscribió ${x.veces} veces`);
    if (x.otrosInscritos.length) flags.push('Inscrito con otro correo');
    const sub=[esc(x.correo), x.provincia?esc(x.provincia):''].filter(Boolean).join(', ');
    const act = sugButtons(x) + codeLinks(x);
    return `<tr data-state="${regRowState(x)}">
      <td class="c-n">${i+1}</td>
      <td><div class="nm">${esc(x.nombreCompleto)||'<span class="dash">Sin nombre</span>'}</div><div class="sub">${sub}</div>${x.fecha?`<div class="sub">Inscrito ${esc(x.fecha)}</div>`:''}</td>
      <td>${codeInput(x)}</td>
      <td>${dbCell(x)}</td>
      <td><span class="st st-${stc}">${DECISION[x.decision]}</span>${flagsHtml(flags)}</td>
      <td><div class="motivo">${esc(x.motivo)}</div></td>
      <td class="act">${act||'<span class="dash">—</span>'}</td>
    </tr>`;
  }).join('');
}

// ═════════════════════════════════════════════════════════════
//  EXCEL CON FORMATO (ExcelJS)
// ═════════════════════════════════════════════════════════════
const codeOut = c => (c && /^\d+$/.test(c) && c.length<=15) ? Number(c) : (c||'');
const RULE_TEXT = 'Solo se emite certificado a los médicos que cumplen TODAS estas condiciones: (1) escribieron un código profesional que existe en la base del Colegio, (2) el nombre del asistente coincide con el del dueño de ese código (al menos dos palabras del nombre) y (3) estuvieron conectados al menos el tiempo mínimo. Si un mismo médico entró con varios correos, sus conexiones se unen y recibe un solo certificado; las conexiones simultáneas no se cuentan dos veces. A quien no tenga código o no cumpla el tiempo mínimo NO se le emite certificado.';
const REG_RULE = 'Se aprueba la inscripción de: (1) los médicos que escribieron un código profesional que existe en la base del Colegio y cuyo nombre coincide con el del dueño del código (al menos dos palabras), y (2) el personal interno o autorizado de la Hoja 2, aunque no tenga código: puede entrar, pero solo recibe certificado si es médico con código válido. No se aprueba a quien no escribió código, escribió un código inexistente o el código de otra persona. “Verificar” son inscritos con el nombre incompleto: hay que confirmar a mano que son los dueños del código.';
const XC = {
  petrol:'FF1F5F73', petrolSoft:'FFE1ECEF', ink:'FF13232C', ink2:'FF4B5B64', ink3:'FF85929A',
  line:'FFD9E0DF', zebra:'FFF6F8F7', white:'FFFFFFFF',
  ok:'FF2D7552', okSoft:'FFE2EFE7', err:'FFAE3F2A', errSoft:'FFF4E2DE',
  warn:'FFA5680F', warnSoft:'FFF5ECD8', plum:'FF71498A', plumSoft:'FFEDE5F2',
  blue:'FF3A68A0', blueSoft:'FFE1E9F4'
};
const XF = 'Calibri';

// Motivos claros y qué hacer en cada caso
function internoHint(a){
  if (a.estado==='nocode') return a.sugerencias?.length ? 'Ingreso autorizado, sin código. Parece estar incorporado:' : 'Ingreso autorizado. Sin código, no recibe certificado.';
  if (a.estado==='valid') return 'Ingreso autorizado. Tiene código, pero no cumple la regla.';
  return 'Ingreso autorizado. El código escrito no es válido.';
}
function reasons(a){
  const r=[];
  if (a.secundario){
    r.push({k:'unido', t:'Es otra conexión de '+nameOf(a.principal)+' (mismo código, otro correo). Su tiempo se sumó a esa fila', h:'No requiere acción: el certificado se emite una sola vez, en la fila principal.'});
    return r;
  }
  if (a.internoSin) r.push({k:'interno', t:'Personal interno o autorizado (reconocido por '+a.internoVia+')', h: a.estado==='nocode'
    ? 'Su ingreso está autorizado, pero el certificado es solo para médicos con código. Si ya está incorporado, corrija su código en la herramienta y exporte de nuevo.'
    : 'Su ingreso está autorizado. Para certificarlo, resuelva los demás motivos.'});
  if (a.estado==='nocode') r.push({k:'nocode', t:'No escribió código profesional', h:'Sin código no se emite certificado. Si el asistente envía su código, corríjalo en la herramienta y exporte de nuevo.'});
  if (a.estado==='notfound') r.push({k:'notfound', t:'El código '+a.codigoNorm+' no existe en la base del Colegio', h:'Puede estar mal digitado. Revise la sugerencia o consulte al asistente.'});
  if (a.estado==='mismatch') r.push({k:'mismatch', t:'El código '+a.codigoNorm+' pertenece a '+titleCase(a.dbNombre)+(a.codigoDe?' (que también asistió)':''), h:'Confirme con el asistente cuál es su código real.'});
  if (a.estado==='verify') r.push({k:'verify', t:a.nota, h:'Confirme que es la misma persona y use “Confirmar” en la herramienta, o corrija el código.'});
  if (a.estado==='nodb') r.push({k:'nodb', t:'No había base de médicos para validar', h:'Sincronice la base y exporte de nuevo.'});
  if (!a.cumpleTiempo) r.push({k:'time', t:'Estuvo '+Math.round(a.tiempoEval)+' min de los '+state.settings.minTime+' exigidos', h:'No cumplió el tiempo mínimo. No se emite certificado.'});
  return r;
}
function motivo(a){ return reasons(a).map(x=>x.t).join('. '); }

function needExcel(){
  if (typeof ExcelJS==='undefined'){ toast('No se pudo cargar el generador de Excel. Revise su conexión a internet.'); return false; }
  return true;
}
function newWB(){ const wb=new ExcelJS.Workbook(); wb.creator='Validador de asistencia · CMC'; wb.created=new Date(); return wb; }
async function saveWB(wb, name){
  const buf=await wb.xlsx.writeBuffer();
  const url=URL.createObjectURL(new Blob([buf],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
  const a=document.createElement('a'); a.href=url; a.download=name; a.click(); setTimeout(()=>URL.revokeObjectURL(url),3000);
}
const fnt = (o={}) => ({name:XF, size:o.size||10, bold:!!o.bold, italic:!!o.italic, color:{argb:o.color||XC.ink}});
const fill = c => ({type:'pattern', pattern:'solid', fgColor:{argb:c}});
const hair = c => ({style:'thin', color:{argb:c||XC.line}});
function minTimeText(){
  const s=state.settings;
  if (!s.minTime) return 'No se definió: el tiempo de conexión NO se evaluó';
  return s.minTime+' min' + (s.dur&&s.pct ? ` (${s.pct} % de una actividad de ${s.dur} min)` : '');
}
function headerBlock(ws, n, title, subtitle, note, noteColor){
  ws.mergeCells(1,1,1,n); const t=ws.getCell(1,1); t.value=title; t.font=fnt({size:16,bold:true}); t.alignment={vertical:'middle'}; ws.getRow(1).height=30;
  ws.mergeCells(2,1,2,n); const s=ws.getCell(2,1); s.value=subtitle; s.font=fnt({size:10,color:XC.ink2}); ws.getRow(2).height=18;
  ws.mergeCells(3,1,3,n); const c=ws.getCell(3,1);
  c.value=note||''; c.font=fnt({size:9.5,color:noteColor?.f||XC.ink2}); c.alignment={wrapText:true, vertical:'middle'};
  if (note){ c.fill=fill(noteColor?.b||XC.petrolSoft); c.border={left:{style:'thick',color:{argb:noteColor?.f||XC.petrol}}}; }
  let tw=0; for(let i=1;i<=n;i++) tw+=ws.getColumn(i).width||10;
  ws.getRow(3).height = note ? Math.ceil(note.length/(tw*1.15)) * 13 + 10 : 6;
  ws.getRow(4).height=8;
}
/* Hoja con tabla: título, subtítulo, nota, encabezado fijo, filtros, filas cebra */
function tableSheet(wb, name, o){
  const cols=o.columns, n=cols.length, H=5;
  const ws=wb.addWorksheet(name,{
    properties:{tabColor:{argb:o.tab||XC.petrol}},
    views:[{state:'frozen', ySplit:H, showGridLines:false}],
    pageSetup:{orientation:'landscape', paperSize:9, fitToPage:true, fitToWidth:1, fitToHeight:0, horizontalCentered:true, printTitlesRow:`${H}:${H}`,
      margins:{left:.4,right:.4,top:.5,bottom:.6,header:.3,footer:.3}},
    headerFooter:{oddFooter:'&L&8'+(o.footer||'Validador de asistencia CMC')+'&R&8Página &P de &N'}
  });
  cols.forEach((c,i)=>{ ws.getColumn(i+1).width=c.w||14; });
  headerBlock(ws, n, o.title, o.subtitle, o.note, o.noteColor);
  const hr=ws.getRow(H); hr.height=30;
  cols.forEach((c,i)=>{ const cell=hr.getCell(i+1); cell.value=c.h; cell.font=fnt({bold:true,color:XC.white}); cell.fill=fill(XC.petrol);
    cell.alignment={vertical:'middle', horizontal:c.align||'left', wrapText:true}; cell.border={bottom:hair(XC.petrol)}; });
  if (!o.rows.length){
    ws.mergeCells(H+1,1,H+1,n); const e=ws.getCell(H+1,1); e.value=o.empty||'Sin registros.'; e.font=fnt({italic:true,color:XC.ink3}); e.alignment={horizontal:'center'}; ws.getRow(H+1).height=28;
    return ws;
  }
  o.rows.forEach((d,ri)=>{
    const row=ws.getRow(H+1+ri);
    cols.forEach((c,i)=>{
      const cell=row.getCell(i+1);
      cell.value = typeof c.v==='function' ? c.v(d,ri) : d[c.v];
      cell.font=fnt(c.bold?{bold:true}:{});
      if (ri%2) cell.fill=fill(XC.zebra);
      cell.alignment={vertical:'top', horizontal:c.align||'left', wrapText:!!c.wrap};
      if (c.fmt) cell.numFmt=c.fmt;
      cell.border={bottom:hair(XC.line)};
      if (c.style) c.style(cell,d);
    });
    if (o.rowHeight) row.height=o.rowHeight(d);
  });
  ws.autoFilter={from:{row:H,column:1}, to:{row:H+o.rows.length, column:n}};
  return ws;
}
const yesNo = (cell, yes) => { cell.value = yes ? 'Sí' : 'No'; cell.font=fnt({bold:true,color:yes?XC.ok:XC.err}); cell.fill=fill(yes?XC.okSoft:XC.errSoft); cell.alignment={horizontal:'center',vertical:'top'}; };
const ESTADO_COLOR = {valid:[XC.ok,XC.okSoft], mismatch:[XC.plum,XC.plumSoft], notfound:[XC.warn,XC.warnSoft], nocode:[XC.err,XC.errSoft], nodb:[XC.ink2,XC.zebra], verify:[XC.blue,XC.blueSoft]};
const estadoTxt = a => ({valid:'Código válido', mismatch:'Código de otra persona', notfound:'Código inexistente', nocode:'Sin código', nodb:'Sin base', verify:'Verificar nombre'})[a.estado];
const estadoStyle = (cell,a) => { const [f,b]=ESTADO_COLOR[a.estado]; cell.font=fnt({bold:true,color:f}); cell.fill=fill(b); };
const lines = (s, w=48) => Math.max(1, ...String(s||'').split('\n').map(l=>Math.ceil(l.length/w)||1));
const sugText = a => (a.sugerencias||[]).map(s=>s.codigo+' – '+titleCase(s.nombre)).join('\n');

/* ── Columnas reutilizables */
const C = {
  n:{h:'#', w:5, v:(d,i)=>i+1, align:'center'},
  nombre:{h:'Nombre del asistente', w:32, v:'nombreCompleto', bold:true, wrap:true},
  nombreBD:{h:'Nombre en el Colegio', w:32, v:a=>titleCase(a.dbNombre), wrap:true},
  codigo:{h:'Código profesional', w:13, v:a=>codeOut(a.codigoNorm), align:'center'},
  codigoIng:{h:'Código escrito', w:14, v:a=>a.codigo||'', align:'center'},
  correo:{h:'Correo', w:32, v:'correo'},
  tiempo:{h:'Tiempo conectado (min)', w:13, v:a=>Math.round(a.tiempoEval ?? a.tiempo), align:'center', fmt:'0'},
  tiempoRaw:{h:'Tiempo conectado (min)', w:13, v:a=>Math.round(a.tiempo), align:'center', fmt:'0'},
  conex:{h:'Conexiones', w:11, v:'sesiones', align:'center'},
  prov:{h:'Provincia', w:14, v:'provincia'},
};

/* Bloques de la hoja Resumen (comunes a asistencia e inscripción) */
function summaryWS(wb){
  const ws=wb.addWorksheet('Resumen',{properties:{tabColor:{argb:XC.ink}}, views:[{showGridLines:false}],
    pageSetup:{orientation:'portrait',paperSize:9,fitToPage:true,fitToWidth:1,fitToHeight:0,margins:{left:.5,right:.5,top:.6,bottom:.6,header:.3,footer:.3}}});
  [3,36,14,12,62].forEach((w,i)=>ws.getColumn(i+1).width=w);
  const put=(row,col,val,f,extra={})=>{ const c=ws.getCell(row,col); c.value=val; c.font=fnt(f); Object.assign(c,extra); return c; };
  const S={ws, put, r:2};
  S.head=(kicker,title,sub)=>{
    put(S.r,2,kicker,{size:10,color:XC.ink3}); S.r++;
    ws.mergeCells(S.r,2,S.r,5); put(S.r,2,title,{size:20,bold:true}); ws.getRow(S.r).height=32; S.r++;
    ws.mergeCells(S.r,2,S.r,5); put(S.r,2,sub,{size:10,color:XC.ink2}); S.r+=2;
  };
  S.h=t=>{ put(S.r,2,t,{size:12,bold:true,color:XC.petrol}); S.r++; };
  S.rule=(t,h)=>{ ws.mergeCells(S.r,2,S.r,5); const rc=put(S.r,2,t,{size:10.5}); rc.alignment={wrapText:true,vertical:'middle'}; rc.fill=fill(XC.petrolSoft); rc.border={left:{style:'thick',color:{argb:XC.petrol}}}; ws.getRow(S.r).height=h; S.r+=2; };
  S.kv=list=>{ list.forEach(([k,v,bad])=>{ put(S.r,2,k,{color:XC.ink2}).alignment={vertical:'middle'}; ws.mergeCells(S.r,3,S.r,5); const c=put(S.r,3,v,{bold:true,color:bad?XC.err:XC.ink}); c.alignment={horizontal:'left',vertical:'middle'};
    ['B','C','D','E'].forEach(L=>ws.getCell(L+S.r).border={bottom:hair()}); ws.getRow(S.r).height=19; S.r++; }); S.r++; };
  S.table=(hdr, res, tot)=>{
    hdr.forEach((h,i)=>{ const c=put(S.r,2+i,h,{bold:true,color:XC.white}); c.fill=fill(XC.petrol); c.alignment={vertical:'middle',horizontal:i===1||i===2?'center':'left'}; });
    ws.getRow(S.r).height=22; S.r++;
    res.forEach(([k,v,m,fc,bc,bold])=>{
      const c1=put(S.r,2,k,{bold:!!bold,color:fc||XC.ink2}); const c2=put(S.r,3,v,{bold:!!bold,color:fc||XC.ink}); c2.alignment={horizontal:'center'};
      const c3=put(S.r,4,tot?v/tot:0,{color:fc||XC.ink2,bold:!!bold}); c3.numFmt='0%'; c3.alignment={horizontal:'center'};
      const c4=put(S.r,5,m,{size:9.5,color:XC.ink2}); c4.alignment={wrapText:true,vertical:'middle'};
      [c1,c2,c3,c4].forEach(c=>{ c.border={bottom:hair()}; if(bc) c.fill=fill(bc); c.alignment={...(c.alignment||{}),vertical:'middle'}; });
      ws.getRow(S.r).height=Math.max(20, Math.ceil(String(m).length/70)*14+6); S.r++;
    });
  };
  S.note=t=>{ ws.mergeCells(S.r,2,S.r,5); put(S.r,2,t,{size:9,italic:true,color:XC.ink3}); S.r+=2; };
  S.contents=list=>{ S.h('Contenido de este archivo'); list.forEach(([h,d])=>{ put(S.r,2,h,{bold:true}).alignment={vertical:'middle'}; ws.mergeCells(S.r,3,S.r,5); const c=put(S.r,3,d,{size:9.5,color:XC.ink2}); c.alignment={wrapText:true,vertical:'middle'};
    ['B','C','D','E'].forEach(L=>ws.getCell(L+S.r).border={bottom:hair()}); ws.getRow(S.r).height=30; S.r++; }); S.r++; };
  S.colors=list=>{ S.h('Cómo leer los colores'); list.forEach(([k,d,f,b])=>{ const c=put(S.r,2,k,{bold:true,color:f}); c.fill=fill(b); ws.mergeCells(S.r,3,S.r,5); put(S.r,3,d,{size:9.5,color:XC.ink2}); ws.getRow(S.r).height=19; S.r++; }); };
  return S;
}

/* ── Hoja de resumen y guía (asistencia) */
function summarySheet(wb, A, contenido){
  const S=summaryWS(wb), PA=A.filter(P), sec=A.length-PA.length;
  S.head('Informe de asistencia y certificación', state.settings.evento||'Actividad sin nombre', `Reporte: ${state.fileName}     Procesado: ${new Date().toLocaleString('es-CR')}`);
  S.h('Duración de la actividad');
  const ses=state.sesion;
  S.kv(ses ? [
    ['Inicio', ses.inicio!=null ? [fmtDay(ses.inicio), fmtClock(ses.inicio)].filter(Boolean).join('  ') : '—'],
    ['Finalización', ses.fin!=null ? [fmtDay(ses.fin), fmtClock(ses.fin)].filter(Boolean).join('  ') : '—'],
    ['Duración', `${durText(ses.min)}  (${Math.round(ses.min)} min)`],
    ['Cómo se calculó', ses.origen],
  ] : [['Duración','No disponible: el reporte no trae la hora de inicio y finalización ni las horas de entrada y salida', true]]);
  S.h('Regla de certificación'); S.rule(RULE_TEXT, 80);
  S.h('Criterios aplicados');
  S.kv([
    ['Tiempo mínimo exigido', minTimeText(), !state.settings.minTime],
    ['Base de médicos', `${(state.db?.count||0).toLocaleString('es-CR')} registros, actualizada ${fmtDate(state.db?.updatedAt)}`],
    ['Origen de la base', state.db?.source||'—'],
    ['Códigos corregidos a mano', A.filter(a=>a.editado).length],
    ['Códigos aceptados a mano', A.filter(a=>a.aceptado).length],
    ['Conexiones unidas', sec ? `${sec} (médicos que entraron con otro correo)` : 'Ninguna'],
    ['Lista de personal interno', state.staff ? `${state.staff.count} personas (${state.staff.source})` : 'No cargada: no se identificó al personal interno', !state.staff],
  ]);
  S.h('Resultado');
  const tot=PA.length, si=PA.filter(a=>a.aprobado).length, ints=PA.filter(a=>a.internoSin).length, no=tot-si-ints;
  const cnt=k=>PA.filter(a=>!a.aprobado && !a.interno && reasons(a).some(x=>x.k===k)).length;
  const intCert=PA.filter(a=>a.aprobado&&a.interno).length;
  S.table(['Resultado','Asistentes','%','Qué significa'], [
    ['Reciben certificado', si, 'Cumplen todas las condiciones de la regla.'+(intCert?` Incluye ${intCert} del personal interno con código válido.`:''), XC.ok, XC.okSoft, true],
    ['Personal interno sin certificado', ints, 'Personal interno o autorizado. Su asistencia es válida, pero no reciben certificado (sin código o sin cumplir la regla). Detalle en la hoja “Personal interno”.', XC.petrol, XC.petrolSoft, true],
    ['No reciben certificado', no, 'Externos a los que les falta al menos una condición. Detalle en la hoja “Sin certificado”.', XC.err, XC.errSoft, true],
    ['      Sin código', cnt('nocode'), 'No escribieron código profesional.'],
    ['      Código inexistente', cnt('notfound'), 'El código escrito no existe en la base del Colegio.'],
    ['      Código de otra persona', cnt('mismatch'), 'El código existe pero el nombre no coincide con su dueño.'],
    ['      Nombre por verificar', cnt('verify'), 'Escribieron una sola palabra del nombre o no tienen nombre: hay que confirmar que son los dueños del código.'],
    ['      Tiempo insuficiente', cnt('time'), 'Se conectaron menos del tiempo mínimo.'],
    ['Total de asistentes', tot, 'Personas únicas: las reconexiones se suman y quien entró con varios correos cuenta una sola vez.', XC.ink, null, true],
  ], tot);
  S.note('El desglose corresponde a “No reciben certificado”. Un asistente puede tener más de un motivo, por eso puede sumar más que ese total.');
  S.contents(contenido);
  S.colors([['Personal interno','Está en la lista de personal interno o autorizado (Hoja 2).',XC.petrol,XC.petrolSoft],
   ['Código válido','El código existe y pertenece al asistente.',XC.ok,XC.okSoft],
   ['Verificar nombre','El nombre está incompleto: falta confirmar que es el dueño del código.',XC.blue,XC.blueSoft],
   ['Código de otra persona','El código existe pero es de otro médico.',XC.plum,XC.plumSoft],
   ['Código inexistente','No está en la base del Colegio.',XC.warn,XC.warnSoft],
   ['Sin código','El asistente no escribió código.',XC.err,XC.errSoft]]);
  return S.ws;
}

function provinceSheet(wb, A){
  const pc=provCounts(), PA=A.filter(asistio), tot=PA.length, sinTiempo=A.filter(P).length-tot;
  const rows=pc.map(([p,n])=>({p,n,pct:tot?n/tot:0, si:PA.filter(a=>(a.provincia||'Sin provincia')===p && a.aprobado).length}));
  const ws=tableSheet(wb,'Por provincia',{title:'Asistentes por provincia',
    subtitle:`${tot} asistentes con más de 0 min de conexión`+(sinTiempo?`. No se cuentan ${sinTiempo} ${plural(sinTiempo,'persona','personas')} del reporte con 0 min.`:'.'),
    columns:[{h:'Provincia',w:24,v:'p',bold:true},{h:'Asistentes',w:13,v:'n',align:'center'},{h:'% del total',w:13,v:'pct',fmt:'0.0%',align:'center'},{h:'Con certificado',w:16,v:'si',align:'center'}], rows});
  const last=5+rows.length+1;
  ws.getCell(last,1).value='Total'; ws.getCell(last,2).value={formula:`SUM(B6:B${last-1})`}; ws.getCell(last,3).value={formula:`SUM(C6:C${last-1})`}; ws.getCell(last,4).value={formula:`SUM(D6:D${last-1})`};
  [1,2,3,4].forEach(i=>{ const c=ws.getCell(last,i); c.font=fnt({bold:true}); c.border={top:{style:'medium',color:{argb:XC.ink}}}; if(i>1) c.alignment={horizontal:'center'}; });
  ws.getCell(last,3).numFmt='0.0%';
  if (rows.length) ws.addConditionalFormatting({ref:`B6:B${5+rows.length}`, rules:[{type:'dataBar', cfvo:[{type:'num',value:0},{type:'max'}], color:{argb:'FF7DB8C9'}, gradient:false}]});
  return ws;
}

function sinCertCols(){
  return [C.n, C.nombre, C.correo, C.tiempo, C.codigoIng,
    {h:'Por qué no recibe certificado', w:44, wrap:true, v:a=>reasons(a).map(x=>'• '+x.t).join('\n'), style:c=>{ c.font=fnt({color:XC.err}); }},
    {h:'Qué hacer', w:46, wrap:true, v:a=>[...new Set(reasons(a).map(x=>x.h))].join('\n'), style:c=>{ c.font=fnt({color:XC.ink2,size:9.5}); }},
    {h:'Código sugerido (por nombre)', w:30, wrap:true, v:sugText},
    C.prov];
}
function internoSheet(wb, A, sub, footer){
  const I=A.filter(a=>a.interno && P(a));
  if (!I.length && !state.staff) return;
  tableSheet(wb,'Personal interno',{tab:XC.petrol, footer, title:`Personal interno o autorizado: ${I.length} asistentes`, subtitle:sub,
    note:'Personas de la lista de personal interno o autorizado (Hoja 2 de la base). Su ingreso a la actividad es válido. Solo reciben certificado si además son médicos con código válido y cumplen la regla; quienes aparecen con “No” no reciben certificado. Si alguno ya está incorporado y no escribió su código, la columna “Código sugerido” ayuda a encontrarlo.',
    columns:[C.n, C.nombre, {h:'Nombre en la lista interna',w:28,v:'internoNombre',wrap:true}, C.correo,
      {h:'Reconocido por',w:13,v:a=>a.internoVia==='correo'?'Correo':'Nombre',align:'center'}, C.tiempo, C.codigoIng,
      {h:'Estado del código',w:20,v:a=>estadoTxt(a),style:estadoStyle},
      {h:'Certificado',w:11,v:a=>'',align:'center',style:(c,a)=>yesNo(c,a.aprobado)},
      {h:'Observación',w:44,wrap:true,v:a=>a.aprobado?'Médico con código válido: recibe certificado.':reasons(a).filter(x=>x.k!=='interno').map(x=>'• '+x.t).join('\n')||'Sin certificado.'},
      {h:'Código sugerido (por nombre)',w:30,wrap:true,v:sugText}],
    rows:I, rowHeight:a=>Math.max(18, Math.max(reasons(a).length, (a.sugerencias||[]).length)*15+4),
    empty: state.staff ? 'Ningún asistente está en la lista de personal interno.' : 'La lista de personal interno no estaba cargada.'});
}
const sinCertHeight = a => Math.max(18, Math.max(reasons(a).length, ...reasons(a).map(x=>lines(x.h))) * 15 + 4);
const otrosCorreos = a => (a.otros||[]).map(o=>o.correo||o.nombreCompleto).join('; ');

function buildFullWorkbook(){
  const A=[...state.attendees].sort(sorter({col:'nombreCompleto',dir:'asc'}));
  const ev=state.settings.evento||'Actividad';
  const sub=[ev, sesionTxt(), state.fileName].filter(Boolean).join('   ·   ');
  const wb=newWB();
  summarySheet(wb, A, [
    ['Con certificado','Médicos que cumplen la regla. Es la lista que se usa para emitir los certificados.'],
    ['Sin certificado','Asistentes externos que no cumplen la regla, con el motivo y qué hacer en cada caso.'],
    ['Personal interno','Asistentes de la lista de personal interno o autorizado, con o sin certificado.'],
    ['Detalle completo','Todas las filas del reporte con cada verificación realizada, incluidas las conexiones unidas.'],
    ['Asistentes','Tiempo total por correo, sumando sus reconexiones.'],
    ['Por provincia','Distribución geográfica de los asistentes.'],
    ['Datos originales','El reporte tal como se exportó de WebEx o Zoom, sin cambios.'],
  ]);
  const si=A.filter(a=>a.aprobado), no=A.filter(a=>P(a) && !a.aprobado && !a.interno);
  const certCols=[C.n, {...C.nombreBD,h:'Nombre para el certificado (según el Colegio)',bold:true}, C.codigo, C.nombre, C.correo, C.tiempo, C.prov];
  if (si.some(a=>a.otros.length)) certCols.push({h:'Otros correos con los que entró',w:30,wrap:true,v:otrosCorreos});
  tableSheet(wb,'Con certificado',{tab:XC.ok, title:`Reciben certificado: ${si.length} médicos`, subtitle:sub, note:RULE_TEXT,
    columns:certCols, rows:si, empty:'Ningún asistente cumple la regla de certificación.'});
  tableSheet(wb,'Sin certificado',{tab:XC.err, title:`No reciben certificado: ${no.length} asistentes`, subtitle:sub,
    note:'A estas personas no se les emite certificado. La columna “Qué hacer” indica si el caso puede resolverse (por ejemplo, un código mal digitado). Si se corrige, vuelva a exportar desde la herramienta.',
    noteColor:{f:XC.err,b:XC.errSoft}, columns:sinCertCols(), rows:no, rowHeight:sinCertHeight, empty:'No hay asistentes externos sin certificado.'});
  internoSheet(wb, A, sub);
  const unidaTxt = a => a.secundario ? 'Fila principal: '+(a.principal.correo||a.principal.nombreCompleto) : (a.otros.length ? a.otros.map(o=>o.correo||o.nombreCompleto).join('\n') : '');
  tableSheet(wb,'Detalle completo',{title:'Detalle completo de la validación', subtitle:sub,
    note:'Cada fila muestra las verificaciones de la regla. “Certificado” es Sí solo cuando todas se cumplen. Las filas “unidas” son el mismo médico con otro correo: su tiempo se suma a la fila principal.',
    columns:[C.n, C.nombre, C.correo, C.tiempo, C.conex, C.codigoIng,
      {h:'Código usado',w:12,v:a=>codeOut(a.codigoNorm),align:'center',style:(c,a)=>{ if(a.editado){ c.fill=fill(XC.plumSoft); c.note='Corregido a mano. Original: '+(a.codigo||'vacío'); } }},
      C.nombreBD, {h:'Palabras del nombre que coinciden',w:13,v:a=>a.coinciden??'',align:'center'},
      {h:'Estado del código',w:20,v:a=>estadoTxt(a),style:estadoStyle},
      {h:'Unida con',w:28,wrap:true,v:unidaTxt},
      {h:'Personal interno',w:11,v:a=>a.interno?'Sí':'',align:'center',style:(c,a)=>{ if(a.interno){ c.font=fnt({bold:true,color:XC.petrol}); c.fill=fill(XC.petrolSoft); } }},
      {h:'Cumple tiempo',w:11,v:a=>'',align:'center',style:(c,a)=>yesNo(c,a.cumpleTiempo)},
      {h:'Certificado',w:11,v:a=>'',align:'center',style:(c,a)=>yesNo(c,a.aprobado)},
      {h:'Motivo',w:48,wrap:true,v:a=>motivo(a)}, C.prov],
    rows:A, rowHeight:a=>Math.max(18, Math.max(lines(motivo(a)), lines(unidaTxt(a),26))*14+4)});
  tableSheet(wb,'Asistentes',{title:'Asistentes consolidados', subtitle:sub, note:'Tiempo total por correo: si alguien se desconectó y volvió a entrar, sus tiempos se suman (sin contar dos veces las conexiones simultáneas).',
    columns:[C.n,{h:'Nombre',w:18,v:'nombre'},{h:'Apellido',w:16,v:'apellido'},{h:'Segundo apellido',w:16,v:'segundoApellido'},C.correo,C.tiempoRaw,C.conex,{h:'Código escrito',w:14,v:a=>codeOut(normCode(a.codigo))||a.codigo,align:'center'},C.prov],
    rows:[...A].sort(sorter({col:'apellido',dir:'asc'}))});
  provinceSheet(wb, A);
  rawSheet(wb, state.raw);
  return wb;
}
function rawSheet(wb, raw){
  if (!raw) return;
  const ws=wb.addWorksheet('Datos originales',{properties:{tabColor:{argb:XC.ink3}},views:[{state:'frozen',ySplit:1}]});
  ws.addRow(raw.headers); raw.rows.forEach(r=>ws.addRow(r));
  ws.getRow(1).eachCell(c=>{ c.font=fnt({bold:true,color:XC.white}); c.fill=fill(XC.ink2); });
  raw.headers.forEach((h,i)=>ws.getColumn(i+1).width=Math.min(40,Math.max(12,String(h).length+4)));
}

function buildCertWorkbook(){
  const A=[...state.attendees].sort(sorter({col:'nombreCompleto',dir:'asc'}));
  const ev=state.settings.evento||'Actividad';
  const si=A.filter(a=>a.aprobado), no=A.filter(a=>P(a) && !a.aprobado && !a.interno);
  const wb=newWB();
  const cols=[C.n, {...C.nombreBD,h:'Nombre para el certificado (según el Colegio)',w:40,bold:true}, C.codigo,
      {h:'Nombre escrito por el asistente',w:32,v:'nombreCompleto',wrap:true}, C.correo, C.tiempo, {h:'Actividad',w:34,v:()=>ev,wrap:true}];
  if (si.some(a=>a.otros.length)) cols.push({h:'Otros correos con los que entró',w:30,wrap:true,v:otrosCorreos});
  tableSheet(wb,'Certificados',{tab:XC.ok, title:`Lista para certificados: ${ev}`,
    subtitle:`${si.length} médicos cumplen la regla de certificación.${state.sesion?' '+sesionTxt()+'.':''} Tiempo mínimo: ${minTimeText()}. Generado el ${new Date().toLocaleString('es-CR')}`,
    note:RULE_TEXT, footer:ev, columns:cols, rows:si, empty:'Ningún asistente cumple la regla de certificación.'});
  tableSheet(wb,'No reciben certificado',{tab:XC.err, title:`No reciben certificado: ${no.length} asistentes`,
    subtitle:'Esta hoja es solo de referencia. A estas personas no se les emite certificado.', footer:ev,
    note:'Motivos posibles: no escribió código, el código no existe, el código pertenece a otra persona, el nombre está incompleto o no cumplió el tiempo mínimo.',
    noteColor:{f:XC.err,b:XC.errSoft}, columns:sinCertCols(), rows:no, rowHeight:sinCertHeight, empty:'No hay asistentes externos sin certificado.'});
  internoSheet(wb, A, 'Referencia: su asistencia es válida; solo los médicos con código válido que cumplen la regla aparecen también en “Certificados”.', ev);
  return wb;
}

function buildWxWorkbook(){
  const rows=getWxFiltered(); const ev=state.settings.evento||'Actividad'; const wb=newWB();
  tableSheet(wb,'Asistentes',{title:'Asistentes consolidados', subtitle:[ev, sesionTxt(), rows.length+' asistentes'].filter(Boolean).join('   ·   '), note:'Tiempo total por correo: si alguien se desconectó y volvió a entrar, sus tiempos se suman (sin contar dos veces las conexiones simultáneas).',
    columns:[C.n,{h:'Nombre',w:18,v:'nombre'},{h:'Apellido',w:16,v:'apellido'},{h:'Segundo apellido',w:16,v:'segundoApellido'},C.correo,C.tiempoRaw,C.conex,{h:'Código escrito',w:14,v:a=>codeOut(normCode(a.codigo))||a.codigo,align:'center'},C.prov], rows});
  provinceSheet(wb, state.attendees);
  return wb;
}

/* ── Excel de aprobación de inscritos */
const DEC_COLOR = {aprobar:[XC.ok,XC.okSoft], 'aprobar-int':[XC.petrol,XC.petrolSoft], verificar:[XC.blue,XC.blueSoft], rechazar:[XC.err,XC.errSoft]};
const decStyle = (cell,x) => { const [f,b]=DEC_COLOR[x.decision]; cell.font=fnt({bold:true,color:f}); cell.fill=fill(b); };
const zoomCol = {h:'Estado en Zoom',w:14,v:x=>ZOOM_TXT[x.zoom]||'',align:'center',style:(c,x)=>{ if(x.alerta){ c.font=fnt({bold:true,color:XC.err}); c.note=x.alerta; } }};
const regMotivoCol = (color) => ({h:'Motivo',w:58,wrap:true,v:'motivo',style:c=>{ c.font=fnt({color:color||XC.ink2}); }});
const regHeight = x => Math.max(18, lines(x.motivo,62)*14+4);
function buildRegWorkbook(){
  const R=state.reg, L=[...R.list].sort(sorter({col:'nombreCompleto',dir:'asc'}));
  const titulo=R.fileName.replace(/\.[^.]+$/,''), sub=`Reporte de inscripción: ${R.fileName}`;
  const ap=L.filter(x=>x.decision.startsWith('aprobar')), no=L.filter(x=>x.decision==='rechazar'), ve=L.filter(x=>x.decision==='verificar');
  const wb=newWB();
  // Resumen
  const S=summaryWS(wb), tot=L.length;
  S.head('Aprobación de inscritos', titulo, `${sub}     Procesado: ${new Date().toLocaleString('es-CR')}`);
  S.h('Criterio de aprobación'); S.rule(REG_RULE, 84);
  S.h('Criterios aplicados');
  S.kv([
    ['Base de médicos', `${(state.db?.count||0).toLocaleString('es-CR')} registros, actualizada ${fmtDate(state.db?.updatedAt)}`, !state.db],
    ['Lista de personal interno', state.staff ? `${state.staff.count} personas (${state.staff.source})` : 'No cargada: no se identificó al personal interno', !state.staff],
    ['Códigos corregidos a mano', L.filter(x=>x.editado).length],
    ['Confirmados a mano', L.filter(x=>x.aceptado).length],
  ]);
  S.h('Resultado');
  const c=f=>L.filter(f).length;
  const res=[
    ['Aprobar', ap.length, 'Se pueden aprobar en Zoom. Detalle en la hoja “Aprobar”.', XC.ok, XC.okSoft, true],
    ['      Médicos con código válido', c(x=>x.decision==='aprobar'), 'El código existe y pertenece a quien se inscribió.'],
    ['      Personal interno', c(x=>x.decision==='aprobar-int'), 'Ingreso autorizado (Hoja 2). Sin código válido no recibe certificado.'],
    ['Verificar', ve.length, 'Nombre incompleto: confirme a mano antes de aprobar. Detalle en la hoja “Verificar”.', XC.blue, XC.blueSoft, true],
    ['No aprobar', no.length, 'No cumplen el criterio. Detalle y motivo en la hoja “No aprobar”.', XC.err, XC.errSoft, true],
    ['      Sin código', c(x=>x.decision==='rechazar'&&x.estado==='nocode'), 'No escribieron código profesional.'],
    ['      Código inexistente', c(x=>x.decision==='rechazar'&&x.estado==='notfound'), 'El código no existe en la base del Colegio.'],
    ['      Código de otra persona', c(x=>x.decision==='rechazar'&&x.estado==='mismatch'), 'El código existe, pero es de otro médico.'],
    ['Total de inscritos', tot, 'Personas únicas: quien se inscribió dos veces con el mismo correo cuenta una vez.', XC.ink, null, true],
  ];
  if (R.hasZoom) res.push(['Con estado distinto en Zoom', c(x=>!!x.alerta), 'Ya aprobados en Zoom que no cumplen, o rechazados que sí cumplen. Revíselos en Zoom.', XC.err, null, true]);
  S.table(['Decisión','Inscritos','%','Qué significa'], res, tot);
  S.r++;
  S.contents([
    ['Aprobar','Inscritos que se pueden aprobar, con el código validado y el motivo.'],
    ['No aprobar','Inscritos que no cumplen, con el motivo y, si hay, un código sugerido por nombre.'],
    ['Verificar','Casos con el nombre incompleto que hay que confirmar a mano.'],
    ['Todos','Todos los inscritos con su decisión y motivo.'],
    ['Datos originales','El reporte tal como se exportó de Zoom, sin cambios.'],
  ]);
  // Hojas de detalle
  tableSheet(wb,'Aprobar',{tab:XC.ok, title:`Aprobar: ${ap.length} inscritos`, subtitle:sub, note:REG_RULE, footer:titulo,
    columns:[C.n, {...C.nombre,h:'Nombre del inscrito'}, C.correo, C.codigo, C.nombreBD,
      {h:'Tipo',w:16,v:x=>x.decision==='aprobar-int'?'Personal interno':'Médico',style:(cl,x)=>{ if(x.decision==='aprobar-int'){ cl.font=fnt({bold:true,color:XC.petrol}); } }},
      regMotivoCol(), zoomCol],
    rows:ap, rowHeight:regHeight, empty:'Ningún inscrito cumple el criterio de aprobación.'});
  tableSheet(wb,'No aprobar',{tab:XC.err, title:`No aprobar: ${no.length} inscritos`, subtitle:sub, footer:titulo,
    note:'A estas personas no se les aprueba la inscripción. Si alguien envía su código correcto, corríjalo en la herramienta y vuelva a exportar.', noteColor:{f:XC.err,b:XC.errSoft},
    columns:[C.n, {...C.nombre,h:'Nombre del inscrito'}, C.correo, C.codigoIng, regMotivoCol(XC.err), {h:'Código sugerido (por nombre)',w:30,wrap:true,v:sugText}, zoomCol],
    rows:no, rowHeight:regHeight, empty:'No hay inscritos para rechazar.'});
  tableSheet(wb,'Verificar',{tab:XC.blue, title:`Verificar: ${ve.length} inscritos`, subtitle:sub, footer:titulo,
    note:'El código existe, pero el inscrito escribió el nombre incompleto. Confirme que es el dueño del código antes de aprobar.', noteColor:{f:XC.blue,b:XC.blueSoft},
    columns:[C.n, {...C.nombre,h:'Nombre del inscrito'}, C.correo, C.codigo, C.nombreBD, regMotivoCol(), zoomCol],
    rows:ve, rowHeight:regHeight, empty:'No hay inscritos por verificar.'});
  tableSheet(wb,'Todos',{title:`Todos los inscritos: ${tot}`, subtitle:sub, footer:titulo,
    columns:[C.n, {...C.nombre,h:'Nombre del inscrito'}, C.correo, C.codigoIng,
      {h:'Código validado',w:13,v:x=>codeOut(x.codigoNorm),align:'center',style:(cl,x)=>{ if(x.editado){ cl.fill=fill(XC.plumSoft); cl.note='Corregido a mano. Original: '+(x.codigo||'vacío'); } }},
      C.nombreBD, {h:'Decisión',w:18,v:x=>DECISION[x.decision],style:decStyle}, regMotivoCol(), zoomCol, C.prov],
    rows:L, rowHeight:regHeight});
  rawSheet(wb, R.raw);
  return wb;
}

function confirmNoTime(){
  if (state.settings.minTime) return true;
  return confirm('No ha definido un tiempo mínimo, así que el tiempo de conexión no se está evaluando.\n\nLa regla exige un tiempo mínimo para dar certificado. ¿Desea exportar de todos modos?');
}
async function exportFull(){
  if (!state.attendees.length || !needExcel() || !confirmNoTime()) return;
  await saveWB(buildFullWorkbook(), safeName(state.settings.evento,'actividad')+' - informe de asistencia.xlsx'); toast('Informe en Excel descargado');
}
async function exportCert(){
  if (!state.attendees.length || !needExcel() || !confirmNoTime()) return;
  if (!state.attendees.some(a=>a.aprobado)){ toast('Ningún asistente cumple la regla de certificación'); return; }
  await saveWB(buildCertWorkbook(), safeName(state.settings.evento,'actividad')+' - lista para certificados.xlsx');
  toast(state.attendees.filter(a=>a.aprobado).length+' médicos en la lista para certificados');
}
async function exportWxXLSX(){
  if (!state.attendees.length || !needExcel()) return;
  await saveWB(buildWxWorkbook(), safeName(state.settings.evento,'asistentes')+' - asistentes.xlsx');
}
async function exportRegXLSX(){
  if (!state.reg.list.length || !needExcel()) return;
  await saveWB(buildRegWorkbook(), safeName(state.reg.fileName.replace(/\.[^.]+$/,''),'inscritos')+' - aprobación de inscritos.xlsx');
  toast('Excel de aprobación descargado');
}

// Evita que Excel ejecute como fórmula un nombre escrito por un asistente (p. ej. “=HYPERLINK(…)”)
const csvSafe = v => { const t=String(v??''); return /^[=+\-@\t\r]/.test(t) && !/^-?\d+([.,]\d+)?$/.test(t) ? "'"+t : t; };
function downloadCSV(rows, name){
  const csv=rows.map(r=>r.map(v=>`"${csvSafe(v).replace(/"/g,'""')}"`).join(',')).join('\r\n');
  const url=URL.createObjectURL(new Blob(['\uFEFF'+csv],{type:'text/csv;charset=utf-8;'}));
  const a=document.createElement('a'); a.href=url; a.download=name; a.click(); setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function exportValCSV(){
  const rows=getValFiltered();
  downloadCSV([['Nombre completo','Correo','Tiempo (min)','Código','Nombre en el Colegio','Palabras que coinciden','Estado del código','Unida a','Personal interno','Certificado','Motivo'],
    ...rows.map(a=>[a.nombreCompleto,a.correo,Math.round(a.tiempoEval),a.codigoNorm||a.codigoUsado,titleCase(a.dbNombre),a.coinciden??'',estadoTxt(a),a.secundario?(a.principal.correo||a.principal.nombreCompleto):'',a.interno?'Sí':'No',a.aprobado?'Sí':'No',a.motivo])],
    safeName(state.settings.evento,'validacion')+' - '+state.filter+'.csv');
}
function exportWxCSV(){
  downloadCSV([['Nombre','Apellido','Segundo apellido','Correo','Tiempo (min)','Conexiones','Código profesional','Provincia'],
    ...getWxFiltered().map(a=>[a.nombre,a.apellido,a.segundoApellido,a.correo,Math.round(a.tiempo),a.sesiones,a.codigo,a.provincia])],
    safeName(state.settings.evento,'asistentes')+' - consolidado.csv');
}
function exportRegCSV(){
  downloadCSV([['Nombre','Correo','Código escrito','Código validado','Nombre en el Colegio','Decisión','Motivo','Estado en Zoom','Provincia'],
    ...getRegFiltered().map(x=>[x.nombreCompleto,x.correo,x.codigo,x.codigoNorm,titleCase(x.dbNombre),DECISION[x.decision],x.motivo,ZOOM_TXT[x.zoom]||'',x.provincia])],
    safeName(state.reg.fileName.replace(/\.[^.]+$/,''),'inscritos')+' - '+state.reg.filter+'.csv');
}
async function copyText(t){
  try{ await navigator.clipboard.writeText(t); return true; }
  catch(e){ const ta=document.createElement('textarea'); ta.value=t; document.body.appendChild(ta); ta.select(); const ok=document.execCommand('copy'); ta.remove(); return ok; }
}

// ═════════════════════════════════════════════════════════════
//  AJUSTES
// ═════════════════════════════════════════════════════════════
function saveSettings(){
  const s=state.settings;
  s.evento=$('set-evento').value.trim(); s.dur=$('set-dur').value; s.pct=$('set-pct').value;
  s.minTime=Math.max(0, parseFloat($('set-min').value)||0);
  lsSet(CONFIG.SET_KEY, s);
}
function loadSettings(){
  const s=lsGet(CONFIG.SET_KEY); if(!s) return;
  Object.assign(state.settings, s);
  $('set-dur').value=s.dur||''; $('set-pct').value=s.pct||''; $('set-min').value=s.minTime||0;
}
function recalcMin(){
  const d=parseFloat($('set-dur').value), p=parseFloat($('set-pct').value);
  if (!isNaN(d) && !isNaN(p)) $('set-min').value=Math.ceil(d*p/100);
  saveSettings(); revalidate();
}

// ═════════════════════════════════════════════════════════════
//  EVENTOS
// ═════════════════════════════════════════════════════════════
const TABS=['val','reg','wx','db','help'];
function switchTab(t){
  TABS.forEach(k=>$('panel-'+k).hidden = k!==t);
  document.querySelectorAll('.nav-item').forEach(b=>{ if(b.dataset.tab===t) b.setAttribute('aria-current','page'); else b.removeAttribute('aria-current'); });
  window.scrollTo(0,0);
}
document.querySelectorAll('.nav-item').forEach(b=>b.addEventListener('click',()=>switchTab(b.dataset.tab)));
$('db-status').addEventListener('click',()=>switchTab('db'));

function bindDrop(zoneId, inputId, panelId, changeBtnId, handler){
  const dz=$(zoneId);
  dz.addEventListener('click',()=>$(inputId).click());
  dz.addEventListener('keydown',e=>{ if(e.key==='Enter'||e.key===' '){ e.preventDefault(); $(inputId).click(); } });
  dz.addEventListener('dragover',e=>{e.preventDefault();dz.classList.add('dragging');});
  dz.addEventListener('dragleave',()=>dz.classList.remove('dragging'));
  dz.addEventListener('drop',e=>{e.preventDefault();e.stopPropagation();dz.classList.remove('dragging');handler(e.dataTransfer.files[0]);});
  $(inputId).addEventListener('change',e=>handler(e.target.files[0]));
  $(changeBtnId).addEventListener('click',()=>$(inputId).click());
  $(panelId).addEventListener('dragover',e=>e.preventDefault());
  $(panelId).addEventListener('drop',e=>{ e.preventDefault(); if(e.dataTransfer.files[0]) handler(e.dataTransfer.files[0]); });
}
bindDrop('drop-zone','file-att','panel-val','btn-change-file',handleAttendeeFile);
bindDrop('reg-zone','file-reg','panel-reg','btn-reg-change',handleRegFile);
$('btn-close-file').addEventListener('click',closeAttendees);
$('btn-reg-close').addEventListener('click',closeReg);

// Atajos: “/” busca en la sección visible, Esc limpia, Alt+1…5 cambia de sección
const SEARCH_OF = {val:'val-search', reg:'reg-search', wx:'wx-search', db:'db-search'};
document.addEventListener('keydown',e=>{
  const tag=(e.target.tagName||'').toLowerCase(), typing = tag==='input'||tag==='textarea'||e.target.isContentEditable;
  if (e.altKey && /^[1-5]$/.test(e.key)){ e.preventDefault(); switchTab(TABS[+e.key-1]); return; }
  if (e.key==='/' && !typing && !e.ctrlKey && !e.metaKey){
    const cur=TABS.find(t=>!$('panel-'+t).hidden), inp=$(SEARCH_OF[cur]);
    if (inp && inp.offsetParent){ e.preventDefault(); inp.focus(); inp.select(); }
  }
  if (e.key==='Escape' && e.target.type==='search' && e.target.value){ e.target.value=''; e.target.dispatchEvent(new Event('input')); }
});

$('set-evento').addEventListener('input',saveSettings);
$('btn-use-dur').addEventListener('click',()=>{
  if (!state.sesion) return;
  $('set-dur').value=Math.round(state.sesion.min); recalcMin(); $('btn-use-dur').hidden=true;
  toast('Duración de '+Math.round(state.sesion.min)+' min aplicada'+($('set-pct').value?': el tiempo mínimo se recalculó':''));
});
$('set-dur').addEventListener('input',recalcMin);
$('set-pct').addEventListener('input',recalcMin);
$('set-min').addEventListener('input',()=>{ saveSettings(); revalidate(); });

// Filtros (tira, leyenda y pestañas)
function bindFilters(ids, getStore, render){
  ids.forEach(id=>$(id).addEventListener('click',e=>{
    const b=e.target.closest('[data-filter]'); if(!b) return;
    const S=getStore(), k=b.dataset.filter;
    S.filter = (S.filter===k && k!=='all') ? 'all' : k;
    render();
  }));
}
bindFilters(['strip','strip-legend','val-filters'], ()=>state, renderValidation);
bindFilters(['reg-strip','reg-legend','reg-filters'], ()=>state.reg, renderReg);
let st; $('val-search').addEventListener('input',()=>{ clearTimeout(st); st=setTimeout(renderValidation,150); });
let rt; $('reg-search').addEventListener('input',()=>{ clearTimeout(rt); rt=setTimeout(renderReg,150); });

// Tablas con casillas de código: corregir, Enter para pasar al siguiente, sugerencias y aceptaciones
function bindCodeTable(tbody, getStore, reval){
  const commit=(inp, next)=>{
    const S=getStore(), key=inp.dataset.key, a=S.byKey.get(key); if(!a) return;
    const v=inp.value.trim(), orig=String(a.codigo??'').trim();
    const cur = S.overrides[key]!==undefined ? String(S.overrides[key]) : orig;
    const idx=[...tbody.querySelectorAll('.code')].indexOf(inp);
    if (v!==cur){ if (v===orig) delete S.overrides[key]; else S.overrides[key]=v; reval(); }
    if (next){
      const now=[...tbody.querySelectorAll('.code')];
      const same=now.findIndex(x=>x.dataset.key===key);
      const t = same>=0 ? now[same+1] : now[Math.max(0,idx)];
      if (t){ t.focus(); t.select(); }
    }
  };
  tbody.addEventListener('change',e=>{ const inp=e.target.closest('.code'); if(inp && inp.isConnected) commit(inp,false); });
  tbody.addEventListener('keydown',e=>{ if(e.key==='Enter' && e.target.classList.contains('code')){ e.preventDefault(); commit(e.target,true); } });
  tbody.addEventListener('click',e=>{
    const b=e.target.closest('button'); if(!b) return;
    const S=getStore();
    if (b.dataset.apply){ S.overrides[b.dataset.key]=b.dataset.apply; reval(); toast('Código '+b.dataset.apply+' aplicado'); }
    else if (b.dataset.accept){ const a=S.byKey.get(b.dataset.accept); S.accepted[a.key]=a.codigoNorm; reval(); toast('Código aceptado'); }
    else if (b.dataset.unaccept){ delete S.accepted[b.dataset.unaccept]; reval(); }
    else if (b.dataset.revert){ delete S.overrides[b.dataset.revert]; reval(); toast('Código original restaurado'); }
  });
}
bindCodeTable($('val-tbody'), ()=>state, revalidate);
bindCodeTable($('reg-tbody'), ()=>state.reg, revalidateReg);

function bindSort(tableId, getSort, render){
  document.querySelectorAll(`#${tableId} th[data-sort]`).forEach(th=>th.addEventListener('click',()=>{
    const s=getSort(); if(s.col===th.dataset.sort) s.dir=s.dir==='asc'?'desc':'asc'; else { s.col=th.dataset.sort; s.dir='asc'; } render();
  }));
}
bindSort('val-table',()=>state.vSort,renderValidation);
bindSort('wx-table',()=>state.wSort,renderWx);
bindSort('reg-table',()=>state.reg.sort,renderReg);

$('btn-xlsx').addEventListener('click',exportFull);
$('btn-cert').addEventListener('click',exportCert);
$('btn-csv').addEventListener('click',exportValCSV);
async function copyEmails(list, what){
  const em=[...new Set(list.map(a=>a.correo).filter(Boolean))];
  if (!em.length){ toast('No hay correos '+what); return; }
  toast(await copyText(em.join('; ')) ? `${em.length} correos copiados` : 'No se pudieron copiar los correos');
}
$('btn-emails').addEventListener('click',()=>copyEmails(getValFiltered(),'en esta vista'));
$('btn-reg-view').addEventListener('click',()=>copyEmails(getRegFiltered(),'en esta vista'));
$('btn-reg-ok').addEventListener('click',async()=>{
  const R=state.reg;
  // Con estado de Zoom en el reporte, solo los que todavía no están aprobados allí
  const list=R.list.filter(x=>x.decision.startsWith('aprobar') && (!R.hasZoom || x.zoom!=='aprobado'));
  const em=[...new Set(list.map(x=>x.correo).filter(Boolean))];
  if (!em.length){ toast(R.hasZoom ? 'No hay inscritos pendientes de aprobar' : 'No hay correos para aprobar'); return; }
  toast(await copyText(em.join('; ')) ? `${em.length} correos copiados`+(R.hasZoom?' (aún no aprobados en Zoom)':'') : 'No se pudieron copiar los correos');
});
$('btn-reg-xlsx').addEventListener('click',exportRegXLSX);
$('btn-reg-csv').addEventListener('click',exportRegCSV);

let wt; ['wx-search','wx-tmin','wx-tmax'].forEach(id=>$(id).addEventListener('input',()=>{clearTimeout(wt);wt=setTimeout(renderWx,150);}));
$('wx-prov').addEventListener('click',e=>{ const p=e.target.closest('[data-prov]'); if(!p) return; state.prov = state.prov===p.dataset.prov?null:p.dataset.prov; renderWx(); });
$('wx-clear-prov').addEventListener('click',()=>{ state.prov=null; renderWx(); });
$('wx-xlsx').addEventListener('click',exportWxXLSX);
$('wx-csv').addEventListener('click',exportWxCSV);

// ── Conexión: formulario
function renderConn(){
  const ok=!!conn.sheetId;
  $('conn-state').textContent = ok ? 'Conectada' : 'Sin configurar';
  $('conn-state').classList.toggle('ok', ok);
  if (document.activeElement!==$('conn-sheet')) $('conn-sheet').value = ok ? `https://docs.google.com/spreadsheets/d/${conn.sheetId}/edit` : '';
  if (document.activeElement!==$('conn-gas')) $('conn-gas').value = conn.gasUrl || '';
  $('conn-share').disabled = !ok; $('conn-forget').hidden = !ok && !conn.gasUrl;
  $('db-open').hidden = !ok;
  if (ok) $('db-open').href = `https://docs.google.com/spreadsheets/d/${conn.sheetId}/edit`;
  $('db-refresh').disabled = !ok && !conn.gasUrl;
}
$('conn-save').addEventListener('click',()=>{
  const id=parseSheetId($('conn-sheet').value), gas=cleanGasUrl($('conn-gas').value);
  if (id===null || (!id && !gas)){ showMsg('db-msg','err','El enlace no parece de una hoja de Google. Debe verse así: <b>https://docs.google.com/spreadsheets/d/…/edit</b>'); $('conn-sheet').focus(); return; }
  if (gas===null){ showMsg('db-msg','err','La dirección de respaldo debe ser de Apps Script (<b>https://script.google.com/…</b>) o quedar vacía.'); return; }
  conn.sheetId=id; conn.gasUrl=gas; lsSet(CONFIG.CONN_KEY,{...conn});
  showMsg('db-msg',null); renderConn(); refreshDB(true); refreshStaff(true);
});
$('conn-sheet').addEventListener('keydown',e=>{ if(e.key==='Enter') $('conn-save').click(); });
$('conn-share').addEventListener('click',async()=>{
  if (!conn.sheetId) return;
  const u=new URL(location.href); u.hash='hoja='+conn.sheetId+(conn.gasUrl?'&respaldo='+encodeURIComponent(conn.gasUrl):'');
  toast(await copyText(u.toString()) ? 'Enlace copiado. Compártalo solo con el equipo.' : 'No se pudo copiar el enlace');
});
$('conn-forget').addEventListener('click',()=>{
  if (!confirm('¿Olvidar la conexión con la hoja en este navegador? La copia local de la base se mantiene hasta que la borre.')) return;
  conn.sheetId=''; conn.gasUrl=''; lsSet(CONFIG.CONN_KEY,{sheetId:'',gasUrl:''});
  renderConn(); refreshDB();
});
$('db-refresh').addEventListener('click',()=>{ refreshDB(true); refreshStaff(true); });
$('db-upload').addEventListener('click',()=>$('file-db').click());
$('file-db').addEventListener('change',async e=>{
  const f=e.target.files[0]; if(!f) return;
  try{
    const pairs=pairsFromRows(await fileToRows(f));
    if (!pairs.length) throw new Error('El archivo no tiene códigos. Revise que tenga las columnas “Codigo Profesional” y “Nombre”.');
    setDB(pairs,'Archivo '+f.name,new Date().toISOString());
    setPill('ok',`${pairs.length.toLocaleString('es-CR')} médicos`); showMsg('db-msg',null); showMsg('val-msg',null);
    toast('Base cargada desde el archivo');
  }catch(err){ showMsg('db-msg','err',esc(err.message)); }
  e.target.value='';
});
$('db-clear').addEventListener('click',()=>{
  if(!confirm('¿Borrar la copia local de la base y del personal interno? Se descargarán de nuevo desde Google Sheets.')) return;
  try{ localStorage.removeItem(CONFIG.DB_KEY); localStorage.removeItem(CONFIG.STAFF_KEY); }catch(e){}
  state.db=null; state.staff=null; renderDBInfo(); renderStaffInfo(); refreshDB(true); refreshStaff();
});
let dt; $('db-search').addEventListener('input',()=>{ clearTimeout(dt); dt=setTimeout(()=>{
  const q=$('db-search').value; const r=searchDB(q);
  $('db-results-wrap').hidden=!r.length;
  $('db-search-info').textContent = q.trim().length<2 ? 'Por ejemplo 7652, o rodriguez porras.' : (r.length ? `${r.length}${r.length>=100?' o más':''} resultados` : 'No hay médicos con ese código o nombre.');
  const qq=q.trim(), qt=tokens(qq), ql=qq.toLowerCase();
  const sr = state.staff && qq.length>=2 ? state.staff.list.filter(x=>(qt.length && qt.every(t=>x.tk.some(y=>y.startsWith(t)))) || (ql.length>=3 && x.correo.includes(ql))).slice(0,50) : [];
  $('staff-results-wrap').hidden=!sr.length; $('db-results-h').hidden=!(sr.length && r.length);
  $('staff-tbody').innerHTML = sr.map(x=>`<tr><td class="nm">${esc(x.nombre)}</td><td>${esc(x.correo)||'<span class="dash">—</span>'}</td></tr>`).join('');
  if (!r.length && sr.length) $('db-search-info').textContent='No es médico de la base, pero está en la lista de personal interno.';
  $('db-tbody').innerHTML = r.map(x=>`<tr><td class="num">${esc(x.codigo)}</td><td class="nm">${esc(titleCase(x.nombre))}</td><td><button class="tl" type="button" data-copy="${esc(x.codigo)}">Copiar código</button></td></tr>`).join('');
},200); });
$('db-tbody').addEventListener('click',async e=>{ const b=e.target.closest('[data-copy]'); if(b && await copyText(b.dataset.copy)) toast('Código '+b.dataset.copy+' copiado'); });

$('staff-upload').addEventListener('click',()=>$('file-staff').click());
$('file-staff').addEventListener('change',async e=>{
  const f=e.target.files[0]; if(!f) return;
  try{
    const pairs=staffFromRows(await fileToRows(f));
    if (!pairs || !pairs.length) throw new Error('El archivo debe tener las columnas “Nombre” y “Correo” (y no la de código profesional).');
    setStaff(pairs,'Archivo '+f.name,new Date().toISOString()); showMsg('db-msg',null);
    toast('Personal interno cargado: '+pairs.length+' personas');
  }catch(err){ showMsg('db-msg','err',esc(err.message)); }
  e.target.value='';
});

loadSettings();
$('set-evento').value = state.settings.evento || '';
const viaLink = loadConn();
renderConn();
loadDBCache();
loadStaffCache();
restoreWork();
refreshDB(!!viaLink);
refreshStaff();
if (viaLink) toast('Página conectada a la base de médicos');
window.addEventListener('hashchange',()=>{ if (loadConn()){ renderConn(); refreshDB(true); refreshStaff(); toast('Página conectada a la base de médicos'); } });
if ('serviceWorker' in navigator && location.protocol==='https:') navigator.serviceWorker.register('sw.js').catch(()=>{});
