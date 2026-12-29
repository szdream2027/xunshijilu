// 交接班记录：输队内口令读写，存 Cloudflare KV（PATROL_KV）。
// 记录键 handover:YYYY-MM-DD:班次（保留2年）；字典键 handover:dict（单位/接待人/出入证办理人/来访人姓名/来访事项/动火申请人/部门/负责人/执行人/安保消防队负责人自动储存，全队共用）。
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
  const i=SHIFTS.indexOf(shift);
  if(i>0)return{date:date,shift:SHIFTS[i-1]};
  const d=new Date(date+"T12:00:00Z");d.setUTCDate(d.getUTCDate()-1);
  return{date:d.toISOString().slice(0,10),shift:"夜班"};
}
function cleanRecord(r){
  r=r||{};
  const visitors=(Array.isArray(r.visitors)?r.visitors:[]).slice(0,50).map(v=>({
    unit:str(v&&v.unit,40),name:str(v&&v.name,40),matter:str(v&&v.matter,60),num:Math.min(200,Math.max(0,parseInt(v&&v.num)||0)),
    host:str(v&&v.host,40),inTime:str(v&&v.inTime,10),outTime:str(v&&v.outTime,10),
    carry:!!(v&&v.carry)
  })).filter(v=>v.unit||v.host);
  const passes=(Array.isArray(r.passes)?r.passes:[]).slice(0,50).map(p=>({
    unit:str(p&&p.unit,40),who:str(p&&p.who,40),
    count:Math.min(500,Math.max(0,parseInt(p&&p.count)||0)),
    cancelDate:validDate(p&&p.cancelDate)?p.cancelDate:""
  })).filter(p=>p.unit);
  const firePhotos=(Array.isArray(r.firePhotos)?r.firePhotos:(r.firePhoto?[r.firePhoto]:[]))
    .map(v=>str(v,400000)).filter(v=>v.startsWith("data:image/")).slice(0,10);
  return{
    duty:strArr(r.duty,6,20),nextDuty:strArr(r.nextDuty,6,20),
    visitors:visitors,patrol:str(r.patrolOverall||r.patrol,2000),patrolBoundary:str(r.patrolBoundary,2000),patrolOverall:str(r.patrolOverall||r.patrol,2000),patrolKeyWork:str(r.patrolKeyWork,2000),unfinished:str(r.unfinished,2000),
    fire:["无动火","一级动火","二级动火"].includes(r.fire)?r.fire:"无动火",
    fireNote:str(r.fireNote,500),fireTicket:str(r.fireTicket,60),fireApplicant:str(r.fireApplicant,40),fireDept:str(r.fireDept||r.fireUnit,100),fireLeader:str(r.fireLeader,40),fireExecutor:str(r.fireExecutor,40),firePlace:str(r.firePlace,200),fireDetail:str(r.fireDetail||[r.fireWork,r.fireEquip].filter(Boolean).join('，具体设备：'),1000),fireStart:str(r.fireStart,30),fireEnd:str(r.fireEnd,30),fireSecurityLead:str(r.fireSecurityLead||r.fireGuard,40),fireWork:str(r.fireDetail||r.fireWork,200),fireEquip:str(r.fireEquip,200),fireUnit:str(r.fireDept||r.fireUnit,100),fireGuard:str(r.fireSecurityLead||r.fireGuard,40),fireStatus:str(r.fireStatus,20),firePhotos:firePhotos,firePhoto:firePhotos[0]||'',keypoints:str(r.keypoints,8000),passes:passes,sigOut:str(r.sigOut,60000),sigIn:str(r.sigIn,60000),
    updated:Date.now()
  };
}
async function loadDict(env){
  try{const v=await env.PATROL_KV.get("handover:dict");if(v)return JSON.parse(v);}catch(e){}
  return{units:[],hosts:[],passNames:[],visitorNames:[],visitorMatters:[],fireApplicants:[],fireDepts:[],fireLeaders:[],fireExecutors:[],fireSecurityLeads:[]};
}
function mergeDict(dict,rec){
  const add=(arr,vals)=>{const s=new Set(arr||[]);vals.forEach(v=>{if(v)s.add(v);});return Array.from(s).slice(-300);};
  dict.units=add(dict.units,[].concat(rec.visitors.map(v=>v.unit),rec.passes.map(p=>p.unit)));
  dict.hosts=add(dict.hosts,rec.visitors.map(v=>v.host));
  dict.passNames=add(dict.passNames,rec.passes.map(p=>p.who));
  dict.visitorNames=add(dict.visitorNames,rec.visitors.map(v=>v.name));
  dict.visitorMatters=add(dict.visitorMatters,rec.visitors.map(v=>v.matter));
  dict.fireApplicants=add(dict.fireApplicants,[rec.fireApplicant]);
  dict.fireDepts=add(dict.fireDepts,[rec.fireDept]);
  dict.fireLeaders=add(dict.fireLeaders,[rec.fireLeader]);
  dict.fireExecutors=add(dict.fireExecutors,[rec.fireExecutor]);
  dict.fireSecurityLeads=add(dict.fireSecurityLeads,[rec.fireSecurityLead]);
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
  const body=await request.text();if(body.length>4500000)return json({error:"数据太大"},413);
  let data;try{data=JSON.parse(body);}catch(e){return json({error:"格式不对"},400);}
  const rec=cleanRecord(data);
  await env.PATROL_KV.put(keyOf(date,shift),JSON.stringify(rec),{expirationTtl:TTL});
  const dict=mergeDict(await loadDict(env),rec);
  await env.PATROL_KV.put("handover:dict",JSON.stringify(dict));
  return json({ok:true,record:rec,dict:dict});
}
