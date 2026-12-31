import {planReport} from "./ai-planning";
import {memberDirectory} from "./ai-delivery";
import {calculatePlanningSchedule,planningPhases,planDay,todayInPlan} from "./planning-schedule";

export type Suggestion = {itemId:string; phase:PlanningPhase; memberId:string; minutes:number; reason:string};
type Offer = Suggestion & {id:string; planId:string; baseline:string};
const inbox:Offer[] = [];
type Schedule = ReturnType<typeof calculatePlanningSchedule>;
const currentPhase = (item:WorkItem, kind:PlanningPhase) => item.planning?.phases.find(p => p.kind === kind && !p.completedOn);
const fingerprint = (item:WorkItem) => JSON.stringify([item.status,item.planning,item.dependsOnIds,item.priority,item.startDate,item.targetDate]);
const day = (value?:string|null) => value ? value.split("-").reverse().join(".") : "—";
const hours = (n:number) => (n/60).toLocaleString("tr-TR",{maximumFractionDigits:2}) + " sa";

export function receiveSuggestion(state:WorkspaceState, plan:ProjectPlan, body:Record<string,unknown>) {
  const item = state.items.find(i => i.id===body.itemId && !i.archived && i.planning?.planId===plan.id && i.projectId===plan.productId);
  const phase = item && currentPhase(item,body.phase as PlanningPhase);
  if (!item || !phase || item.status==="Tamamlandı") throw Error("Bu planda açık bir faz seçin.");
  const {memberId,reason} = body;
  const minutes = body.minutes === undefined ? phase.minutes : body.minutes;
  if (typeof memberId!=="string" || !plan.memberIds.includes(memberId) || !memberDirectory(state).some(m=>m.id===memberId)) throw Error("Plan ekibinden bir üye seçin.");
  if (typeof minutes!=="number" || !Number.isInteger(minutes) || minutes<15 || minutes>600000 ||
      typeof reason!=="string" || !reason.trim() || reason.length>400) throw Error("Geçerli efor ve gerekçe gerekli.");
  if (memberId===phase.memberId && minutes===phase.minutes) throw Error("Öneri mevcut fazı değiştirmiyor.");
  const offer = {id:crypto.randomUUID(),planId:plan.id,itemId:item.id,phase:phase.kind,memberId,minutes,reason:reason.trim(),baseline:fingerprint(item)};
  inbox.unshift(offer);
  if (inbox.length>30) inbox.pop();
  return {status:200,data:{id:offer.id,applied:false}};
}

export function createPlanningCenter(esc:(s:string)=>string) {
  let selected = "";
  let planKey = "";
  let lastState = "";
  let choices: (Suggestion & {offerId?:string})[] = [];
  function remove(id:string) {
    const index = inbox.findIndex(o=>o.id===id);
    if (index>=0) inbox.splice(index,1);
  }
  function view(state:WorkspaceState,plan:ProjectPlan,schedule:Schedule) {
    if (planKey!==plan.id) {selected=""; planKey=plan.id;}
    lastState=JSON.stringify(state);
    const report=planReport(state,plan.id,{},schedule);
    const members=memberDirectory(state).filter(m=>plan.memberIds.includes(m.id));
    const name=(id:string)=>esc(members.find(m=>m.id===id)?.name || "Üye bulunamadı");
    const items=state.items.filter(i=>!i.archived && i.planning?.planId===plan.id && i.projectId===plan.productId);
    const riskIds=new Set(report.risks.map(r=>r.id));
    const open=items.filter(i=>i.status!=="Tamamlandı").sort((a,b)=>Number(riskIds.has(b.id))-Number(riskIds.has(a.id)));
    const phases=open.flatMap(item=>item.planning!.phases.filter(p=>!p.completedOn).map(p=>({item,p,key:item.id+"/"+p.kind})));
    const label=(kind:PlanningPhase)=>planningPhases.find(p=>p.kind===kind)!.label;
    const offers=inbox.filter(o=>o.planId===plan.id && members.some(m=>m.id===o.memberId) && items.some(i=>i.id===o.itemId && fingerprint(i)===o.baseline));
    const active=phases.find(f=>f.key===selected) || phases.find(f=>offers.some(o=>o.itemId===f.item.id && o.phase===f.p.kind)) || phases[0];
    const risks=report.risks.map(r=>{
      const item=items.find(i=>i.id===r.id)!;
      const issues=[r.issue,r.blocked && "Bloke",r.lateDays && r.lateDays+" gün gecikme",r.conflicts.length && "Kapasite çakışması · "+r.conflicts.join(", ")].filter(Boolean);
      return `<article><strong>${esc(item.id)} · ${esc(item.title)}</strong><p>${esc(issues.join(" · "))}</p>
        <button type="button" class="text-button" data-planner-action="edit-work" data-planner-id="${esc(item.id)}">Planlamayı düzenle</button></article>`;
    }).join("");
    choices=[];
    let content = '<p>Açık faz yok. İş envanterinden sorumlu ve efor ekleyebilirsin.</p>';
    if (active) {
      const {item,p}=active;
      const incoming=offers.filter(o=>o.itemId===item.id && o.phase===p.kind).map(o=>({...o,offerId:o.id}));
      const local=members.filter(m=>m.id!==p.memberId && (!m.phases.length || m.phases.includes(p.kind)) &&
        !incoming.some(o=>o.memberId===m.id && o.minutes===p.minutes)).map(m=>({
          itemId:item.id,phase:p.kind,memberId:m.id,minutes:p.minutes,
          reason:m.phases.length ? label(p.kind)+" yetkinliği kayıtlı." : "Faz yetkinliği belirtilmemiş. Atamadan önce uygunluğu kontrol et."
        }));
      choices=[...incoming,...local];
      const before=report.summary;
      const comparisons=choices.map((choice,index)=>{
        const phases=item.planning!.phases.map(phase=>phase.kind===p.kind ? {...phase,memberId:choice.memberId,minutes:choice.minutes} : phase);
        const draft={...state,items:state.items.map(i=>i===item ? {...i,planning:{...item.planning,phases}} : i)};
        const next=calculatePlanningSchedule(draft);
        const after=planReport(draft,plan.id,{},next).summary;
        const delta=before.finish && after.finish ? planDay(after.finish)-planDay(before.finish) : null;
        const affected=state.items.filter(i=>!i.archived && i.planning?.planId!==plan.id &&
          schedule.items.get(i.id)?.finish!==next.items.get(i.id)?.finish);
        const changes=affected.map(i=>i.id+" · "+day(schedule.items.get(i.id)?.finish)+" → "+day(next.items.get(i.id)?.finish));
        const note=delta===null ? "Bitiş belirsiz" : delta===0 ? "Aynı bitiş" : Math.abs(delta)+(delta<0?" gün erken":" gün geç");
        return {choice,index,after,changes,note,finish:next.items.get(item.id)?.finish};
      }).sort((a,b)=>Number(!!b.choice.offerId)-Number(!!a.choice.offerId) || a.after.unscheduled-b.after.unscheduled ||
        (a.after.finish || "9999").localeCompare(b.after.finish || "9999") || a.after.riskCount-b.after.riskCount);
      const stats=(finish:string|null,workFinish:string|undefined,risks:number,minutes:number)=>`<span>${hours(minutes)}</span><span>${day(workFinish)}</span><span>${day(finish)}</span><span>${risks}</span>`;
      content=`<label class="field-label">Karşılaştırılacak iş ve faz<select class="field-input" data-scenario-phase>${phases.map(f=>{
        const count=offers.filter(o=>o.itemId===f.item.id && o.phase===f.p.kind).length;
        return `<option value="${esc(f.key)}" ${f===active?"selected":""}>${esc(f.item.id+" · "+f.item.title)} / ${label(f.p.kind)}${count?" · "+count+" AI önerisi":""}</option>`;
      }).join("")}</select></label>
      <div class="scenario-row scenario-head"><span>Sorumlu</span><span>Faz eforu</span><span>İş bitişi</span><span>Proje bitişi</span><span>Riskli iş</span></div>
      <div class="scenario-row scenario-current"><strong>${name(p.memberId)}<small>Mevcut plan</small></strong>${stats(before.finish,schedule.items.get(item.id)?.finish,before.riskCount,p.minutes)}</div>
      ${comparisons.map(({choice,index,after,changes,note,finish})=>`<article class="scenario-option"><div class="scenario-row"><strong>${name(choice.memberId)}<small>${choice.offerId?"AI önerisi":"Rota hesabı"}</small></strong>${stats(after.finish,finish,after.riskCount,choice.minutes)}</div>
      <p>${esc(choice.reason)}</p>
      ${changes.length?`<details><summary>Proje dışında bitişi değişen ${changes.length} iş</summary>${changes.map(t=>"<p>"+esc(t)+"</p>").join("")}</details>`:""}
      <footer><strong>${note}</strong>${choice.offerId?`<button type="button" class="text-button" data-planner-action="dismiss-offer" data-planner-id="${choice.offerId}">Reddet</button>`:""}<button type="button" class="button button-secondary button-small" data-planner-action="apply-offer" data-planner-id="${index}">Uygula</button></footer></article>`).join("") || "<p>Bu faz için ekipte başka uygun üye yok. Proje ayarlarından ekibi kontrol et.</p>"}`;
    }
    return `<section class="scenario-center"><section><h2>Plan karşılaştırması</h2><p>Her seçenek yalnızca seçili fazı değiştirir. Tarihler tüm projelerin iş yüküyle hesaplanır.</p>${content}</section>
      <aside><h2>Riskli işler · ${report.risks.length}</h2>${risks || "<p>Bu planda takvim riski bulunmadı.</p>"}
      <h2>AI önerileri · ${offers.length}</h2>${offers.map(o=>`<button class="text-button" type="button" data-planner-action="select-offer" data-planner-id="${esc(o.itemId+"/"+o.phase)}">${esc(o.itemId)} · ${label(o.phase)} → ${name(o.memberId)}</button>`).join("") || "<p>Bağlı istemciden bu oturumda bekleyen öneri yok.</p>"}</aside></section>`;
  }
  return {view,remove,select(key:string){selected=key;},choice(index:number,state:WorkspaceState){return lastState===JSON.stringify(state)?choices[index]:undefined;}};
}
