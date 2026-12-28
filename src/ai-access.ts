import {todayInPlan} from "./planning-schedule";

export type AiAccess = {productIds?:string[] | null; itemDetails?:boolean};

export function allowedItemIds(state:WorkspaceState, access:AiAccess) {
  const products = access.productIds;
  return products ? new Set(state.items.filter(i => !i.archived && i.projectId && products.includes(i.projectId)).map(i => i.id)) : undefined;
}

export function filterItems<T extends {
  id:string; title:string; memberIds:(string|undefined)[]; targetDate?:string;
  status:string; priority:string; type:string; productId?:string; planId?:string; phases:object;
}>(rows:T[], query:Record<string,string>) {
  const {limit,offset="0",search,memberId} = query;
  if (!/^\d+$/.test(offset) || !Number.isSafeInteger(Number(offset)) ||
      (limit !== undefined && (!/^\d+$/.test(limit) || +limit < 1 || +limit > 500)))
    throw new Error("limit 1–500, offset sıfır veya pozitif tam sayı olmalı.");
  for (const key of ["unassigned","overdue","missingEffort"])
    if (query[key] !== undefined && !["true","false"].includes(query[key])) throw new Error(key+" için true veya false gerekli.");
  const today = todayInPlan();
  const term = search?.trim().toLocaleLowerCase("tr");
  const matches = (key:string, actual:boolean) => query[key] === undefined || String(actual) === query[key];
  return rows.filter(row =>
    (["productId","planId","status","priority","type"] as const).every(k => query[k] === undefined || row[k] === query[k]) &&
    (!term || (row.id+" "+row.title).toLocaleLowerCase("tr").includes(term)) &&
    (!memberId || row.memberIds.includes(memberId) || Object.values(row.phases).some(p => p.memberId === memberId)) &&
    matches("unassigned",!row.memberIds.length) &&
    matches("missingEffort",!Object.keys(row.phases).length) &&
    matches("overdue",!!row.targetDate && row.targetDate < today && row.status !== "Tamamlandı")
  ).slice(+offset,limit === undefined ? undefined : +offset + +limit);
}
