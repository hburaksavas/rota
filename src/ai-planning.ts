import {allowedItemIds, type AiAccess} from "./ai-access";
import { calculatePlanningSchedule, planDate, planDay, planningCapacity, planningMembers, todayInPlan } from "./planning-schedule";

export function planReport(state: WorkspaceState, id: string, access:AiAccess = {}, schedule = calculatePlanningSchedule(state)) {
  const visible = allowedItemIds(state,access);
  const plan = state.projectPlans?.find(p => p.id === id);
  if (!plan) throw new Error("Plan bulunamadı.");

  const items = state.items.filter(i => !i.archived && i.planning?.planId === id && (!visible || visible.has(i.id))).map(item => {
    const dates = schedule.items.get(item.id);
    const finish = dates?.finish;
    const target = [plan.targetDate,item.targetDate].filter(Boolean).sort()[0];
    return {
      id:item.id, group:item.planning?.group, dependsOnIds:(item.dependsOnIds || []).filter(d => !visible || visible.has(d)),
      start:dates?.start, finish, phases:dates?.phases || [], conflicts:(dates?.conflicts || []).filter(d => !visible || visible.has(d)),
      issue:visible && dates?.issue ? "İş takvimlenemedi." : dates?.issue || (!finish && item.status !== "Tamamlandı" ? "Bitiş tarihi hesaplanamadı." : undefined),
      blocked:item.status === "Bloke", lateDays:finish && target ? Math.max(0,planDay(finish)-planDay(target)) : 0
    };
  });
  const risks = items.filter(i => i.issue || i.conflicts.length || i.lateDays || i.blocked);
  const finish = items.map(i => i.finish || "").sort().at(-1) || null;
  const unscheduled = items.filter(i => i.issue).length;
  const summary = {
    planId:id, targetDate:plan.targetDate, itemCount:items.length, unscheduled, riskCount:risks.length,
    finish:unscheduled ? null : finish,
    delayDays:!unscheduled && finish && plan.targetDate ? Math.max(0,planDay(finish)-planDay(plan.targetDate)) : null,
    scheduledMinutes:items.reduce((n,i) => n+i.phases.reduce((s,p) => s+p.minutes,0),0)
  };
  return {summary,items,risks};
}

export function capacityReport(state: WorkspaceState, query: AiAccess & {resource:string; recordId?:string; action?:string; from?:string; to?:string}, schedule = calculatePlanningSchedule(state)) {
  const start = planDay(query.from ?? todayInPlan());
  const end = query.to == null ? start + 29 : planDay(query.to);
  if (!Number.isFinite(start+end) || end < start || end-start >= 366) throw new Error("Geçerli bir tarih aralığı seç (1–366 gün).");
  const from = planDate(start), to = planDate(end);
  const calendar = state.planningCalendar || {};
  if (query.resource === "calendar") return {from,to,weekend:[6,7],defaultMinutes:480,
    exceptions:(calendar.exceptions || []).filter(e => e.startDate <= to && e.endDate >= from)
      .map(({startDate,endDate,memberId}) => ({startDate,endDate,memberId}))};
  const visible = allowedItemIds(state,query);
  const {bookings} = schedule;
  const members = planningMembers(state).filter(m => !query.recordId || m.id === query.recordId);
  if (query.recordId && !members.length) throw new Error("Üye bulunamadı.");
  const rows = members.map(({id}) => {
    const daily = [];
    let capacityMinutes = 0, allocatedMinutes = 0;
    const work = new Map<string,number>();
    for (let day=start;day<=end;day++) {
      const capacity = planningCapacity(calendar,id,day);
      let used = 0;
      for (const block of bookings.get(id+":"+day) || []) {
        const minutes = block.to-block.from;
        used += minutes;
        if (!visible || visible.has(block.itemId)) work.set(block.itemId,(work.get(block.itemId) || 0)+minutes);
      }
      capacityMinutes += capacity;
      allocatedMinutes += used;
      daily.push({date:planDate(day),capacityMinutes:capacity,allocatedMinutes:used,availableMinutes:capacity-used});
    }
    return {memberId:id,capacityMinutes,allocatedMinutes,availableMinutes:capacityMinutes-allocatedMinutes,
      nextAvailableDate:daily.find(d => d.availableMinutes>0)?.date ?? null,
      daily:query.action === "availability" ? daily : undefined,
      items:query.action === "workload" ? Array.from(work,([itemId,minutes]) => ({itemId,minutes})) : undefined};
  });
  return query.recordId ? {from,to,...rows[0]} : {from,to,members:rows};
}
