'use strict';
// Pure operational alert rules. All time comparisons use absolute timestamps;
// flightDay.context determines which London operating day owns a movement.
const MINUTE=60000;
const timeValue=value=>{
 const valueMs=value?Date.parse(value):NaN;
 return Number.isFinite(valueMs)?valueMs:null;
};
const inWindow=(now,target,lead,after)=>{
 const t=timeValue(target);
 return t!==null&&now>=t-lead*MINUTE&&now<=t+after*MINUTE;
};
// A stale record without a recorded final milestone must not generate
// indefinite operational reminders. A later explicitly updated ETD keeps
// an ongoing delayed departure relevant; the original STD alone does not.
const stillOperational=(now,scheduled,estimate,graceMinutes=90)=>{
 const baseline=timeValue(scheduled);
 const adjusted=timeValue(estimate);
 const latest=adjusted!==null&&baseline!==null?Math.max(baseline,adjusted):adjusted??baseline;
 return latest===null?false:now<=latest+graceMinutes*MINUTE;
};
const londonDate=now=>{
 const parts=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{
  timeZone:'Europe/London',year:'numeric',month:'2-digit',day:'2-digit'
 }).formatToParts(new Date(now)).map(p=>[p.type,p.value]));
 return parts.year+'-'+parts.month+'-'+parts.day;
};
const flightName=f=>f.isRecovery
 ? (f.departureFlight||'Recovery TBC')
 : [f.arrivalFlight,f.departureFlight].filter(Boolean).join(' / ')||f.flightNumberDisplay||'Flight';
const doneDeparture=f=>Boolean(f.departureStatus==='CANCELLED'||
 ['CANCELLED','GROUNDED','AOG_CLOSED','RECOVERY_COMPLETED','DEPARTED','AIRBORNE','COMPLETED','CLOSED'].includes(f.status)||
 f.departure?.atd||f.departure?.airborne||f.departure?.pushback||f.departureEventComplete);
const doneArrival=f=>Boolean(f.arrival?.onBlocks||f.arrival?.ata||
 f.departureEventComplete||f.departure?.pushback||f.departure?.atd||f.departure?.airborne||
 ['CANCELLED','GROUNDED','PUSHBACK','AOG_CLOSED','RECOVERY_COMPLETED','DEPARTED','AIRBORNE','COMPLETED','CLOSED'].includes(f.status));
const isBulk=row=>{
 const position=String(row.position||'').trim().toUpperCase();
 return row.uldType==='BULK'||position.startsWith('BULK')||
  (['51','52','53'].includes(position)&&Array.isArray(row.bulkItems)&&row.bulkItems.length>0);
};
function loadingProgress(checklist){
 if(!checklist?.published)return null;
 const rows=checklist.rows||[];
 if(!rows.length)return null;
 const done=rows.filter(row=>
  Boolean(row.confirmedAt)&&(!isBulk(row)||!(row.bulkItems||[]).some(item=>!item.confirmedAt))
 ).length;
 return {complete:done,total:rows.length};
}
function evaluateFlight(f,{now=Date.now(),assignments=[],lir=null,checklist=null}={}){
 const issues=[];
 const label=flightName(f),flightId=String(f._id||f.id||'');
 if(!flightId)return issues;
 const report=(code,severity,title,message)=>issues.push({
  turnaroundId:flightId,code,severity,title,message,flightLabel:label
 });
 const arrTime=f.arrival?.eta||f.arrival?.staAt;
 const depTime=f.departure?.etd||f.departure?.stdAt;
 const arrivalOpen=f.arrivalToday&&!doneArrival(f)&&
  stillOperational(now,f.arrival?.staAt,f.arrival?.eta,60);
 const departureOpen=f.departureToday&&!doneDeparture(f)&&
  (stillOperational(now,f.departure?.stdAt,f.departure?.etd,90)||
   (!f.departure?.stdAt&&f.isRecovery&&f.operatingDate&&f.operatingDate>=londonDate(now)));
 const hasAssigned=role=>assignments.some(a=>a.role===role&&a.userId&&a.userId.active!==false);
 const arrivalAction=arrivalOpen&&inWindow(now,arrTime,120,45);
 const departureAction=departureOpen&&inWindow(now,depTime,180,75);
 if(arrivalAction&&!hasAssigned('ARRIVAL_DISPATCH'))
  report('ARR_DISPATCH_UNASSIGNED','HIGH','Arrival dispatcher missing','No active Arrival Dispatcher is assigned to '+label+'.');
 if(departureAction&&!hasAssigned('DISPATCH'))
  report('DEP_DISPATCH_UNASSIGNED','HIGH','Departure dispatcher missing','No active Departure Dispatcher is assigned to '+label+'.');
 if(departureOpen&&f.isRecovery&&(!f.departureFlight||!f.departure?.stdAt))
  report('RECOVERY_TBC','MEDIUM','Recovery departure not confirmed',
   'Recovery flight number or STD is still TBC for '+label+'.');
 // Alert on significant recorded delays. Do not turn old historical flights
 // into permanent alerts when actual milestones were never entered.
 const sta=timeValue(f.arrival?.staAt),eta=timeValue(f.arrival?.eta);
 if(arrivalOpen&&sta!==null&&eta!==null&&eta-sta>=15*MINUTE&&
    now>=sta-24*60*MINUTE&&now<=eta+90*MINUTE)
  report('ARRIVAL_DELAY','INFO','Arrival delayed',
   'ETA is '+Math.round((eta-sta)/MINUTE)+' min after STA for '+label+'.');
 const std=timeValue(f.departure?.stdAt),etd=timeValue(f.departure?.etd);
 if(departureOpen&&std!==null&&etd!==null&&etd-std>=15*MINUTE&&
    now>=std-24*60*MINUTE&&now<=etd+90*MINUTE)
  report('DEPARTURE_DELAY','INFO','Departure delayed',
   'ETD is '+Math.round((etd-std)/MINUTE)+' min after STD for '+label+'.');
 // Departure-only ferry flights may not use the normal load-instruction flow.
 const requiresLir=departureOpen&&f.departure?.flightType!=='FERRY'&&
  inWindow(now,depTime,180,90)&&!!f.departure?.stdAt;
 if(requiresLir){
  if(!lir)
   report('LIR_MISSING','HIGH','LIR not uploaded','No LIR has been uploaded for '+label+'.');
  else if(!checklist?.published)
   report('LIR_NOT_PUBLISHED','MEDIUM','Loading checklist not published',
    'OPS has not published the reviewed Loading Checklist for '+label+'.');
 }
 const progress=loadingProgress(checklist);
 if(departureOpen&&progress&&progress.complete<progress.total&&
    inWindow(now,depTime,45,90))
  report('LOADING_INCOMPLETE','HIGH','Loading not complete',
   'RAMP confirmed '+progress.complete+' of '+progress.total+' positions for '+label+'.');
 // Forecast only with a known MGT and a confirmed ETA or actual on-blocks.
 // It is indicative when based on ETA (landing vs on-blocks may differ).
 const arrBasis=timeValue(f.arrival?.onBlocks||f.arrival?.eta);
 if(departureOpen&&std!==null&&arrBasis!==null&&Number.isInteger(f.mgt)&&f.mgt>0&&
    f.arrival?.staAt&&!f.isRecovery&&
    now>=std-24*60*MINUTE&&now<=std+90*MINUTE){
  const expected=arrBasis+f.mgt*MINUTE;
  if(expected-std>=15*MINUTE){
   const delay=Math.ceil((expected-std)/MINUTE);
   const source=f.arrival?.onBlocks?'on-blocks':'ETA (indicative)';
   report('TURNAROUND_RISK','HIGH','Turnaround at risk',
    'Earliest departure approximately '+delay+' min after STD based on '+source+' + '+f.mgt+' min MGT.');
  }
 }
 return issues;
}
function evaluateFlights(flights,{now=Date.now(),assignments=[],lirs=[],checklists=[]}={}){
 const byFlight=new Map();
 for(const a of assignments){
  const id=String(a.turnaroundId);
  if(!byFlight.has(id))byFlight.set(id,[]);
  byFlight.get(id).push(a);
 }
 const lirMap=new Map();
 for(const doc of [...lirs].sort((a,b)=>(b.revision||0)-(a.revision||0))){
  const id=String(doc.turnaroundId);
  if(!lirMap.has(id))lirMap.set(id,doc);
 }
 const checklistMap=new Map(checklists.map(c=>[String(c.turnaroundId),c]));
 return flights.flatMap(f=>evaluateFlight(f,{
  now,assignments:byFlight.get(String(f._id||f.id))||[],
  lir:lirMap.get(String(f._id||f.id))||null,
  checklist:checklistMap.get(String(f._id||f.id))||null
 }));
}
module.exports={evaluateFlight,evaluateFlights,loadingProgress};
