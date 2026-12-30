// 交接班记录：输队内口令读写，存 Cloudflare KV（PATROL_KV）。
// 记录键 handover:YYYY-MM-DD:班次（保留2年）；字典键 handover:dict（单位/接待人/出入证办理人/特种作业资格证种类/来访人姓名/来访事项/动火申请人/部门/负责人/执行人/安保消防队负责人自动储存，全队共用）。
// GET 返回本班记录（无则null）、字典、上一班未离厂来访（自动结转）、上一班工作重点模板。
const SHIFTS=["白班","中班","夜班"];
const TTL=2*365*24*3600;
function json(o,s){return new Response(JSON.stringify(o),{status:s||200,headers:{"content-type":"application/json;charset=utf-8","cache-control":"no-store"}});}
function auth(req,env){return env.PATROL_TEAM_CODE&&req.headers.get("x-team-code")===env.PATROL_TEAM_CODE;}
function str(x,n){return String(x==null?"":x).trim().slice(0,n||200);}
function strArr(x,n,len){return (Array.isArray(x)?x:[]).map(v=>str(v,len||40)).filter(Boolean).slice(0,n||200);}
function keyOf(date,shift){return "handover:"+date+":"+shift;}
function validDate(d){return /^\d{4}-\d{2}-\d{2}$/.test(d||"");}
function prevShift(date,shift){
  /* 实际顺序：夜班00-08→白班08-16→中班16-24→次日夜班 */
  if(shift==="白班")return{date:date,shift:"夜班"};
  if(shift==="中班")return{date:date,shift:"白班"};
  const d=new Date(date+"T12:00:00Z");d.setUTCDate(d.getUTCDate()-1);
  return{date:d.toISOString().slice(0,10),shift:"中班"};
}
function cleanRecord(r){
  r=r||{};
  const visitors=(Array.isArray(r.visitors)?r.visitors:[]).slice(0,50).map(v=>({
    unit:str(v&&v.unit,40),name:str(v&&v.name,40),matter:str(v&&v.matter,60),num:Math.min(200,Math.max(0,parseInt(v&&v.num)||0)),
    host:str(v&&v.host,40),inTime:str(v&&v.inTime,10),outTime:str(v&&v.outTime,10),
    carry:!!(v&&v.carry)
  })).filter(v=>v.unit||v.host);
  const passes=(Array.isArray(r.passes)?r.passes:[]).slice(0,50).map(p=>({
    unit:str(p&&p.unit,40),who:str(p&&p.who,40),reason:str(p&&p.reason,60),
    count:Math.min(500,Math.max(0,parseInt(p&&p.count)||0)),
    expireDate:validDate(p&&(p.expireDate||p.cancelDate))?(p.expireDate||p.cancelDate):"",
    cancelDate:validDate(p&&(p.expireDate||p.cancelDate))?(p.expireDate||p.cancelDate):"",
    certType:str(p&&p.certType,60)||"无",
    certExpireDate:(str(p&&p.certType,60)&&str(p&&p.certType,60)!=="无"&&validDate(p&&p.certExpireDate))?p.certExpireDate:"",
    passId:/^[A-Za-z0-9_-]{16,64}$/.test((p&&p.passId)||"")?p.passId:"",
    revoked:!!(p&&p.revoked)
  })).filter(p=>p.unit);
  const cleanPhotos=a=>(Array.isArray(a)?a:[]).map(v=>str(v,400000)).filter(v=>v.startsWith("data:image/")).slice(0,10);
  const cleanEntry=e=>{e=e||{};return{
    level:["一级动火","二级动火"].includes(e.level||e.fire)?(e.level||e.fire):"二级动火",
    note:str(e.note||e.fireNote,500),ticket:str(e.ticket||e.fireTicket,60),applicant:str(e.applicant||e.fireApplicant,40),
    dept:str(e.dept||e.fireDept||e.fireUnit,100),leader:str(e.leader||e.fireLeader,40),executor:str(e.executor||e.fireExecutor,40),
    place:str(e.place||e.firePlace,200),detail:str(e.detail||e.fireDetail||[e.fireWork,e.fireEquip].filter(Boolean).join('，具体设备：'),1000),
    start:str(e.start||e.fireStart,30),end:str(e.end||e.fireEnd,30),
    securityLead:str(e.securityLead||e.fireSecurityLead||e.fireGuard,40),
    status:str(e.status||e.fireStatus,20)||"动火进行中",
    photos:cleanPhotos(e.photos||e.firePhotos||(e.firePhoto?[e.firePhoto]:[]))};};
  let fireEntries=(Array.isArray(r.fireEntries)?r.fireEntries:[]).slice(0,50).map(cleanEntry)
    .filter(e=>e.ticket||e.applicant||e.dept||e.leader||e.executor||e.place||e.detail||e.start||e.end||e.securityLead||e.note||e.photos.length);
  if(!fireEntries.length&&r.fire&&r.fire!=="无动火")fireEntries=[cleanEntry(r)];
  const f0=fireEntries[0]||{level:"无动火",note:"",ticket:"",applicant:"",dept:"",leader:"",executor:"",place:"",detail:"",start:"",end:"",securityLead:"",status:"动火进行中",photos:[]};
  const firePhotos=f0.photos;
  return{
    duty:strArr(r.duty,6,20),nextDuty:strArr(r.nextDuty,6,20),
    visitors:visitors,patrol:str(r.patrolOverall||r.patrol,2000),patrolBoundary:str(r.patrolBoundary,2000),patrolOverall:str(r.patrolOverall||r.patrol,2000),patrolKeyWork:str(r.patrolKeyWork,2000),unfinished:str(r.unfinished,2000),
    fireEntries:fireEntries,
    fire:f0.level,fireNote:f0.note,fireTicket:f0.ticket,fireApplicant:f0.applicant,fireDept:f0.dept,fireLeader:f0.leader,fireExecutor:f0.executor,firePlace:f0.place,fireDetail:f0.detail,fireStart:f0.start,fireEnd:f0.end,fireSecurityLead:f0.securityLead,fireWork:str(f0.detail,200),fireEquip:str(r.fireEquip,200),fireUnit:f0.dept,fireGuard:f0.securityLead,fireStatus:f0.status,firePhotos:firePhotos,firePhoto:firePhotos[0]||'',keypoints:str(r.keypoints,8000),passes:passes,sigOut:str(r.sigOut,60000),sigIn:str(r.sigIn,60000),
    updated:Date.now()
  };
}
async function loadDict(env){
  try{const v=await env.PATROL_KV.get("handover:dict");if(v)return JSON.parse(v);}catch(e){}
  return{units:[],hosts:[],passNames:[],passReasons:[],certTypes:[],visitorNames:[],visitorMatters:[],fireApplicants:[],fireDepts:[],fireLeaders:[],fireExecutors:[],fireSecurityLeads:[]};
}
function mergeDict(dict,rec){
  const add=(arr,vals)=>{const s=new Set(arr||[]);vals.forEach(v=>{if(v)s.add(v);});return Array.from(s).slice(-300);};
  dict.units=add(dict.units,[].concat(rec.visitors.map(v=>v.unit),rec.passes.map(p=>p.unit)));
  dict.hosts=add(dict.hosts,rec.visitors.map(v=>v.host));
  dict.passNames=add(dict.passNames,rec.passes.map(p=>p.who));
  dict.passReasons=add(dict.passReasons||[],rec.passes.map(p=>p.reason));
  dict.certTypes=add(dict.certTypes,rec.passes.map(p=>p.certType).filter(t=>t&&t!=="无"));
  dict.visitorNames=add(dict.visitorNames,rec.visitors.map(v=>v.name));
  dict.visitorMatters=add(dict.visitorMatters,rec.visitors.map(v=>v.matter));
  const fe=rec.fireEntries||[];
  dict.fireApplicants=add(dict.fireApplicants,fe.map(e=>e.applicant));
  dict.fireDepts=add(dict.fireDepts,fe.map(e=>e.dept));
  dict.fireLeaders=add(dict.fireLeaders,fe.map(e=>e.leader));
  dict.fireExecutors=add(dict.fireExecutors,fe.map(e=>e.executor));
  dict.fireSecurityLeads=add(dict.fireSecurityLeads,fe.map(e=>e.securityLead));
  return dict;
}
export async function onRequestGet({request,env}){
  if(!env.PATROL_KV)return json({error:"存储未绑定"},503);
  if(!auth(request,env))return json({error:"口令不对"},401);
  const u=new URL(request.url),date=u.searchParams.get("date")||"",shift=u.searchParams.get("shift")||"";
  if(!validDate(date)||!SHIFTS.includes(shift))return json({error:"参数不对"},400);
  const raw=await env.PATROL_KV.get(keyOf(date,shift));
  const record=raw?JSON.parse(raw):null;
  const prev=prevShift(date,shift);
  const praw=await env.PATROL_KV.get(keyOf(prev.date,prev.shift));
  const prec=praw?JSON.parse(praw):null;
  const carry=prec?(prec.visitors||[]).filter(v=>!v.outTime).map(v=>Object.assign({},v,{carry:true})):[];
  return json({record:record,dict:await loadDict(env),carry:carry,
    prevKeypoints:prec?prec.keypoints||"":"",prevShift:prev});
}
export async function onRequestPost({request,env}){
  if(!env.PATROL_KV)return json({error:"存储未绑定"},503);
  if(!auth(request,env))return json({error:"口令不对"},401);
  const u=new URL(request.url),date=u.searchParams.get("date")||"",shift=u.searchParams.get("shift")||"";
  if(!validDate(date)||!SHIFTS.includes(shift))return json({error:"参数不对"},400);
  const body=await request.text();if(body.length>12000000)return json({error:"数据太大"},413);
  let data;try{data=JSON.parse(body);}catch(e){return json({error:"格式不对"},400);}
  const rec=cleanRecord(data);
  await env.PATROL_KV.put(keyOf(date,shift),JSON.stringify(rec),{expirationTtl:TTL});
  const dict=mergeDict(await loadDict(env),rec);
  await env.PATROL_KV.put("handover:dict",JSON.stringify(dict));
  return json({ok:true,record:rec,dict:dict});
}
