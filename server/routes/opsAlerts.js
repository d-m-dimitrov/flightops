'use strict';
const express=require('express');
const mongoose=require('mongoose');
const Turnaround=require('../models/Turnaround');
const Assignment=require('../models/Assignment');
const Lir=require('../models/Lir');
const LirChecklist=require('../models/LirChecklist');
const Event=require('../models/Event');
const OpsAlert=require('../models/OpsAlert');
const flightDay=require('../services/flightDay');
const time=require('../../client/js/operationalTime');
const rules=require('../services/opsAlertRules');
const access=require('../services/departmentAccess');
const router=express.Router();
router.use(require('../middleware/requireUser'));

const canView=user=>access.superAdmin(user)||
 Boolean(user?.active&&user.department==='OPERATIONS'&&
 ['OPERATIONS_DM','TRAFFIC_COORDINATOR'].includes(user.position));
router.use((req,res,next)=>canView(req.user)?next():
 res.status(403).json({error:'OPS Alerts is available to Operations Control and Admin only'}));
const validDate=value=>{
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
 try{return time.addDays(value,0)===value;}catch{return false;}
};
const key=(id,code)=>String(id)+':'+code;
const present=record=>({
 id:record._id,turnaroundId:record.turnaroundId,day:record.day,code:record.code,
 severity:record.severity,title:record.title,message:record.message,flightLabel:record.flightLabel,
 openedAt:record.openedAt,acknowledgedAt:record.acknowledgedAt||null,
 acknowledgedByName:record.acknowledgedByName||''
});
function normaliseFlight(record,date){
 let flight=record;
 if(!flight.isRecovery&&(!flight.arrival?.staAt||!flight.departure?.stdAt)&&
   flight.operatingDate&&flight.arrival?.sta&&flight.departure?.std){
  try{
   const t=time.scheduleTimes(flight.operatingDate,flight.arrival.sta,flight.departure.std,
    flight.departureDayOffset,flight.timeDisambiguation);
   flight={...flight,
    arrival:{...flight.arrival,staAt:flight.arrival?.staAt||t.staAt},
    departure:{...flight.departure,stdAt:flight.departure?.stdAt||t.stdAt}};
  }catch{/* Missing or ambiguous local times are not silently inferred. */}
 }
 return {...flight,...flightDay.context(flight,date)};
}
router.get('/',async(req,res)=>{
 const date=req.query.date||time.operatingDate();
 if(!validDate(date))return res.status(400).json({error:'Select a valid London operating date'});
 const now=new Date();
 const fetched=await Turnaround.find(flightDay.query(date))
  .select('_id operatingDate airline arrivalFlight departureFlight flightNumberDisplay aircraft arrival departure departureDayOffset timeDisambiguation status departureStatus isRecovery mgt')
  .lean();
 const flights=fetched.map(f=>normaliseFlight(f,date)).filter(f=>f.arrivalToday||f.departureToday);
 const ids=flights.map(f=>f._id);
 const [assignments,lirs,checklists,previous,departureEvents]=await Promise.all([
  Assignment.find({turnaroundId:{$in:ids},role:{$in:['ARRIVAL_DISPATCH','DISPATCH']}})
   .select('turnaroundId role userId').populate('userId','name active').lean(),
  Lir.find({turnaroundId:{$in:ids}}).select('turnaroundId revision status').sort({revision:-1}).lean(),
  LirChecklist.find({turnaroundId:{$in:ids}}).select('turnaroundId published rows').lean(),
  OpsAlert.find({day:date}).lean(),
  Event.find({turnaroundId:{$in:ids},eventType:{$in:['PUSHBACK','AIRBORNE']}})
   .select('turnaroundId eventType').lean()
 ]);
 // Event log is authoritative if an older record missed the mirrored
 // departure status / actual timestamp update.
 const departedIds=new Set(departureEvents.map(e=>String(e.turnaroundId)));
 const operationalFlights=flights.map(f=>departedIds.has(String(f._id))
  ?{...f,departureEventComplete:true}:f);
 const issues=rules.evaluateFlights(operationalFlights,{now:now.getTime(),assignments,lirs,checklists});
 const previousByKey=new Map(previous.map(a=>[key(a.turnaroundId,a.code),a]));
 const triggered=new Set(issues.map(a=>key(a.turnaroundId,a.code)));
 const active=[];
 let changed=false;
 for(const issue of issues){
  const id=key(issue.turnaroundId,issue.code);
  const before=previousByKey.get(id);
  const attributes={severity:issue.severity,title:issue.title,message:issue.message,
   flightLabel:issue.flightLabel};
  let after=before;
  if(!before){
   try{
    const created=await OpsAlert.create({...issue,day:date,
     active:true,openedAt:now,acknowledgedAt:null,acknowledgedBy:null,acknowledgedByName:''});
    after=created.toObject();changed=true;
   }catch(error){
    if(error.code!==11000)throw error;
    after=await OpsAlert.findOne({turnaroundId:issue.turnaroundId,day:date,code:issue.code}).lean();
   }
  }
  if(after&&!after.active){
   const reopened=await OpsAlert.findOneAndUpdate({_id:after._id,active:false},{$set:{
    ...attributes,active:true,openedAt:now,resolvedAt:null,
    acknowledgedAt:null,acknowledgedBy:null,acknowledgedByName:''
   }},{new:true}).lean();
   after=reopened||await OpsAlert.findById(after._id).lean();
   if(reopened)changed=true;
  }else if(after&&Object.entries(attributes).some(([field,value])=>after[field]!==value)){
   await OpsAlert.updateOne({_id:after._id,active:true},{$set:attributes});
   after={...after,...attributes};changed=true;
  }
  if(after?.active)active.push(present(after));
 }
 const stale=previous.filter(alert=>alert.active&&!triggered.has(key(alert.turnaroundId,alert.code)));
 if(stale.length){
  const result=await OpsAlert.updateMany({_id:{$in:stale.map(x=>x._id)},active:true},
   {$set:{active:false,resolvedAt:now}});
  if(result.modifiedCount)changed=true;
 }
 if(changed)req.app.get('io')?.emit('opsAlertsUpdated');
 const weight={HIGH:0,MEDIUM:1,INFO:2};
 active.sort((a,b)=>(weight[a.severity]??3)-(weight[b.severity]??3)||
  Number(!!a.acknowledgedAt)-Number(!!b.acknowledgedAt)||
  String(a.flightLabel).localeCompare(String(b.flightLabel)));
 res.set('Cache-Control','no-store').json({date,asOf:now.toISOString(),alerts:active,
  totals:{all:active.length,high:active.filter(a=>a.severity==='HIGH').length,
   medium:active.filter(a=>a.severity==='MEDIUM').length,info:active.filter(a=>a.severity==='INFO').length,
   unacknowledged:active.filter(a=>!a.acknowledgedAt).length,
   acknowledged:active.filter(a=>a.acknowledgedAt).length}});
});
router.post('/:id/acknowledge',async(req,res)=>{
 const id=req.params.id;
 if(!mongoose.isObjectIdOrHexString(id))return res.status(400).json({error:'Invalid alert ID'});
 const alert=await OpsAlert.findOneAndUpdate({_id:id,active:true,acknowledgedAt:null},
  {$set:{acknowledgedAt:new Date(),acknowledgedBy:req.user._id,acknowledgedByName:req.user.name||'OPS'}},
  {new:true,runValidators:true});
 if(!alert)return res.status(409).json({error:'Alert already acknowledged or no longer active. Refresh the list.'});
 req.app.get('io')?.emit('opsAlertsUpdated');
 res.json({alert:present(alert)});
});
module.exports=router;
