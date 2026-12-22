(() => {
 'use strict';
 const $=id=>document.getElementById(id);
 const token=localStorage.getItem('token');
 if(!token){location.replace('login.html');return;}
 const clock=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/London',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
 const local=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/London',day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit'});
 let alerts=[],dateLoaded='',seq=0,socket=null,refreshTimer=null,clockTimer=null,debounce=null,busyIds=new Set();
 const el=(tag,text,cls)=>{
  const node=document.createElement(tag);
  if(text!==null&&text!==undefined)node.textContent=String(text);
  if(cls)node.className=cls;
  return node;
 };
 const t=value=>value&&Number.isFinite(Date.parse(value))?local.format(new Date(value)):'—';
 const showMessage=message=>{
  $('message').hidden=!message;$('message').textContent=message||'';
 };
 function render(){
  const priority=$('severity').value,ackFilter=$('ackFilter').value,q=$('search').value.trim().toLowerCase();
  const selected=alerts.filter(a=>
   (!priority||a.severity===priority)&&
   (ackFilter==='all'||(ackFilter==='ack'?!!a.acknowledgedAt:!a.acknowledgedAt))&&
   (!q||[a.flightLabel,a.code,a.title,a.message].join(' ').toLowerCase().includes(q))
  );
  const tbody=$('alertRows');tbody.replaceChildren();
  if(!selected.length){
   const tr=el('tr'),td=el('td',alerts.length?'No alerts match these filters.':'No active OPS alerts.','empty');
   td.colSpan=6;tr.append(td);tbody.append(tr);return;
  }
  const fragment=document.createDocumentFragment();
  for(const a of selected){
   const tr=el('tr');tr.className=a.acknowledgedAt?'acknowledged':'';
   const priorityCell=el('td');
   priorityCell.append(el('span',a.severity,'badge '+a.severity.toLowerCase()));tr.append(priorityCell);
   const flight=el('td'),flightLink=el('a',a.flightLabel||'Flight','flight');
   flightLink.href='dashboard.html?id='+encodeURIComponent(String(a.turnaroundId));
   flight.append(flightLink);tr.append(flight);
   tr.append(el('td',a.title,'issue'));
   tr.append(el('td',a.message,'details'));
   const acknowledgement=el('td');
   if(a.acknowledgedAt){
    acknowledgement.append(el('span','✓ '+(a.acknowledgedByName||'OPS'),'ack'));
    acknowledgement.append(el('span',t(a.acknowledgedAt),'sub'));
   }else acknowledgement.append(el('span','Awaiting acknowledgement','waiting'));
   tr.append(acknowledgement);
   const actions=el('td');
   if(!a.acknowledgedAt){
    const button=el('button','Acknowledge','ack-button');
    button.disabled=busyIds.has(String(a.id));
    button.onclick=()=>acknowledge(a,button);
    actions.append(button);
   }else actions.append(el('span','Seen','sub'));
   tr.append(actions);fragment.append(tr);
  }
  tbody.append(fragment);
 }
 function setCounts(totals){
  $('highCount').textContent=totals.high||0;
  $('mediumCount').textContent=totals.medium||0;
  $('infoCount').textContent=totals.info||0;
  $('openCount').textContent=totals.unacknowledged||0;
 }
 function joinRooms(){
  if(!socket?.connected)return;
  for(const id of new Set(alerts.map(a=>String(a.turnaroundId))))
   socket.emit('joinFlight',id);
 }
 async function refresh(){
  if(localStorage.getItem('token')!==token){showMessage('Session changed. Sign in again.');return;}
  const date=$('date').value,version=++seq;
  $('refresh').disabled=true;
  try{
   const response=await fetch('/api/ops-alerts?date='+encodeURIComponent(date),{
    headers:{Authorization:'Bearer '+token},cache:'no-store'
   });
   const body=await response.json();
   if(version!==seq)return;
   if(!response.ok)throw Error(body.error||'Unable to load alerts');
   alerts=Array.isArray(body.alerts)?body.alerts:[];
   dateLoaded=date;
   setCounts(body.totals||{});
   $('updated').textContent='Updated '+t(body.asOf);
   showMessage('');render();joinRooms();
  }catch(error){
   if(version!==seq)return;
   showMessage('OPS Alerts unavailable: '+error.message);
   if(dateLoaded!==date){alerts=[];setCounts({});render();}
  }finally{if(version===seq)$('refresh').disabled=false;}
 }
 async function acknowledge(alert,button){
  const id=String(alert.id);
  if(busyIds.has(id))return;
  busyIds.add(id);button.disabled=true;showMessage('');
  try{
   const response=await fetch('/api/ops-alerts/'+encodeURIComponent(id)+'/acknowledge',{
    method:'POST',headers:{Authorization:'Bearer '+token},cache:'no-store'
   });
   const result=await response.json();
   if(!response.ok)throw Error(result.error||'Unable to acknowledge');
   await refresh();
  }catch(error){showMessage(error.message);await refresh();}finally{busyIds.delete(id);}
 }
 function scheduleRefresh(){
  clearTimeout(debounce);
  debounce=setTimeout(()=>{if(!document.hidden)refresh();},450);
 }
 const params=new URLSearchParams(location.search),fromUrl=params.get('date');
 $('date').value=fromUrl&&/^\d{4}-\d{2}-\d{2}$/.test(fromUrl)?fromUrl:OperationalTime.operatingDate();
 $('date').addEventListener('change',refresh);
 $('refresh').addEventListener('click',refresh);
 for(const name of ['severity','ackFilter','search'])
  $(name).addEventListener(name==='search'?'input':'change',render);
 const updateClock=()=>{$('londonTime').textContent=clock.format(new Date());};
 updateClock();clockTimer=setInterval(updateClock,1000);
 if(typeof io==='function'){
  socket=io();
  socket.on('connect',()=>{$('liveStatus').textContent='● Live';joinRooms();refresh();});
  socket.on('disconnect',()=>{$('liveStatus').textContent='○ Offline · 30s refresh';});
  for(const name of ['opsAlertsUpdated','flightUpdated','assignmentsUpdated','lirUpdated','lirChecklistUpdated','groundStayUpdated'])
   socket.on(name,scheduleRefresh);
 }else $('liveStatus').textContent='30s refresh';
 refreshTimer=setInterval(()=>{if(!document.hidden)refresh();},30000);
 window.addEventListener('focus',scheduleRefresh);
 window.addEventListener('pagehide',()=>{clearInterval(refreshTimer);clearInterval(clockTimer);clearTimeout(debounce);seq++;socket?.disconnect();});
 window.addEventListener('pageshow',event=>{if(event.persisted)location.reload();});
 window.addEventListener('storage',event=>{
  if(event.key==='token'||event.key===null){
   if(localStorage.getItem('token')!==token){seq++;alerts=[];render();showMessage('Session changed. Reload and sign in.');socket?.disconnect();}
  }
 });
 refresh();
})();
