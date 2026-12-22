const test=require('node:test');
const assert=require('node:assert/strict');
const rules=require('../server/services/opsAlertRules');
const now=Date.parse('2026-12-22T12:00:00Z');
const flight=(overrides={})=>({
 _id:'test-flight',arrivalFlight:'TK1971',departureFlight:'TK1972',
 airline:'TK',status:'SCHEDULED',arrivalToday:true,departureToday:true,departureStatus:'SCHEDULED',
 mgt:75,
 arrival:{staAt:'2026-12-22T11:00:00Z',eta:'2026-12-22T11:45:00Z'},
 departure:{stdAt:'2026-12-22T12:30:00Z',etd:'2026-12-22T13:00:00Z',flightType:'PASSENGER'},
 ...overrides
});
const assignments=[
 {turnaroundId:'test-flight',role:'ARRIVAL_DISPATCH',userId:{name:'Arrival',active:true}},
 {turnaroundId:'test-flight',role:'DISPATCH',userId:{name:'Departure',active:true}}
];
const lir={turnaroundId:'test-flight',revision:1,status:'UPLOADED'};
const codes=items=>items.map(a=>a.code);
test('missing dispatchers and unpublished LIR are detected before departure',()=>{
 const issues=rules.evaluateFlights([flight()],{now,assignments:[],lirs:[lir],checklists:[]});
 assert.ok(codes(issues).includes('ARR_DISPATCH_UNASSIGNED'));
 assert.ok(codes(issues).includes('DEP_DISPATCH_UNASSIGNED'));
 assert.ok(codes(issues).includes('LIR_NOT_PUBLISHED'));
 assert.ok(!codes(issues).includes('LIR_MISSING'));
});
test('published checklist tracks each BULK item and flags incomplete loading',()=>{
 const checklist={turnaroundId:'test-flight',published:true,rows:[
  {position:'11L',confirmedAt:new Date('2026-12-22T11:55:00Z')},
  {position:'BULK 52',uldType:'BULK',confirmedAt:new Date('2026-12-22T11:58:00Z'),
   bulkItems:[{type:'CARGO',confirmedAt:new Date('2026-12-22T11:56:00Z')},
    {type:'MAIL',confirmedAt:null}]}
 ]};
 const partial=rules.evaluateFlights([flight()],{now,assignments,lirs:[lir],checklists:[checklist]});
 assert.ok(codes(partial).includes('LOADING_INCOMPLETE'));
 assert.ok(partial.find(a=>a.code==='LOADING_INCOMPLETE').message.includes('1 of 2'));
 assert.ok(!codes(partial).includes('LIR_NOT_PUBLISHED'));
 checklist.rows[1].bulkItems[1].confirmedAt=new Date('2026-12-22T12:00:00Z');
 const complete=rules.evaluateFlights([flight()],{now,assignments,lirs:[lir],checklists:[checklist]});
 assert.ok(!codes(complete).includes('LOADING_INCOMPLETE'));
});
test('delay and turnaround risk only use recorded ETA or actual on-blocks and known MGT',()=>{
 const alerts=rules.evaluateFlights([flight()],{now,assignments,lirs:[lir]});
 assert.ok(codes(alerts).includes('ARRIVAL_DELAY'));
 assert.ok(codes(alerts).includes('DEPARTURE_DELAY'));
 assert.ok(codes(alerts).includes('TURNAROUND_RISK'));
 const risk=alerts.find(a=>a.code==='TURNAROUND_RISK');
 assert.ok(risk.message.includes('30 min'));
 const noEstimate=rules.evaluateFlight(flight({mgt:undefined,arrival:{staAt:'2026-12-22T11:00:00Z'}}),{now,assignments,lir});
 assert.ok(!codes(noEstimate).includes('TURNAROUND_RISK'));
});
test('cancelled original departure has no dispatcher, loading or departure delay alerts',()=>{
 const cancelled=rules.evaluateFlight(flight({status:'GROUNDED',departureStatus:'CANCELLED',
  arrival:{staAt:'2026-12-22T11:00:00Z',onBlocks:new Date('2026-12-22T11:45:00Z')}}),{now});
 assert.equal(cancelled.length,0);
});
test('departure-only recovery can remain TBC without phantom arrival or missing LIR',()=>{
 const recovery=rules.evaluateFlight(flight({
  isRecovery:true,arrivalToday:false,departureToday:true,departureFlight:'',
  operatingDate:'2026-12-22',
  arrival:{},departure:{std:'',stdAt:null,flightType:'FERRY'},
  status:'RECOVERY_TBC'
 }),{now,assignments:[]});
 assert.deepEqual(codes(recovery),['RECOVERY_TBC']);
});
test('acknowledged alerts are conditions not automatic fixes: late or historical flights are not indefinitely active',()=>{
 const expired=rules.evaluateFlight(flight({
  arrival:{staAt:'2026-12-20T11:00:00Z',eta:'2026-12-20T11:45:00Z'},
  departure:{stdAt:'2026-12-20T12:30:00Z',etd:'2026-12-20T13:00:00Z',flightType:'PASSENGER'}
 }),{now});
 assert.equal(expired.length,0);
});

test('a flight whose STD is long past produces no stale missing-dispatch/LIR warnings',()=>{
 const finishedHoursAgo=flight({
  arrival:{staAt:'2026-12-22T06:00:00Z',eta:'2026-12-22T06:15:00Z'},
  departure:{stdAt:'2026-12-22T07:30:00Z',flightType:'PASSENGER'},
  status:'SCHEDULED'
 });
 const alerts=rules.evaluateFlight(finishedHoursAgo,{now,assignments:[]});
 assert.deepEqual(codes(alerts),[]);
});
test('departure events and completed statuses suppress obsolete operational alerts',()=>{
 for(const marker of [
  {departureEventComplete:true},
  {status:'COMPLETED'},
  {status:'CLOSED'},
  {departure:{stdAt:'2026-12-22T12:30:00Z',pushback:new Date('2026-12-22T11:59:00Z')}}
 ]){
  const issues=rules.evaluateFlight(flight(marker),{now,assignments:[]});
  assert.ok(!codes(issues).includes('DEP_DISPATCH_UNASSIGNED'));
  assert.ok(!codes(issues).includes('LIR_MISSING'));
  assert.ok(!codes(issues).includes('TURNAROUND_RISK'));
 }
});
test('past-date recovery with TBC flight number does not remain an active alert',()=>{
 const recovered=flight({
  isRecovery:true,arrivalToday:false,departureToday:true,departureFlight:'',
  operatingDate:'2026-12-20',arrival:{},
  departure:{stdAt:null,flightType:'FERRY'},status:'RECOVERY_TBC'
 });
 assert.deepEqual(codes(rules.evaluateFlight(recovered,{now})),[]);
});
test('updated ETD preserves active alerts when flight is genuinely still delayed',()=>{
 const ongoing=flight({
  arrivalToday:false,
  arrival:{},
  departure:{stdAt:'2026-12-22T07:30:00Z',etd:'2026-12-22T12:30:00Z',flightType:'PASSENGER'}
 });
 const issues=rules.evaluateFlight(ongoing,{now,assignments:[]});
 assert.ok(codes(issues).includes('DEP_DISPATCH_UNASSIGNED'));
});
