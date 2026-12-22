/* Lightweight OPS Alerts preview for Operations Control. */
(() => {
 'use strict';
 const $=id=>document.getElementById(id);
 const board=$('opsAlertsBoard'),preview=$('opsAlertsPreview');
 if(!board||!preview)return;
 const badge=$('opsAlertsCount'),link=$('opsAlertsLink');
 const token=localStorage.getItem('token');
 let seq=0,socket=null,timer=null,debounce=null;
 const el=(tag,value,cls)=>{
  const node=document.createElement(tag);node.textContent=String(value??'');
  if(cls)node.className=cls;return node;
 };
 async function refresh(){
  if(!token||localStorage.getItem('token')!==token)return;
  const date=$('date')?.value;
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date||''))return;
  const version=++seq;
  try{
   const response=await fetch('/api/ops-alerts?date='+encodeURIComponent(date),{
    headers:{Authorization:'Bearer '+token},cache:'no-store'
   });
   if(version!==seq)return;
   if(response.status===403){board.hidden=true;return;}
   const data=await response.json();
   if(!response.ok)throw Error(data.error||'OPS Alerts unavailable');
   board.hidden=false;
   badge.textContent=String(data.totals?.unacknowledged||0)+' to acknowledge';
   badge.className='tag '+(data.totals?.unacknowledged?'bad':'good');
   link.href='ops-alerts.html?date='+encodeURIComponent(date);
   preview.replaceChildren();
   const active=(data.alerts||[]).filter(a=>!a.acknowledgedAt).slice(0,6);
   if(!active.length){
    preview.append(el('span','No outstanding alerts requiring acknowledgement.','note'));
    return;
   }
   for(const a of active){
    const row=el('div',null,'ops-alert-preview-row');
    row.append(el('span',a.severity,'tag '+(a.severity==='HIGH'?'bad':a.severity==='MEDIUM'?'warn':'good')));
    const flight=el('a',a.flightLabel||'Flight');flight.href='dashboard.html?id='+encodeURIComponent(String(a.turnaroundId));
    row.append(flight,el('span',a.title,'ops-alert-title'));
    preview.append(row);
   }
   if((data.totals?.unacknowledged||0)>active.length)
    preview.append(el('p','More alerts available in the full list.','note'));
  }catch(error){
   if(version!==seq)return;
   preview.replaceChildren(el('span','Alerts temporarily unavailable: '+error.message,'note'));
  }
 }
 function schedule(){
  clearTimeout(debounce);debounce=setTimeout(()=>{if(!document.hidden)refresh();},400);
 }
 $('date')?.addEventListener('change',schedule);
 $('refresh')?.addEventListener('click',schedule);
 if(typeof io==='function'){
  socket=io();
  socket.on('connect',schedule);
  socket.on('opsAlertsUpdated',schedule);
 }
 timer=setInterval(()=>{if(!document.hidden)refresh();},30000);
 window.addEventListener('focus',schedule);
 window.addEventListener('pagehide',()=>{clearInterval(timer);clearTimeout(debounce);seq++;socket?.disconnect();});
 refresh();
})();
