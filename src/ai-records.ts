import {delivery,memberDirectory} from "./ai-delivery";
import {allowedItemIds, type AiAccess} from "./ai-access";
import { todayInPlan, planDay, planningPhases } from "./planning-schedule";

export interface AiCommand {
  resource: "sprints" | "releases" | "products" | "members" | "plans" | "items" | "tasks";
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
    check(object(delta) && Object.keys(delta).length && Object.keys(delta).every(k => k === "minutes" || k === "memberId" || k === "completedOn"), label + " alanları geçersiz.");
    const {memberId, minutes} = {...previous, ...delta};
    check(memberId && members.has(memberId), label + " sorumlusu geçersiz.");
    check(minutes && Number.isInteger(minutes) && minutes >= 15 && minutes <= 600000, label + " eforu 15–600000 tam dakika olmalı.");
    const completedOn = delta.completedOn;
    if (completedOn !== undefined) {
      check(typeof completedOn === "string" && Number.isFinite(planDay(completedOn)) && completedOn <= todayInPlan() &&
        phases.every(p => p.completedOn && p.completedOn <= completedOn), "Geçersiz faz bitiş tarihi veya sırası.");
      phases.push({kind,memberId,minutes,completedOn});
    } else phases.push({kind,memberId,minutes});
  }
  check(!phases.some((p,i) => p.completedOn && phases.slice(0,i).some(q => !q.completedOn)), "Tamamlanmış fazdan önce açık faz eklenemez.");
  return phases;
}

export interface AiHooks {
  assignments(item: WorkItem): WorkAssignment[];
  status(item:WorkItem, status:WorkStatus, blocker?:Omit<WorkBlocker,"openedAt">):void;
  changed(item: WorkItem, created: boolean, fields: string[]): void;
}
export function aiRecords(state: WorkspaceState, command: AiCommand, hooks: AiHooks, access:AiAccess = {}) {
  if (command.resource === "sprints" || command.resource === "releases") return delivery(state,command,hooks,access);
  const {recordId,changes} = command;
  const resource = command.resource;
  const members = memberDirectory(state);
  const ids = new Set(members.map(m => m.id));
  const permitted = (id?:string) => !access.productIds || (!!id && access.productIds.includes(id));
  const visible = allowedItemIds(state,access);
  const products = state.projects.filter(p => !p.archived && permitted(p.id));
  const plans = state.projectPlans || [];
  const items = state.items.filter(i => !i.archived && permitted(i.projectId));
  function list() {
    switch (resource) {
      case "products": return products.map(({id,name}) => ({id,name}));
      case "members": return members;
      case "plans": return plans.filter(p => permitted(p.productId)).map(({id,name,productId,startDate,targetDate,memberIds}) => ({id,name,productId,startDate,targetDate,memberIds}));
      case "tasks": return (access.productIds ? [] : state.tasks).map(({id,title,due,done,owner}) => {
        const matches = members.filter(m => m.name === owner);
        return {id,title,due,done,ownerId: matches.length === 1 ? matches[0].id : undefined};
      });
      case "items": return items.map(item => ({
        id:item.id, sprintId:item.sprintId,releaseId:item.releaseId,title:item.title, type:item.type, status:item.status, priority:item.priority, productId:item.projectId,
        labels:item.labels,
        ...(access.itemDetails ? {description:item.description,acceptance:item.acceptance,
          blocker:item.status === "Bloke" && item.blocker ? {reason:item.blocker.reason,expectedAction:item.blocker.expectedAction,
            nextStep:item.blocker.nextStep,ownerId:members.find(m => m.name === item.blocker?.owner)?.id} : undefined} : {}),
        startDate:item.startDate, targetDate:item.targetDate, planId:item.planning?.planId,
        group:item.planning?.group, dependsOnIds:(item.dependsOnIds || []).filter(id => !visible || visible.has(id)),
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
    const {memberIds,planId,phases,productId,group,status,blocker,...fields} = changes;
    check(fields.type === undefined || ["Task","Bug","Story"].some(t => fields.type === t),"İş türü geçersiz.");
    check(fields.description === undefined || (typeof fields.description === "string" && fields.description.length <= 12000),"Açıklama geçersiz.");
    for (const key of ["acceptance","labels"]) {
      const values = fields[key];
      if (values === undefined) continue;
      check(Array.isArray(values) && values.length <= 100 && values.every(v => typeof v === "string" && v.trim() && v.length <= (key === "labels" ? 80 : 1000)), "Metin listesi geçersiz.");
      fields[key] = [...new Set(values.map(v => v.trim()))];
    }
    const statuses:WorkStatus[] = ["Yeni","Analiz ediliyor","Hazır","Devam ediyor","Bloke","Tamamlandı"];
    check(status === undefined || statuses.some(s => s === status),"Durum geçersiz.");
    let blocking:Omit<WorkBlocker,"openedAt"> | undefined;
    if (blocker !== undefined || status === "Bloke") {
      check(status === "Bloke" && object(blocker) && Object.keys(blocker).every(k => ["reason","nextStep","expectedAction","ownerId"].includes(k)), "Blokaj bilgilerini durumla birlikte gönder.");
      const owner = members.find(m => m.id === blocker.ownerId);
      const {reason,nextStep,expectedAction} = blocker;
      check(owner && typeof reason === "string" && reason.trim() && typeof nextStep === "string" && nextStep.trim() &&
        typeof expectedAction === "string" && expectedAction.trim(), "Blokaj nedeni, beklenen iş, sonraki adım ve takip sahibi gerekli.");
      blocking = {reason,nextStep,expectedAction,owner:owner.name};
    }
    check(fields.priority === undefined || ["Kritik","Yüksek","Orta","Düşük"].some(v => v === fields.priority), "Öncelik geçersiz.");
    const draft: WorkItem = Object.assign({id,projectId:productId,project:product?.name,type:"Task",status:"Yeni",priority:"Orta",area:"",description:"",acceptance:[],attachments:[],labels:[]},item,fields,{updated:"Az önce"});
    if (Array.isArray(memberIds)) draft.assignments = memberIds.map(memberId => {
      const member = members.find(m => m.id === memberId)!;
      const team = state.teams.find(t => t.memberIds?.[member.name] === memberId)!;
      return {teamId:team.id,member:member.name,memberId,scope:item?.assignments?.find(a => a.memberId === memberId)?.scope};
    });
    if (fields.dependsOnIds !== undefined) {
      const deps = fields.dependsOnIds;
      const byId = new Map(items.map(entry => [entry.id, entry]));
      check(Array.isArray(deps) && deps.every(d => byId.has(d)) && deps.length === new Set(deps).size, "Bağımlılık bulunamadı veya tekrarlı.");
      check(!visible || !item?.dependsOnIds?.some(d => !visible.has(d)), "Kapsam dışı bağımlılıklar değiştirilemez.");
      const queue = [...deps];
      const seen = new Set<string>();
      while (queue.length) {
        const dep = queue.pop();
        check(dep !== id, "İş bağımlılığı döngü oluşturuyor.");
        if (seen.has(dep)) continue;
        seen.add(dep);
        queue.push(...(byId.get(dep)?.dependsOnIds || []));
      }
    }
    if (planId !== undefined || phases !== undefined || group !== undefined) {
      const selected = planId === undefined ? item?.planning?.planId : planId ?? undefined;
      const plan = plans.find(p => p.id === selected && p.productId === draft.projectId);
      check(selected === undefined || plan, "Plan bulunamadı veya başka ürüne ait.");
      const old = item?.planning?.phases || [];
      const updated = phases === undefined ? old : updatePhases(old, phases, ids);
      check(!plan || updated.every(p => p.completedOn || plan.memberIds.includes(p.memberId)), "Faz sorumlusunu önce plan ekibine ekle.");
      if (group !== undefined) check(plan && typeof group === "string" && group.length <= 120, "İş paketi için plan ve en çok 120 karakterlik ad gerekli.");
      const previousGroup = plan?.id === item?.planning?.planId ? item?.planning?.group : undefined;
      draft.planning = {planId:plan?.id,group:typeof group === "string" ? group.trim() : previousGroup,phases:updated};
    }
    if (status !== undefined) hooks.status(draft,status as WorkStatus,blocking);
    hooks.changed(draft,!item,Object.keys(changes));
    if (item) Object.assign(item,draft);
    else { state.items.unshift(draft); items.unshift(draft); }
  }
  return {status:recordId ? 200 : 201,data:list().find(r => r.id === id)!};
}
