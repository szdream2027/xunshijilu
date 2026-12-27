// 加班与考勤：加班由队长口令填写，考勤按交接班记录每班8小时自动汇总。
// 队长口令首次由队长在页面设定，云端只存哈希；队员只有队内口令，不能填加班。
const MEMBERS=["吴华吉","张永吉","唐晓君","曾宪安","刘凯","罗煜","郑子豪","黄天翔","阳建顺","郭锦城"];
function json(o,s){return new Response(JSON.stringify(o),{status:s||200,headers:{"content-type":"application/json;charset=utf-8","cache-control":"no-store"}});}
function teamAuth(req,env){return env.PATROL_TEAM_CODE&&req.headers.get("x-team-code")===env.PATROL_TEAM_CODE;}
async function hash(t){const b=await crypto.subtle.digest("SHA-256",new TextEncoder().encode("captain:"+t));return Array.from(new Uint8Array(b)).map(x=>x.toString(16).padStart(2,"0")).join("");}
async function captainOk(req,env){const saved=await env.PATROL_KV.get("captain:code");if(!saved)return false;const c=req.headers.get("x-captain-code")||"";return c&&await hash(c)===saved;}
function str(x,n){return String(x==null?"":x).trim().slice(0,n||200);}
async function loadEntries(env){try{const v=await env.PATROL_KV.get("overtime:entries");if(v)return JSON.parse(v);}catch(e){}return[];}
async function attendance(env,month){
  const counts={};MEMBERS.forEach(m=>counts[m]=0);
  let cursor;
  do{
    const page=await env.PATROL_KV.list({prefix:"handover:"+month+"-",cursor:cursor});
    for(const k of page.keys){
      if(k.name==="handover:dict")continue;
      const raw=await env.PATROL_KV.get(k.name);if(!raw)continue;
      try{const rec=JSON.parse(raw);(rec.duty||[]).forEach(n=>{if(n in counts)counts[n]++;});}catch(e){}
    }
    cursor=page.list_complete?undefined:page.cursor;
  }while(cursor);
  return counts;
}
export async function onRequestGet({request,env}){
  if(!env.PATROL_KV)return json({error:"存储未绑定"},503);
  if(!teamAuth(request,env))return json({error:"口令不对"},401);
  const u=new URL(request.url),month=u.searchParams.get("month")||"";
  if(!/^\d{4}-\d{2}$/.test(month))return json({error:"月份不对"},400);
  const entries=(await loadEntries(env)).filter(e=>String(e.date).startsWith(month));
  const shifts=await attendance(env,month);
  const captainSet=!!await env.PATROL_KV.get("captain:code");
  return json({entries:entries,shifts:shifts,captainSet:captainSet,members:MEMBERS});
}
export async function onRequestPost({request,env}){
  if(!env.PATROL_KV)return json({error:"存储未绑定"},503);
  const body=await request.text();if(body.length>20000)return json({error:"数据太大"},413);
  let data;try{data=JSON.parse(body);}catch(e){return json({error:"格式不对"},400);}
  if(data.action==="setcode"){
    const saved=await env.PATROL_KV.get("captain:code");
    if(saved){if(!await captainOk(request,env))return json({error:"原队长口令不对"},401);}
    else if(!teamAuth(request,env))return json({error:"口令不对"},401);
    const code=str(data.code,50);
    if(code.length<4)return json({error:"队长口令至少4位"},400);
    await env.PATROL_KV.put("captain:code",await hash(code));
    return json({ok:true});
  }
  if(data.action==="verify"){
    const set=!!await env.PATROL_KV.get("captain:code");
    if(!set)return json({ok:false,needSet:true});
    if(!await captainOk(request,env))return json({error:"队长口令不对"},401);
    return json({ok:true});
  }
  if(!await captainOk(request,env))return json({error:"队长口令不对，队员不可填写"},401);
  let entries=await loadEntries(env);
  if(data.action==="add"){
    const name=str(data.name,20),date=str(data.date,10),item=str(data.item,200);
    const hours=Math.min(24,Math.max(0,parseFloat(data.hours)||0));
    if(!MEMBERS.includes(name)||!/^\d{4}-\d{2}-\d{2}$/.test(date)||!item||!hours)return json({error:"队员、日期、事项、时长都要填"},400);
    entries.push({id:Date.now().toString(36)+Math.random().toString(36).slice(2,7),name:name,date:date,item:item,hours:hours});
  }else if(data.action==="delete"){
    entries=entries.filter(e=>e.id!==data.id);
  }else return json({error:"操作不对"},400);
  entries=entries.slice(-2000);
  await env.PATROL_KV.put("overtime:entries",JSON.stringify(entries));
  return json({ok:true,entries:entries});
}
