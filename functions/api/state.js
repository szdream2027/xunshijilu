// 巡视云端共享状态：分工认领 + 巡视进度小数据（不存照片）。KV绑定 PATROL_KV。
// 安全：请求头 x-team-code 须与环境变量 PATROL_TEAM_CODE 一致（队长在Cloudflare后台设置，页面里不写口令，
// 队员首次打开输入一次存本机）。成员/槽位/线路白名单校验，限大小，状态保留3天自动删。
const MEMBERS=["吴华吉","张永吉","唐晓君","曾宪安","刘凯","罗煜","郑子豪","黄天翔","阳建顺","郭锦城"];
const SHIFTS=["白班","中班","夜班"], LINES=["A","B","C"];
const TTL=3*24*3600;
function json(o,s){return new Response(JSON.stringify(o),{status:s||200,headers:{"content-type":"application/json;charset=utf-8","cache-control":"no-store"}});}
function keyOf(u){const d=u.searchParams.get("date")||"",s=u.searchParams.get("shift")||"";
  if(!/^\d{4}-\d{2}-\d{2}$/.test(d)||!SHIFTS.includes(s))return null;return "state:"+d+":"+s;}
function auth(req,env){return env.PATROL_TEAM_CODE&&req.headers.get("x-team-code")===env.PATROL_TEAM_CODE;}
export async function onRequestGet({request,env}){
  if(!env.PATROL_KV)return json({error:"存储未绑定"},503);
  if(!auth(request,env))return json({error:"口令不对"},401);
  const k=keyOf(new URL(request.url));if(!k)return json({error:"参数不对"},400);
  const v=await env.PATROL_KV.get(k);
  return json(v?JSON.parse(v):{roster:[],claims:{},progress:{}});
}
export async function onRequestPost({request,env}){
  if(!env.PATROL_KV)return json({error:"存储未绑定"},503);
  if(!auth(request,env))return json({error:"口令不对"},401);
  const k=keyOf(new URL(request.url));if(!k)return json({error:"参数不对"},400);
  const body=await request.text();if(body.length>20000)return json({error:"数据太大"},413);
  let st;try{st=JSON.parse(body);}catch(e){return json({error:"格式不对"},400);}
  // 白名单清洗，只留合法字段
  const clean={roster:(st.roster||[]).filter(m=>MEMBERS.includes(m)).slice(0,4),claims:{},progress:{},updated:Date.now()};
  for(let i=0;i<6;i++){const c=(st.claims||{})[i];
    if(c&&MEMBERS.includes(c.member)&&LINES.includes(c.line))clean.claims[i]={member:c.member,line:c.line};
    const p=(st.progress||{})[i];
    if(p&&["ing","done"].includes(p.status))clean.progress[i]={status:p.status,at:Number(p.at)||0,count:Number(p.count)||0};}
  await env.PATROL_KV.put(k,JSON.stringify(clean),{expirationTtl:TTL});
  return json({ok:true});
}
