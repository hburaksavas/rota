import { planDay, planningMembers, planningPhases } from "./planning-schedule";

interface AiCommand {
  resource: "products" | "members" | "plans" | "items" | "tasks";
  recordId?: string;
  changes?: Record<string, unknown>;
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function updatePhases(old: WorkPlanningPhase[], patch: unknown, members: Set<string>) {
  check(object(patch) && Object.keys(patch).length && Object.keys(patch).every(key => planningPhases.some(p => p.kind === key)), "Geçersiz faz.");
  const phases: WorkPlanningPhase[] = [];
  for (const {kind, label} of planningPhases) {
    const previous = old.find(p => p.kind === kind);
    const delta = patch[kind];
    if (delta === undefined) {
      if (previous) phases.push(previous);
      continue;
    }
    check(!previous?.completedOn, label + " tamamlanmış.");
    check(object(delta) && Object.keys(delta).length && Object.keys(delta).every(k => k === "minutes" || k === "memberId"), label + " alanları geçersiz.");
    const {memberId, minutes} = {...previous, ...delta};
    check(memberId && members.has(memberId), label + " sorumlusu geçersiz.");
    check(minutes && Number.isInteger(minutes) && minutes >= 15 && minutes <= 600000, label + " eforu 15–600000 tam dakika olmalı.");
    phases.push({kind, memberId, minutes});
  }
  check(!phases.some((p,i) => p.completedOn && phases.slice(0,i).some(q => !q.completedOn)), "Tamamlanmış fazdan önce açık faz eklenemez.");
  return phases;
}

export function aiRecords(state: WorkspaceState, command: AiCommand, hooks: {
  assignments(item: WorkItem): WorkAssignment[];
  changed(item: WorkItem, created: boolean, fields: string[]): void;
}) {
  const {resource, recordId, changes} = command;
  const members = planningMembers(state);
  const ids = new Set(members.map(m => m.id));
  const products = state.projects.filter(p => !p.archived);
  const plans = state.projectPlans || [];
  const items = state.items.filter(i => !i.archived);
  function list() {
    switch (resource) {
      case "products": return products.map(({id,name}) => ({id,name}));
      case "members": return members;
      case "plans": return plans.map(({id,name,productId,startDate,targetDate,memberIds}) => ({id,name,productId,startDate,targetDate,memberIds}));
      case "tasks": return state.tasks.map(({id,title,due,done,owner}) => {
        const matches = members.filter(m => m.name === owner);
        return {id,title,due,done,ownerId: matches.length === 1 ? matches[0].id : undefined};
      });
      case "items": return items.map(item => ({
        id:item.id, title:item.title, type:item.type, status:item.status, priority:item.priority, productId:item.projectId,
        startDate:item.startDate, targetDate:item.targetDate, planId:item.planning?.planId,
        memberIds:hooks.assignments(item).map(a => a.memberId || state.teams.find(t => t.id === a.teamId)?.memberIds?.[a.member]).filter(Boolean),
        phases:Object.fromEntries((item.planning?.phases || []).map(({kind,memberId,minutes,completedOn}) => [kind,{memberId,minutes,completedOn}]))
      }));
    }
  }
  const rows = list();
  const original = rows.find(r => r.id === recordId);
  if (recordId && !original) return {status:404,data:{error:"Kayıt bulunamadı."}};
  if (!changes) return {status:200,data:original || rows};
  const id = recordId || ({plans:"PLAN",tasks:"TASK",items:"AI",products:"",members:""}[resource] + "-" + crypto.randomUUID().slice(0,12).toUpperCase());
  const product = products.find(p => p.id === changes.productId);
  if (!recordId && resource !== "tasks") check(product, "Aktif ürün bulunamadı.");
  for (const key of ["title","name"] as const) {
    const value = changes[key];
    if (value === undefined) continue;
    check(typeof value === "string" && value.trim().length && value.trim().length <= 120, "Ad veya başlık geçersiz.");
    changes[key] = value.trim();
  }
  for (const key of ["startDate","targetDate","due"]) {
    const value = changes[key];
    if (value !== undefined) check(typeof value === "string" && Number.isFinite(planDay(value)), "Tarih geçersiz.");
  }
  const next: Record<string,unknown> = {...original,...changes};
  if (typeof next.startDate === "string" && typeof next.targetDate === "string")
    check(next.startDate <= next.targetDate, "Başlangıç hedef tarihinden sonra olamaz.");
  const memberIds = changes.memberIds;
  if (memberIds !== undefined) check(Array.isArray(memberIds) && memberIds.every(m => ids.has(m)) && new Set(memberIds).size === memberIds.length, "Üye eksik veya tekrarlı.");
  if (resource === "plans") {
    const plan = plans.find(p => p.id === id);
    const draft: ProjectPlan = Object.assign({id,memberIds:[]},plan,changes);
    check(!plans.some(p => p.id !== id && p.productId === draft.productId && p.name.toLocaleLowerCase("tr") === draft.name.toLocaleLowerCase("tr")), "Plan adı kullanılıyor.");
    if (memberIds) check(!items.some(i => i.status !== "Tamamlandı" && i.planning?.planId === id &&
      i.planning.phases.some(p => !p.completedOn && ids.has(p.memberId) && !draft.memberIds.includes(p.memberId))), "Açık faz sorumlusu ekipten çıkarılamaz.");
    if (plan) Object.assign(plan,draft);
    else { plans.push(draft); state.projectPlans = plans; }
  } else if (resource === "tasks") {
    check(changes.done === undefined || typeof changes.done === "boolean", "done boolean olmalı.");
    const task = state.tasks.find(t => t.id === id);
    const {ownerId,...fields} = changes;
    const draft: PersonalTask = Object.assign({id,due:"Tarih belirlenmedi",done:false,linked:"",attachments:[]},task,fields,{updatedAt:new Date().toISOString()});
    if (ownerId !== undefined) {
      const member = members.find(m => m.id === ownerId);
      check(member && members.filter(m => m.name === member.name).length === 1, "Görev sorumlusu bulunamadı veya adı birden fazla üyede geçiyor.");
      draft.owner = member.name;
    }
    if (task) Object.assign(task,draft);
    else state.tasks.unshift(draft);
  } else if (resource === "items") {
    const item = items.find(i => i.id === id);
    const {memberIds,planId,phases,productId,...fields} = changes;
    check(fields.priority === undefined || ["Kritik","Yüksek","Orta","Düşük"].some(v => v === fields.priority), "Öncelik geçersiz.");
    const draft: WorkItem = Object.assign({id,projectId:productId,project:product?.name,type:"Task",status:"Yeni",priority:"Orta",area:"",description:"",acceptance:[],attachments:[],labels:[]},item,fields,{updated:"Az önce"});
    if (Array.isArray(memberIds)) draft.assignments = memberIds.map(memberId => {
      const member = members.find(m => m.id === memberId)!;
      const team = state.teams.find(t => t.memberIds?.[member.name] === memberId)!;
      return {teamId:team.id,member:member.name,memberId,scope:item?.assignments?.find(a => a.memberId === memberId)?.scope};
    });
    if (planId !== undefined || phases !== undefined) {
      const selected = planId === undefined ? item?.planning?.planId : planId;
      const plan = plans.find(p => p.id === selected && p.productId === draft.projectId);
      check(selected === undefined || plan, "Plan bulunamadı veya başka ürüne ait.");
      const old = item?.planning?.phases || [];
      const updated = phases === undefined ? old : updatePhases(old, phases, ids);
      check(!plan || updated.every(p => p.completedOn || plan.memberIds.includes(p.memberId)), "Faz sorumlusunu önce plan ekibine ekle.");
      draft.planning = {planId:plan?.id,group:plan?.id === item?.planning?.planId ? item?.planning?.group : undefined,phases:updated};
    }
    hooks.changed(draft,!item,Object.keys(changes));
    if (item) Object.assign(item,draft);
    else { state.items.unshift(draft); items.unshift(draft); }
  }
  return {status:recordId ? 200 : 201,data:list().find(r => r.id === id)!};
}
