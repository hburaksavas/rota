import {receiveSuggestion} from "./planning-center";
import {delivery, recommendations} from "./ai-delivery";
import {calculatePlanningSchedule, planningMembers, todayInPlan} from "./planning-schedule";
import {filterItems, type AiAccess} from "./ai-access";
import {aiRecords, type AiCommand} from "./ai-records";
import {capacityReport, planReport} from "./ai-planning";

type Command = AiAccess & {
  filters?:Record<string,string>;
  resource:string; recordId?:string; action?:string; key?:string; write?:boolean;
  changes?:Record<string,unknown>; operations?:(AiCommand & {ref?:string})[];
};
type Response = {status:number; data:unknown; committed?:boolean};
const missing = {status:404,data:{error:"Kayıt bulunamadı."}};
function collections(state:WorkspaceState) {
  return {items:state.items, sprints:state.sprints || [], releases:state.releases || [], tasks:state.tasks, projectPlans:state.projectPlans || []};
}

function resolveRefs(op:AiCommand, refs:Map<string,string>) {
  const resolve = (value:unknown) => {
    if (typeof value !== "string" || !value.startsWith("$")) return value;
    const id = refs.get(value.slice(1));
    if (!id) throw new Error("Önceki işlem referansı bulunamadı.");
    return id;
  };
  const changes = {...op.changes};
  if ("planId" in changes) changes.planId = resolve(changes.planId);
  if (Array.isArray(changes.itemIds)) changes.itemIds = changes.itemIds.map(resolve);
  if (Array.isArray(changes.dependsOnIds)) changes.dependsOnIds = changes.dependsOnIds.map(resolve);
  return {...op,recordId:resolve(op.recordId) as string | undefined,changes};
}

export function createAiService() {
  let undo: {id:string; before:ReturnType<typeof collections>; after:string} | undefined;
  function canUndo(state:WorkspaceState,id:string) {
    return !!undo && undo.id === id && undo.after === JSON.stringify(state);
  }
  function execute(state:WorkspaceState, cmd:Command, hooks:Parameters<typeof aiRecords>[2]):Response {
    const {resource,recordId,action,write,key} = cmd;
    if (resource === "health") return {status:200,data:{ready:true,version:1}};
    const allHistory = state.aiOperations || [];
    const allowed = (id?:string) => !cmd.productIds || (!!id && cmd.productIds.includes(id));
    const history = cmd.productIds ? allHistory.filter(h => h.records.length && h.records.every(r => allowed(r.productId))) : allHistory;
    if (resource === "tasks" && cmd.productIds) return missing;
    const duplicate = key && history.find(h => h.key === key);
    if (duplicate) return {status:409,data:{error:"İşlem daha önce kaydedildi.",operationId:duplicate.id}};
    if (key && allHistory.some(h => h.key === key)) return {status:409,data:{error:"Bu işlem anahtarı kullanıldı."}};
    if (resource === "operations" && !write) {
      const rows = history.map(({id,at,records,undoOf}) => ({id,at,records,undoOf,canUndo:canUndo(state,id)}));
      if (!recordId) return {status:200,data:rows};
      const row = rows.find(r => r.id === recordId);
      return row ? {status:200,data:row} : missing;
    }
    const operation:AiOperation = {id:crypto.randomUUID(),at:new Date().toISOString(),key,records:[]};
    if (resource === "operations" && action === "undo") {
      if (!undo || undo.id !== recordId || undo.after !== JSON.stringify(state))
        return {status:409,data:{error:"Kayıtlar değişti veya geri alma süresi doldu."}};
      const target = history.find(h => h.id === undo?.id);
      if (!target) return missing;
      operation.records = target.records;
      operation.undoOf = undo.id;
      Object.assign(state,undo.before);
      undo = undefined;
      state.aiOperations = [operation,...allHistory].slice(0,100);
      return {status:200,committed:true,data:{operationId:operation.id,undoOf:recordId}};
    }
    if (resource === "recommendations") return {status:200,data:recommendations(state,cmd.filters || {},cmd)};
    if ((resource === "sprints" || resource === "releases") && action) return delivery(state,{resource,recordId},hooks,cmd,action);
    if (resource === "context") {
      const {productId,planId,memberId} = cmd.filters || {};
      const members = planningMembers(state).filter(m => !memberId || m.id === memberId);
      const active = state.projects.filter(p => !p.archived && allowed(p.id) && (!productId || p.id === productId));
      const plans = (state.projectPlans || []).filter(p => active.some(a => a.id === p.productId) &&
        (!planId || p.id === planId) && (!memberId || p.memberIds.includes(memberId)));
      if ((planId && !plans.length) || (memberId && !members.length) || (productId && !active.length)) return missing;
      const products = active.filter(p => !planId || plans.some(plan => plan.productId === p.id)).map(({id,name}) => ({id,name}));
      const open = state.items.filter(i => !i.archived && i.status !== "Tamamlandı" && products.some(p => p.id === i.projectId) &&
        (!planId || i.planning?.planId === planId) && (!memberId || i.planning?.phases.some(p => p.memberId === memberId) ||
          hooks.assignments(i).some(a => a.memberId === memberId)));
      const schedule = calculatePlanningSchedule(state);
      const today = todayInPlan();
      const items = open.map(i => ({id:i.id,title:i.title,priority:i.priority,status:i.status,targetDate:i.targetDate,
        planId:i.planning?.planId,productId:i.projectId,finish:schedule.items.get(i.id)?.finish}))
        .sort((a,b) => (a.targetDate || "9999").localeCompare(b.targetDate || "9999"));
      const scopedDelivery = (kind:"sprints"|"releases") => {
        const rows = delivery(state,{resource:kind},hooks,cmd).data;
        if (!Array.isArray(rows)) return [];
        return rows.filter(row => (!productId && !planId || products.some(p => p.id===row.productId)) &&
          (!memberId && !planId || row.itemIds.some((id:string) => open.some(i => i.id===id))));
      };
      return {status:200,data:{today,products,members,openCount:items.length,items:items.slice(0,25),
        overdueCount:items.filter(i => i.targetDate && i.targetDate < today).length,
        blockedCount:items.filter(i => i.status === "Bloke").length,
        plans:plans.map(p => ({name:p.name,...planReport(state,p.id,cmd,schedule).summary})),
        sprints:scopedDelivery("sprints"),
        releases:scopedDelivery("releases"),
        capacity:capacityReport(state,{...cmd,recordId:memberId},schedule)}};
    }
    if (resource === "capacity" || resource === "calendar" || (resource === "members" && action))
      return {status:200,data:capacityReport(state,cmd)};
    if (resource === "plans" && action && !state.projectPlans?.some(p => p.id === recordId && allowed(p.productId))) return missing;
    if (resource === "plans" && action === "proposals") return receiveSuggestion(state,state.projectPlans!.find(p=>p.id===recordId)!,cmd.changes!);
    if (resource === "plans" && action && action !== "simulate") {
      const report = planReport(state,recordId!,cmd);
      return {status:200,data:action === "summary" ? report.summary : action === "risks" ? report.risks : report.items};
    }
    if (!cmd.operations && !write) {
      const response = aiRecords(state,cmd as AiCommand,hooks,cmd);
      if (resource === "items" && !recordId && cmd.filters && Array.isArray(response.data))
        return {status:200,data:filterItems(response.data as Parameters<typeof filterItems>[0],cmd.filters)};
      return response;
    }

    // Aynı kopyada doğrula. Bir adım başarısız olursa canlı kayıtlara hiç dokunma.
    const before = collections(state);
    const draft = {...state,...structuredClone(before)};
    const refs = new Map<string,string>();
    const results:Record<string,unknown>[] = [];
    const archive = resource === "items" && (action === "archive" || action === "restore");
    if (archive) {
      const item = draft.items.find(i => i.id === recordId && allowed(i.projectId));
      if (!item) return missing;
      const archived = action === "archive";
      if (Boolean(item.archived) === archived) return {status:409,data:{error:"İş zaten bu durumda."}};
      item.archived = archived;
      hooks.changed(item,false,["archived"]);
      operation.records.push({resource,productId:item.projectId,recordId:item.id,created:false,fields:["archived"]});
      results.push({id:item.id,archived});
    }
    const steps = archive ? [] : cmd.operations || [{resource:resource as AiCommand["resource"],recordId,changes:cmd.changes,ref:undefined}];
    for (const step of steps) {
      const op = resolveRefs(step,refs);
      if (step.ref && refs.has(step.ref)) throw new Error("İşlem referansı tekrarlı.");
      if (cmd.productIds && (op.resource === "tasks" || (!op.recordId && !allowed(op.changes.productId as string)))) return missing;
      const response = aiRecords(draft,op,hooks,cmd);
      if (response.status >= 400) return response;
      const row = response.data as {id:string;productId?:string};
      if (step.ref) refs.set(step.ref,row.id);
      results.push(row);
      operation.records.push({productId:row.productId,resource:op.resource,recordId:row.id,created:!op.recordId,fields:Object.keys(op.changes)});
    }
    if (action === "simulate") return {status:200,data:{before:planReport(state,recordId!,cmd),after:planReport(draft,recordId!,cmd)}};
    if (!write) return {status:200,data:{valid:true,results}};
    Object.assign(state,collections(draft));
    state.aiOperations = [operation,...allHistory].slice(0,100);
    undo = {id:operation.id,before,after:JSON.stringify(state)};
    return {status:cmd.operations || recordId ? 200 : 201,committed:true,
      data:{operationId:operation.id,...(cmd.operations ? {results} : results[0])}};
  }
  return {execute,canUndo,rememberSaved(state:WorkspaceState) {
    if (undo && state.aiOperations?.[0]?.id === undo.id) undo.after = JSON.stringify(state);
  }};
}
