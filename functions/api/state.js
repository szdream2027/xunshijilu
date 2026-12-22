// 巡视云端共享状态：分工认领 + 巡视进度小数据（不存照片）。KV绑定 PATROL_KV。
// 安全：请求头 x-team-code 须与环境变量 PATROL_TEAM_CODE 一致（队长在Cloudflare后台设置，页面里不写口令，
// 队员首次打开输入一次存本机）。成员/槽位/线路白名单校验，限大小，状态保留3天自动删。
//
// 2026-12-21 超时误报修复（预览版，未上线）：POST 不再整份覆盖，改为服务端合并，
// 防止某台手机拿旧快照上传把别人已认领/巡视中/已巡完冲掉：
// - progress 只单向推进：未开始 < 巡视中(ing) < 已巡完(done)，同级取点数多者，旧快照不能降级/删除；
// - claims/roster 带版本号 v/rosterV（毫秒时间戳），新版胜旧版；取消认领用 claimTomb 墓碑版本号，
//   旧快照里的旧认领不能复活；旧版页面（无版本号）上传时，缺失的认领/进度视为“没信息”不删除；
// - progress 带 claimV 绑定认领版本：换人/换线/取消后重新认领，旧进度不串到新认领上。
// 兼容现有 KV 数据：旧数据无 v/rosterV/claimTomb/claimV 时按 0 处理，照常读写。
const MEMBERS=["吴华吉","张永吉","唐晓君","曾宪安","刘凯","罗煜","郑子豪","黄天翔","阳建顺","郭锦城"];
const SHIFTS=["白班","中班","夜班"], LINES=["A","B","C"];
const TTL=3*24*3600;
function json(o,s){return new Response(JSON.stringify(o),{status:s||200,headers:{"content-type":"application/json;charset=utf-8","cache-control":"no-store"}});}
function keyOf(u){const d=u.searchParams.get("date")||"",s=u.searchParams.get("shift")||"";
  if(!/^\d{4}-\d{2}-\d{2}$/.test(d)||!SHIFTS.includes(s))return null;return "state:"+d+":"+s;}
function auth(req,env){return env.PATROL_TEAM_CODE&&req.headers.get("x-team-code")===env.PATROL_TEAM_CODE;}
function num(x){const n=Number(x);return isFinite(n)&&n>0?n:0;}
// 白名单清洗，只留合法字段（结构与旧版一致，另加版本号字段，旧页面会忽略多余字段）
function cleanState(st){
  st=st||{};
  const clean={roster:(st.roster||[]).filter(m=>MEMBERS.includes(m)).slice(0,4),
    rosterV:num(st.rosterV),claims:{},claimTomb:{},progress:{}};
  for(let i=0;i<6;i++){
    const c=(st.claims||{})[i];
    if(c&&MEMBERS.includes(c.member)&&LINES.includes(c.line))
      clean.claims[i]={member:c.member,line:c.line,v:num(c.v)};
    const t=num((st.claimTomb||{})[i]);
    if(t)clean.claimTomb[i]=t;
    const p=(st.progress||{})[i];
    if(p&&["ing","done"].includes(p.status))
      clean.progress[i]={status:p.status,at:num(p.at),count:num(p.count),v:num(p.v),claimV:num(p.claimV),late:num(p.late)}; // late=迟到分钟（晚于出发点10分钟才拍第一张时记录，状态仍巡视中/已巡完）
  }
  return clean;
}
const RANK={ing:1,done:2};
// 合并两份状态：a=云端现有，b=本次上传。规则见文件头注释。
function mergeState(a,b){
  a=cleanState(a);b=cleanState(b);
  const out={roster:[],rosterV:0,claims:{},claimTomb:{},progress:{},updated:Date.now()};
  // roster：版本号新者胜；无版本号时非空胜空（旧快照的空名单不冲掉已选名单），都非空则本次上传胜
  if(b.rosterV>a.rosterV){out.roster=b.roster;out.rosterV=b.rosterV;}
  else if(a.rosterV>b.rosterV){out.roster=a.roster;out.rosterV=a.rosterV;}
  else if(b.roster.length){out.roster=b.roster;out.rosterV=b.rosterV;}
  else{out.roster=a.roster;out.rosterV=a.rosterV;}
  for(let i=0;i<6;i++){
    const tomb=Math.max(a.claimTomb[i]||0,b.claimTomb[i]||0);
    if(tomb)out.claimTomb[i]=tomb;
    // claims：版本号新者胜；同版本（含旧版无版本号）本次上传有则用本次的，缺失不删云端的
    let claim=null;
    const ca=a.claims[i],cb=b.claims[i];
    if(ca&&cb)claim=(cb.v>=ca.v)?cb:ca;
    else claim=cb||ca||null;
    // 取消墓碑比认领新（或同版本）时认领作废，旧快照不能复活
    if(claim&&tomb&&tomb>=claim.v&&(tomb>0))claim=null;
    if(claim)out.claims[i]=claim;
    // progress：只单向推进，同级点数多者胜；与当前认领版本对不上的旧进度丢弃
    let p=null;
    for(const cand of [a.progress[i],b.progress[i]]){
      if(!cand)continue;
      if(!p||RANK[cand.status]>RANK[p.status]||
         (RANK[cand.status]===RANK[p.status]&&cand.count>p.count))p=cand;
    }
    if(p){
      if(!claim&&tomb)p=null;                       // 已取消认领，进度一并清掉
      else if(claim&&(p.claimV||claim.v)&&p.claimV!==claim.v)p=null; // 换人/换线/重认领，旧进度不串
    }
    if(p)out.progress[i]=p;
  }
  return out;
}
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
  const oldRaw=await env.PATROL_KV.get(k);
  let old=null;try{old=oldRaw?JSON.parse(oldRaw):null;}catch(e){}
  const merged=mergeState(old,st);
  await env.PATROL_KV.put(k,JSON.stringify(merged),{expirationTtl:TTL});
  // 回传合并结果，上传的手机立即采用，避免它本地旧快照下一轮又冲回来（旧页面忽略此字段）
  return json({ok:true,state:merged});
}
