import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";


async function port() {
  const server = createServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}
const root = await mkdtemp(join(tmpdir(), "rota-ai-"));
const appPort = await port();
const base = "http://127.0.0.1:" + appPort + "/ai/v1/";
await writeFile(join(root,"workspace.json"), JSON.stringify({
  profile: {}, teams:[{id:"team",name:"Ekip",members:["Ece","Can"],memberIds:{Ece:"M",Can:"N"},profiles:{M:{role:"Geliştirici",seniority:"Kıdemli",skills:["Java"],domains:["Kredi"],phases:["development"]}}}], projects: [{id:"p", name:"Ürün", color:"blue"},{id:"private",name:"Gizli",color:"green"}],
  projectPlans: [{id:"a",productId:"p",name:"Plan",startDate:"2027-01-01",memberIds:[]}],
  tasks: [{id:"t",title:"Görev",due:"Bugün",done:false,linked:""}],
  items: [{id:"i",title:"İş",priority:"Orta",type:"Task",status:"Yeni",project:"Ürün",area:"",updated:"",description:"",acceptance:[],attachments:[],labels:[]}]
}));
let debugPort;
async function startHost(readOnly = false, scoped = false) {
  const options = scoped ? {ROTA_AI_PRODUCT_IDS:"p",ROTA_AI_ITEM_DETAILS:"1",ROTA_AI_ARCHIVE:"1"} : {ROTA_AI_PRODUCT_IDS:undefined,ROTA_AI_ITEM_DETAILS:"0",ROTA_AI_ARCHIVE:"0"};
  if (!process.argv.includes("--headless")) {
    debugPort = await port();
    const child = spawn(process.execPath, ["scripts/start-node-webview.mjs"], { stdio: "inherit", windowsHide: true,
      env: { ...process.env, ...options, ROTA_USER_DATA_DIR: root, ROTA_WEBVIEW2_USER_DATA: join(root,"profile"), ROTA_APP_PORT: appPort,  ROTA_WEBVIEW2_DEBUG_PORT:String(debugPort), ROTA_AI_READ_ONLY:readOnly ? "1" : "0" } });
    const exit = new Promise(resolve => child.once("exit", resolve));
    return async () => { child.kill(); await exit; };
  }
  // WebView2 olmadan aynı HTTP sözleşmesini ve kayıt kurallarını sınar.
  const {createAiApi} = await import("../../scripts/ai-api.mjs");
  const {createServer} = await import("node:http");
  const {build} = await import("esbuild");
  const bundle = await build({entryPoints:["src/ai-service.ts"],bundle:true,write:false,format:"esm"});
  const {createAiService} = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
  const file = join(root,"workspace.json");
  const state = JSON.parse(await readFile(file,"utf8"));
  const service = createAiService();
  const api = createAiApi(async command => {
    try {
      const result = service.execute(state,command,{
        assignments: item => item.assignments || [],
        status: (item,status,blocker) => {item.status=status;item.blocker=blocker;},
        changed: item => { item.assignee = item.assignments?.[0]?.member; }
      });
      if (result.committed) await writeFile(file,JSON.stringify(state));
      api.finish(command.id,result.status,result.data);
    } catch(error) { api.finish(command.id,400,{error:error.message}); }
  },{...options,ROTA_AI_READ_ONLY:readOnly ? "1" : "0"});
  const server = createServer(api.handle).listen(appPort,"127.0.0.1");
  return () => server.close();
}
let stopHost = await startHost();
async function call(path, body, status = 200, headers = {}) {
  const res = await fetch(base + path, { signal: AbortSignal.timeout(15000), headers: { ...headers, "Content-Type": "application/json" },
    method: body ? (/^(items|plans|tasks|sprints|releases)\/[^/]+$/.test(path) ? "PATCH" : "POST") : "GET", body: JSON.stringify(body) });
  const data = await res.json();
  assert.equal(res.status, status, JSON.stringify(data).slice(0,200));
  return data;
}
async function waitForStartup() {
  const start = Date.now();
  while (Date.now()-start < 12000) {
    try {
      const res = await fetch(base+"members", { signal:AbortSignal.timeout(4000) });
      await res.text();
      if (res.ok) {
        console.log("API hazır (" + (Date.now()-start) + " ms)");
        return;
      }
      assert.equal(res.status,503);
    } catch (error) {
      if (error.cause?.code !== "ECONNREFUSED") throw error;
    }
    await sleep(200);
  }
  assert.fail("Rota hazır değil.");
}
try {
  await waitForStartup();
  assert.equal((await fetch(base+"guide")).status,200);
  assert.equal((await fetch(base+"guide",{headers:{Origin:"https://example.org"}})).status,403);
  assert.deepEqual((await call("openapi.json")).security,[]);
  assert.equal((await call("guide")).name,"Rota");
  if (!process.argv.includes("--headless")) {
    const origin = new URL(base).origin;
    assert.equal((await fetch(origin+"/desktop-workspace")).status,403);
    assert.equal(await (await fetch(origin+"/workspace-boot.js")).text(),"window.__rotaBoot?.();");
  }
  const item = (await call("items"))[0];
  assert.ok(!("attachments" in item));
  const path = "items/"+encodeURIComponent(item.id);
  await call(path,{status:"Geçersiz"},400);
  await call(path,{startDate:"2027-02-30"},400);
  await call(path,{priority:"Kritik",title:"AI test"});
  assert.equal((await call(path)).title,"AI test");
  const task = (await call("tasks"))[0];
  await call("tasks/"+encodeURIComponent(task.id),{done:!task.done});
  const disk = JSON.parse(await readFile(join(root,"workspace.json"),"utf8"));
  assert.equal(disk.tasks.find(t=>t.id===task.id).done,!task.done);
  assert.equal(disk.items.find(t=>t.id===item.id).title,"AI test");
  await call("plans/a",{targetDate:"2026-12-01"},400);
  await call("plans/a",{targetDate:"2027-02-01"});
  assert.equal((await call("plans"))[0].targetDate,"2027-02-01");
  const guide = await call("guide");
  const productId = (await call("products"))[0].id;
  assert.equal((await call("health")).ready,true);
  for (const part of ["planning","capacity","items","examples","workflows"]) assert.ok(await call("guide/"+part));
  const spec = await call("openapi.json");
  assert.equal(spec.openapi,"3.1.0");
  assert.ok(spec.paths["/sprints"].post);
  assert.ok(!spec.components.schemas.itemsUpdate.properties.description);
  const opIds = Object.values(spec.paths).flatMap(methods => Object.values(methods).map(op=>op.operationId));
  assert.equal(opIds.length,new Set(opIds).size);
  const ranking = await call("recommendations?phase=development&skills=java&domains=kredi&minutes=120");
  assert.equal(ranking[0].memberId,"M");
  assert.equal(ranking[0].matches,2);
  assert.equal((await call("recommendations?phase=test")).some(m=>m.memberId==="M"),false);
  await call("recommendations?phase=invalid",undefined,400);
  assert.equal((await call("members/M")).name,"Ece");
  const planBody = {...guide.examples[0].body,productId};
  const plan = await call("plans",planBody,201);
  await call("plans",planBody,400);
  await call("plans/"+plan.id,{memberIds:["M","N"]});
  const body = {...guide.examples[1].body,productId,planId:plan.id,memberIds:["M","N"]};
  const created = await call("items",body,201);
  const url = "items/"+created.id;
  assert.deepEqual(created.memberIds,["M","N"]);
  await call(url,{title:"Değişmemeli",phases:{analysis:{minutes:0}}},400);
  await call(url,{memberIds:["unknown"]},400);
  await call("plans/"+plan.id,{memberIds:["N"]},400);
  const updated = await call(url,guide.examples[2].body);
  assert.equal(updated.title,body.title);
  assert.equal(updated.phases.development.minutes,300);
  assert.deepEqual(updated.phases.analysis,body.phases.analysis);
  assert.deepEqual(updated.phases.test,body.phases.test);
  await call(url,{phases:{test:{memberId:"N"}}});
  await call(url,{memberIds:["N"]});
  const personal = await call("tasks",guide.examples[3].body,201);
  assert.equal(personal.ownerId,"M");
  await call("tasks/"+personal.id,{ownerId:"N"});
  const final = JSON.parse(await readFile(join(root,"workspace.json"),"utf8"));
  const work = final.items.find(i=>i.id===created.id);
  assert.equal(work.assignee,"Can");
  assert.equal(work.planning.planId,plan.id);
  assert.deepEqual(work.planning.phases.map(p=>[p.kind,p.memberId,p.minutes]),[["analysis","M",60],["development","M",300],["test","N",90]]);
  const proposalPath = "plans/"+plan.id+"/proposals";
  const proposal = {itemId:created.id,phase:"test",memberId:"M",minutes:120,reason:"Test ortamını bilen üyeye aktar."};
  await call(proposalPath,{...proposal,memberId:"unknown"},400);
  assert.equal((await call(proposalPath,proposal)).applied,false);
  assert.equal((await call(url)).phases.test.minutes,90);
  assert.equal(final.tasks.find(t=>t.id===personal.id).owner,"Can");
  if (debugPort) {
    const { chromium } = await import("playwright");
    const browser = await chromium.connectOverCDP("http://127.0.0.1:"+debugPort,{timeout:8000});
    try {
      const page = browser.contexts()[0].pages().find(p => p.url().includes("/index.html"));
      const edit = await call(url,{title:"Geçici değişiklik"});
      await page.locator('[data-action="undo-ai"]').click({timeout:5000});
      await page.getByText("AI işlemi geri alındı.",{exact:true}).waitFor({timeout:5000});
      assert.equal((await call(url)).title,body.title);
      const restored = JSON.parse(await readFile(join(root,"workspace.json"),"utf8"));
      assert.equal(restored.items.find(i=>i.id===created.id).title,body.title);
      assert.equal(restored.aiOperations[0].undoOf,edit.operationId);
      console.log("Pencereden geri alma ve disk kaydı doğrulandı.");
      page.setDefaultTimeout(6000);
      await page.locator('[data-project="p"]').click();
      await page.locator('[data-product-tab="product-plans"]').click();
      await page.locator('[data-planner-action="open-plan"][data-planner-id="'+plan.id+'"]').click();
      await page.getByRole("button",{name:"AI Planlama Merkezi"}).click();
      const offered = page.locator(".scenario-option").filter({hasText:proposal.reason});
      await offered.waitFor();
      await offered.locator('[data-planner-action="apply-offer"]').click();
      await page.locator('[data-action="undo-ai"]').waitFor();
      const after = await call(url);
      assert.deepEqual(after.phases.test,{memberId:"M",minutes:120});
      assert.equal(after.phases.development.minutes,300);
      await page.locator('[data-action="undo-ai"]').click();
      await page.getByText("AI işlemi geri alındı.",{exact:true}).waitFor();
      assert.equal((await call(url)).phases.test.minutes,90);
      await call(proposalPath,proposal);
      await offered.locator('[data-planner-action="dismiss-offer"]').click();
      await offered.waitFor({state:"hidden"});
      assert.equal((await call(url)).phases.test.minutes,90);
      console.log("Planlama Merkezi öneri, uygulama, geri alma ve ret doğrulandı.");
    } finally { await browser.close(); }
  }
  await call(url+"/archive",{},403);
  await call(url,{description:"Kapalı"},403);
  const secretPlan = await call("plans",{productId:"private",name:"Gizli plan",startDate:"2027-02-01",memberIds:["M"]},201);
  const secret = await call("items",{productId:"private",planId:secretPlan.id,title:"Gizli iş",phases:{test:{memberId:"M",minutes:60}}},201);
  const report = "plans/"+plan.id+"/";
  const summary = await call(report+"summary");
  assert.equal(summary.scheduledMinutes,450);
  assert.equal((await call(report+"schedule"))[0].phases.length,3);
  assert.ok(Array.isArray(await call(report+"risks")));
  const range = "?from="+summary.finish+"&to="+summary.finish;
  assert.equal((await call("members/N/workload"+range)).allocatedMinutes,90);
  assert.equal((await call("members/N/availability"+range)).daily[0].availableMinutes,390);
  assert.equal((await call("capacity"+range)).members.length,2);
  assert.ok((await call("calendar"+range)).exceptions);
  await call("capacity?from=bad",undefined,400);
  const simulation = {operations:[{resource:"items",recordId:created.id,changes:{phases:{test:{minutes:960}}}}]};
  const preview = await call(report+"simulate",simulation);
  assert.ok(preview.after.summary.finish > preview.before.summary.finish);
  assert.equal((await call(url)).phases.test.minutes,90);
  const batch = {operations:[
    {resource:"items",ref:"first",changes:{productId,planId:plan.id,title:"Öncül",group:"Paket"}},
    {resource:"items",recordId:created.id,changes:{dependsOnIds:["$first"]}}
  ]};
  const count = (await call("items")).length;
  assert.equal((await call("batch/validate",batch)).valid,true);
  await call("batch/execute",{operations:[...batch.operations,{resource:"items",recordId:"$first",changes:{dependsOnIds:[created.id]}}]},400);
  await call("batch/execute",{operations:[{resource:"items",recordId:created.id,changes:{archived:true}}]},400);
  assert.equal((await call("items")).length,count);
  const key = {"Idempotency-Key":"test-1"};
  const applied = await call("batch/execute",batch,200,key);
  await call("batch/execute",batch,409,key);
  assert.equal((await call(url)).dependsOnIds[0],applied.results[0].id);
  assert.equal(applied.results[0].group,"Paket");
  const historyPath = "operations/"+applied.operationId;
  assert.equal((await call(historyPath)).canUndo,true);
  await call(historyPath+"/undo",{});
  assert.equal((await call("items")).length,count);
  assert.deepEqual((await call(url)).dependsOnIds,[]);
  await call(historyPath+"/undo",{},409);
  await stopHost();
  stopHost = await startHost(true);
  await waitForStartup();
  assert.deepEqual((await call(url)).phases.test,{memberId:"N",minutes:90});
  assert.deepEqual((await call(url)).memberIds,["N"]);
  assert.equal((await call("tasks/"+personal.id)).ownerId,"N");
  assert.deepEqual((await call("plans/"+plan.id)).memberIds,["M","N"]);
  assert.equal((await call("guide")).readOnly,true);
  assert.ok(!(await call("openapi.json")).paths["/sprints"].post);
  await call("sprints",{},403);
  await call(proposalPath,proposal,403);
  assert.equal((await call("operations"))[0].undoOf,applied.operationId);
  await call(url,{title:"Yasak"},403);
  await call("batch/execute",batch,403);
  await call(report+"simulate",simulation);
  await stopHost();
  stopHost = await startHost(false,true);
  await waitForStartup();
  assert.deepEqual((await call("guide")).productIds,["p"]);
  assert.equal((await call("products")).length,1);
  await call("tasks",undefined,403);
  await call("items/"+secret.id,undefined,404);
  await call("items/"+secret.id,{title:"Erişim yok"},404);
  await call("plans/"+secretPlan.id+"/summary",undefined,404);
  await call("operations/"+secret.operationId,undefined,404);
  await call("items",{productId:"private",title:"Kapsam dışı"},404);
  const forbidden = {operations:[{resource:"items",recordId:secret.id,changes:{title:"Yasak"}}]};
  await call("batch/execute",forbidden,404);
  await call(report+"simulate",forbidden,404);
  await call(url,{dependsOnIds:[secret.id]},400);
  await call("context?productId=private",undefined,404);
  await call("context?planId="+secretPlan.id,undefined,404);
  assert.equal((await call("context?planId="+plan.id)).openCount,1);
  assert.equal((await call("context?memberId=N")).capacity.memberId,"N");
  await call("items/"+secret.id+"/archive",{},404);
  for (const path of ["context","items","plans","operations",report+"schedule","members/M/workload"+range]) {
    const raw = JSON.stringify(await call(path));
    assert.ok(!raw.includes(secret.id) && !raw.includes(secretPlan.id),path);
  }
  assert.ok(!(await call("openapi.json")).paths["/tasks"]);
  const story = await call("items",{productId:"p",title:"Ödeme ekranı",type:"Story",description:"Örnek",acceptance:["Görünür"],labels:["mobil"]},201);
  const storyPath = "items/"+story.id;
  assert.equal(story.description,"Örnek");
  assert.equal((await call("items?type=Story&search="+encodeURIComponent("ödeme")+"&unassigned=true&missingEffort=true&limit=1&offset=0"))[0].id,story.id);
  await call("items?limit=0",undefined,400);
  await call(storyPath,{status:"Bloke"},400);
  const blocked = await call(storyPath,{type:"Bug",status:"Bloke",blocker:{reason:"Engel",nextStep:"Kontrol",expectedAction:"Onay",ownerId:"M"}});
  assert.equal(blocked.blocker.ownerId,"M");
  assert.equal((await call("items?status=Bloke&type=Bug"))[0].id,story.id);
  assert.equal((await call(storyPath,{status:"Devam ediyor"})).status,"Devam ediyor");
  assert.equal((await call(storyPath+"/archive",{})).archived,true);
  await call(storyPath,undefined,404);
  assert.equal((await call(storyPath+"/restore",{})).archived,false);
  assert.equal((await call(storyPath)).title,story.title);
  await call(url,{phases:{test:{completedOn:"2020-01-01"}}},400);
  const done = await call(url,{phases:{analysis:{completedOn:"2020-01-01"}}});
  assert.equal(done.phases.analysis.completedOn,"2020-01-01");
  await call(url,{phases:{analysis:{minutes:30}}},400);
  const sprintBody = {productId:"p",name:"Sprint A",teamId:"team",startDate:"2027-04-01",endDate:"2027-04-14",goal:"Pilot",itemIds:[created.id]};
  await call("sprints",{...sprintBody,itemIds:[secret.id]},400);
  await call("sprints",{...sprintBody,endDate:"2027-03-01"},400);
  const sprint = await call("sprints",sprintBody,201);
  const sp = "sprints/"+sprint.id;
  assert.equal((await call(url)).sprintId,sprint.id);
  await call(sp,{itemIds:[story.id,created.id]});
  const stats = await call(sp+"/summary");
  assert.equal(stats.total,2);
  assert.equal(stats.capacity.length,2);
  assert.ok(stats.capacity[0].capacityMinutes>0);
  await call(sp,{itemIds:[story.id]});
  assert.equal((await call(url)).sprintId,undefined);
  await call(sp,{closed:true});
  await call(sp,{name:"Kapalı"},400);
  const carry = await call("sprints",{...sprintBody,name:"Sprint aktarım",itemIds:[story.id]},201);
  assert.deepEqual((await call(sp+"/summary")).open,[story.id]);
  assert.equal((await call(storyPath)).sprintId,carry.id);
  await call("operations/"+carry.operationId+"/undo",{});
  const rel = await call("releases",{name:"Pilot",productId:"p",plannedDate:"2027-04-30",itemIds:[story.id]},201);
  const rp = "releases/"+rel.id;
  assert.equal((await call(rp+"/readiness")).allItemsDone,false);
  await call(rp,{plannedDate:"2027-05-03"},400);
  await call(rp,{plannedDate:"2027-05-03",dateReason:"Test uzadı"});
  await call(rp,{status:"Yayınlandı"},400);
  await call(storyPath,{status:"Tamamlandı"});
  assert.equal((await call(rp+"/readiness")).allItemsDone,true);
  assert.deepEqual((await call(sp+"/summary")).open,[story.id]);
  await call(rp,{status:"Yayınlandı",actualDate:"2027-05-03"});
  assert.equal((await call(storyPath)).releaseId,rel.id);
  const combined = await call("batch/execute",{operations:[
    {resource:"items",ref:"work",changes:{productId:"p",title:"Toplu kayıt"}},
    {resource:"sprints",changes:{...sprintBody,name:"Sprint B",itemIds:["$work"]}},
    {resource:"releases",changes:{productId:"p",name:"Yeni",plannedDate:"2027-06-30",itemIds:["$work"]}}
  ]});
  assert.equal((await call("sprints")).length,2);
  await call("operations/"+combined.operationId+"/undo",{});
  assert.equal((await call("sprints")).length,1);
  assert.equal((await call("releases")).length,1);
  assert.equal((await call(url,{planId:null})).planId,undefined);
  if (debugPort) {
    const {chromium} = await import("playwright");
    const browser = await chromium.connectOverCDP("http://127.0.0.1:"+debugPort,{timeout:8000});
    try {
      const page = browser.contexts()[0].pages().find(p => p.url().includes("/index.html"));
      page.setDefaultTimeout(5000);
      await page.locator(".profile").first().click();
      await page.locator("#settings-tab-ai-history").click();
      await page.locator(".ai-history summary").first().click();
      await page.locator(".ai-history button").click();
      await page.getByText("AI işlemi geri alındı.",{exact:true}).waitFor();
      assert.equal((await call(url)).planId,plan.id);
      console.log("Ayarlar işlem geçmişi ve geri alma doğrulandı.");
      await page.locator("#settings-tab-teams").click();
      await page.locator('[data-action="edit-team"][data-team-id="team"]').first().click();
      const row = page.locator('.team-member-row[data-member-id="M"]');
      await row.locator("summary").click();
      assert.equal(await row.locator('[data-skill="skills"]').inputValue(),"Java");
      await row.locator('[data-skill="skills"]').fill("Java, Kotlin");
      await page.locator('#team-form button[type="submit"]').click();
      await page.locator("#settings-tab-teams").waitFor();
      assert.deepEqual((await call("members/M")).skills,["Java","Kotlin"]);
      console.log("Yetkinlik düzenleme doğrulandı.");
      await page.locator("#settings-tab-ai-history").click();
      await page.getByText("Yerel erişim açık.",{exact:true}).waitFor();
      await page.locator("#ai-access").uncheck();
      await page.getByText("Yerel erişim kapalı.",{exact:true}).waitFor();
      await call("guide",undefined,403);
      await call("items",{productId:"p",title:"Kapalı"},403);
    } finally {await browser.close();}
  }
  if (debugPort) {
    await stopHost();
    stopHost = await startHost();
    const {chromium} = await import("playwright");
    let browser;
    for (let n=0; n<30 && !browser; n++) {
      await sleep(300);
      browser = await chromium.connectOverCDP("http://127.0.0.1:"+debugPort,{timeout:1500}).catch(()=>undefined);
    }
    assert.ok(browser);
    try {
      const page = browser.contexts()[0].pages()[0];
      page.setDefaultTimeout(8000);
      await page.locator(".profile").first().click();
      await page.locator("#settings-tab-ai-history").click();
      await page.getByText("Yerel erişim kapalı.",{exact:true}).waitFor();
      await call("openapi.json",undefined,403);
      await page.locator("#ai-access").check();
      await page.getByText("Yerel erişim açık.",{exact:true}).waitFor();
      assert.equal((await call("guide")).auth,"none");
      assert.equal((await call("health")).ready,true);
      console.log("AI erişim tercihi yeniden açılışta doğrulandı.");
    } finally { await browser.close(); }
  }
  console.log("AI HTTP testi geçti.");
} finally {
  await stopHost();
  await rm(root,{recursive:true,force:true,maxRetries:10});
}
