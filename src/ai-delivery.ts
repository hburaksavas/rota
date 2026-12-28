import {calculatePlanningSchedule, planningMembers, planningCapacity, planDay, todayInPlan, planDate} from "./planning-schedule";
import type {AiAccess} from "./ai-access";
import type {AiCommand, AiHooks} from "./ai-records";

function requireValue(condition:unknown,message:string): asserts condition {
  if (!condition) throw new Error(message);
}

export function memberDirectory(state:WorkspaceState) {
  return planningMembers(state).map(member => {
    const team = state.teams.find(t => t.memberIds?.[member.name] === member.id);
    const profile = team?.profiles?.[member.id];
    return {...member,teamId:team?.id,role:profile?.role || "",seniority:profile?.seniority || "",
      skills:profile?.skills || [],domains:profile?.domains || [],phases:profile?.phases || []};
  });
}

export function recommendations(state:WorkspaceState, query:Record<string,string>, access:AiAccess) {
  const {phase,skills="",domains="",planId,role,seniority} = query;
  const plan = planId && state.projectPlans?.find(p => p.id === planId && (!access.productIds || access.productIds.includes(p.productId)));
  requireValue(!planId || plan,"Plan bulunamadı.");
  requireValue(["analysis","development","test"].includes(phase),"Geçerli bir phase seçin.");
  const minutes = Number(query.minutes || 60);
  requireValue(Number.isInteger(minutes) && minutes >= 15 && minutes <= 600000,"Geçersiz dakika.");
  const start = planDay(query.from ?? todayInPlan());
  const end = query.to === undefined ? start+29 : planDay(query.to);
  requireValue(Number.isFinite(start+end) && end >= start && end-start < 366,"Tarih aralığı 1–366 gün olmalı.");
  const {bookings} = calculatePlanningSchedule(state);
  const normalize = (s:string) => s.trim().toLowerCase();
  const matches = (requested:string,known:string[]) => [...new Set(requested.split(",").map(normalize).filter(Boolean))]
    .filter(t => known.some(k => normalize(k) === t));
  const rows = memberDirectory(state).filter(m => (!plan || plan.memberIds.includes(m.id)) &&
    (!m.phases.length || m.phases.includes(phase as PlanningPhase)) && (!role || normalize(role) === normalize(m.role)) &&
    (!seniority || normalize(seniority) === normalize(m.seniority))).map(m => {
    let availableMinutes = 0;
    let finish:string|null = null;
    for (let day=start;day<=end;day++) {
      if (plan && day < planDay(plan.startDate)) continue;
      const used = (bookings.get(m.id+":"+day) || []).reduce((n,b)=>n+b.to-b.from,0);
      availableMinutes += Math.max(0,planningCapacity(state.planningCalendar || {},m.id,day)-used);
      if (!finish && availableMinutes >= minutes) finish = planDate(day);
    }
    const matchedSkills = matches(skills,m.skills), matchedDomains = matches(domains,m.domains);
    return {memberId:m.id,name:m.name,phaseConfirmed:m.phases.length>0,matchedSkills,matchedDomains,availableMinutes,finish,
      matches:matchedSkills.length+matchedDomains.length};
  });
  return rows.sort((a,b) => Number(!!b.finish)-Number(!!a.finish) || b.matches-a.matches ||
    Number(b.phaseConfirmed)-Number(a.phaseConfirmed) || (a.finish || "").localeCompare(b.finish || "") || b.availableMinutes-a.availableMinutes);
}

function sprintProduct(state:WorkspaceState,s:Sprint) {
  const products = new Set(state.items.filter(i => i.sprintId === s.id).map(i => i.projectId));
  if (s.productId) products.add(s.productId);
  return products.size === 1 ? [...products][0] : undefined;
}

export function delivery(state:WorkspaceState, op:AiCommand, hooks:AiHooks, access:AiAccess, action?:string) {
  const {resource,recordId,changes:c} = op;
  const sprint = resource === "sprints";
  const allowed = (id?:string) => !access.productIds || (!!id && access.productIds.includes(id));
  const field = sprint ? "sprintId" : "releaseId";
  const scope = (id:string) => state.items.filter(i => !i.archived && i[field] === id && allowed(i.projectId));
  const getProduct = (r:ProductRelease) => r.projectId || state.projects.find(p=>p.name === r.project)?.id;
  const rows = () => sprint ? (state.sprints || []).filter(s => allowed(sprintProduct(state,s))).map(s => ({
    id:s.id,name:s.name,goal:s.goal,productId:sprintProduct(state,s),teamId:s.teamId,startDate:s.startDate,endDate:s.endDate,closed:!!s.closedAt,
    itemIds:scope(s.id).sort((a,b)=>(a.sprintOrder || 0)-(b.sprintOrder || 0)).map(i=>i.id)
  })) : (state.releases || []).filter(r => !r.archived && allowed(getProduct(r))).map(r => ({
    id:r.id,name:r.name,productId:getProduct(r),status:r.status,plannedDate:r.plannedDate,actualDate:r.actualDate,itemIds:scope(r.id).map(i=>i.id)
  }));
  const original = rows().find(r=>r.id === recordId);
  if (recordId && !original) return {status:404,data:{error:"Kayıt bulunamadı."}};
  if (!c) {
    if (!action || !original) return {status:200,data:original || rows()};
    const items = scope(original.id);
    const open = items.filter(i=>i.status !== "Tamamlandı").map(i=>i.id);
    const blocked = items.filter(i=>i.status === "Bloke").map(i=>i.id);
    const summary = {id:original.id,total:items.length,done:items.length-open.length,open,blocked};
    if (!sprint) return {status:200,data:{...summary,allItemsDone:items.length>0 && !open.length}};
    const current = state.sprints.find(s=>s.id === original.id)!;
    if (current.closedAt && current.closingSnapshot) {
      const snapshot = current.closingSnapshot;
      const ids = (entries:{id:string}[]) => entries.filter(e => !access.productIds ||
        state.items.some(i => i.id === e.id && allowed(i.projectId))).map(e=>e.id);
      const done = ids(snapshot.done), carry = ids(snapshot.carryover);
      return {status:200,data:{id:original.id,closedAt:current.closedAt,total:done.length+carry.length,
        done:done.length,open:carry,blocked:ids(snapshot.blocked)}};
    }
    const team = state.teams.find(t=>t.id === current.teamId);
    const start = planDay(current.startDate), end = planDay(current.endDate);
    requireValue(Number.isFinite(start+end) && end>=start && end-start<366,"Sprint tarihleri geçersiz.");
    const {bookings} = calculatePlanningSchedule(state);
    const members = (team?.members || []).map(name => team?.memberIds?.[name]).filter((id):id is string=>!!id);
    const capacity = members.map(memberId => {
      let capacityMinutes=0, allocatedMinutes=0, sprintMinutes=0;
      for (let day=start;day<=end;day++) {
        capacityMinutes += planningCapacity(state.planningCalendar || {},memberId,day);
        for (const b of bookings.get(memberId+":"+day) || []) {
          allocatedMinutes += b.to-b.from;
          if (original.itemIds.includes(b.itemId)) sprintMinutes += b.to-b.from;
        }
      }
      return {memberId,capacityMinutes,sprintMinutes,availableMinutes:capacityMinutes-allocatedMinutes};
    });
    return {status:200,data:{...summary,capacity}};
  }
  const id = recordId || (sprint ? "SPR-" : "REL-")+crypto.randomUUID().slice(0,12).toUpperCase();
  const productId = original ? original.productId : c.productId;
  const product = state.projects.find(p=>p.id === productId && !p.archived && allowed(p.id));
  requireValue(product,"Aktif tek bir ürüne bağlı kayıt gerekli.");
  const name = c.name === undefined ? original?.name : c.name;
  requireValue(typeof name === "string" && name.trim() && name.length<=120,"Ad gerekli (1–120 karakter).");
  const ids = c.itemIds === undefined ? original?.itemIds || [] : c.itemIds;
  requireValue(Array.isArray(ids) && new Set(ids).size === ids.length && (!sprint || ids.length),"Kapsam geçersiz. Sprint en az bir iş içermeli.");
  const selected = ids.map(itemId=>{
    const item = state.items.find(i=>i.id === itemId && !i.archived && i.projectId === product.id);
    requireValue(item,"Kapsamdaki iş bulunamadı veya başka ürüne ait.");
    requireValue(!item[field] || item[field] === id || (sprint && state.sprints.some(s=>s.id===item.sprintId && s.closedAt && item.status!=="Tamamlandı")),
      "İşi önce mevcut kapsamından çıkarın.");
    return item;
  });
  const now = new Date().toISOString();
  if (sprint) {
    const old = state.sprints?.find(s=>s.id===id);
    requireValue(!old?.closedAt,"Kapalı sprint değiştirilemez.");
    const teamId = c.teamId === undefined ? old?.teamId : c.teamId;
    requireValue(typeof teamId==="string" && state.teams.some(t=>t.id===teamId),"Geçerli takım gerekli.");
    const startDate = c.startDate === undefined ? old?.startDate : c.startDate;
    const endDate = c.endDate === undefined ? old?.endDate : c.endDate;
    requireValue(typeof startDate==="string" && typeof endDate==="string" && planDay(endDate)>=planDay(startDate) && planDay(endDate)-planDay(startDate)<366,"Sprint aralığı 1–366 gün olmalı.");
    const goal = c.goal === undefined ? old?.goal || "" : c.goal;
    requireValue(typeof goal==="string" && goal.length<=1000,"Sprint hedefi en çok 1000 karakter olabilir.");
    const entry:Sprint = {...old,id,productId:product.id,teamId,name:name.trim(),startDate,endDate,goal,createdAt:old?.createdAt || now};
    const snapshot = selected.map(({id,estimate})=>({id,estimate}));
    if (!old) { entry.initialScopeIds = ids; entry.initialScope = snapshot; }
    entry.lastScope = snapshot;
    if (c.closed !== undefined) {
      requireValue(old && c.closed === true,"Kapanış için mevcut sprintte closed true gönderin.");
      entry.closedAt = now;
      const records = selected.map(({id,title,status})=>({id,title,status}));
      entry.closingSnapshot = {done:records.filter(i=>i.status==="Tamamlandı"),carryover:records.filter(i=>i.status!=="Tamamlandı"),blocked:records.filter(i=>i.status==="Bloke")};
    }
    if (old) Object.assign(old,entry); else (state.sprints ||= []).unshift(entry);
  } else {
    const old = state.releases?.find(r=>r.id===id);
    const status = c.status === undefined ? old?.status || "Planlanıyor" : c.status;
    const plannedDate = c.plannedDate === undefined ? old?.plannedDate : c.plannedDate;
    const actualDate = c.actualDate === undefined ? old?.actualDate : c.actualDate;
    requireValue(["Planlanıyor","Hazırlanıyor","Yayına hazır","Yayınlandı","Ertelendi","İptal edildi"].some(x=>x===status),"Release durumu geçersiz.");
    requireValue(typeof plannedDate==="string" && Number.isFinite(planDay(plannedDate)),"Planlanan tarih gerekli.");
    requireValue(actualDate===undefined || (typeof actualDate==="string" && Number.isFinite(planDay(actualDate))),"Yayın tarihi geçersiz.");
    requireValue(status!=="Yayınlandı" || actualDate,"Gerçek yayın tarihi gerekli.");
    const entry:ProductRelease = {description:"",...old,id,project:product.name,projectId:product.id,name:name.trim(),plannedDate,actualDate,status:status as ReleaseStatus,updated:now};
    if (old && old.plannedDate!==plannedDate) {
      requireValue(typeof c.dateReason==="string" && c.dateReason.trim(),"Tarih değişikliği nedeni gerekli.");
      (entry.dateHistory ||= []).unshift({from:old.plannedDate,to:plannedDate,reason:c.dateReason,actor:"AI",at:now});
    }
    if (old) Object.assign(old,entry); else (state.releases ||= []).push(entry);
  }
  for (const item of new Set([...scope(id),...selected])) {
    const index = selected.indexOf(item);
    const next = index<0 ? undefined : id;
    if (item[field]===next && (!sprint || item.sprintOrder===index)) continue;
    item[field]=next;
    if (sprint) item.sprintOrder = index<0 ? undefined : index;
    item.updated="Az önce";
    hooks.changed(item,false,[field]);
  }
  return {status:recordId ? 200 : 201,data:rows().find(r=>r.id===id)!};
}
