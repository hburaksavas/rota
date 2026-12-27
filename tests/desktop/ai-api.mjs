import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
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
const appPort = await port(), token = randomUUID();
const base = "http://127.0.0.1:" + appPort + "/ai/v1/";
await writeFile(join(root,"workspace.json"), JSON.stringify({
  profile: {}, teams:[{id:"team",name:"Ekip",members:["Ece","Can"],memberIds:{Ece:"M",Can:"N"}}], projects: [{id:"p", name:"Ürün", color:"blue"}],
  projectPlans: [{id:"a",productId:"p",name:"Plan",startDate:"2027-01-01",memberIds:[]}],
  tasks: [{id:"t",title:"Görev",due:"Bugün",done:false,linked:""}],
  items: [{id:"i",title:"İş",priority:"Orta",type:"Task",status:"Yeni",project:"Ürün",area:"",updated:"",description:"",acceptance:[],attachments:[],labels:[]}]
}));
async function startHost() {
  if (!process.argv.includes("--headless")) {
    const child = spawn(process.execPath, ["scripts/start-node-webview.mjs"], { stdio: "inherit", windowsHide: true,
      env: { ...process.env, ROTA_USER_DATA_DIR: root, ROTA_WEBVIEW2_USER_DATA: join(root,"profile"), ROTA_APP_PORT: appPort,  ROTA_AI_TOKEN: token } });
    const exit = new Promise(resolve => child.once("exit", resolve));
    return async () => { child.kill(); await exit; };
  }
  // WebView2 olmadan aynı HTTP sözleşmesini ve kayıt kurallarını sınar.
  const {createAiApi} = await import("../../scripts/ai-api.mjs");
  const {createServer} = await import("node:http");
  const {build} = await import("esbuild");
  const bundle = await build({entryPoints:["src/ai-records.ts"],bundle:true,write:false,format:"esm"});
  const {aiRecords} = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
  const file = join(root,"workspace.json");
  const state = JSON.parse(await readFile(file,"utf8"));
  const api = createAiApi(token, async command => {
    try {
      const result = aiRecords(state,command,{
        assignments: item => item.assignments || [],
        changed: item => { item.assignee = item.assignments?.[0]?.member; }
      });
      if (command.changes) await writeFile(file,JSON.stringify(state));
      api.finish(command.id,result.status,result.data);
    } catch(error) { api.finish(command.id,400,{error:error.message}); }
  });
  const server = createServer(api.handle).listen(appPort,"127.0.0.1");
  return () => server.close();
}
let stopHost = await startHost();
async function call(path, body, status = 200) {
  const res = await fetch(base + path, { signal: AbortSignal.timeout(15000), headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    method: body ? (path.includes("/") ? "PATCH" : "POST") : "GET", body: JSON.stringify(body) });
  const data = await res.json();
  assert.equal(res.status, status, JSON.stringify(data).slice(0,200));
  return data;
}
async function waitForStartup() {
  const start = Date.now();
  while (Date.now()-start < 12000) {
    try {
      const res = await fetch(base+"members", { signal:AbortSignal.timeout(4000), headers:{Authorization:"Bearer "+token} });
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
  assert.equal((await fetch(base+"guide")).status,401);
  assert.equal((await call("guide")).name,"Rota");
  const item = (await call("items"))[0];
  assert.ok(!("attachments" in item));
  const path = "items/"+encodeURIComponent(item.id);
  await call(path,{status:"Yeni"},400);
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
  assert.equal(final.tasks.find(t=>t.id===personal.id).owner,"Can");
  await stopHost();
  stopHost = await startHost();
  await waitForStartup();
  assert.deepEqual((await call(url)).phases.test,{memberId:"N",minutes:90});
  assert.deepEqual((await call(url)).memberIds,["N"]);
  assert.equal((await call("tasks/"+personal.id)).ownerId,"N");
  assert.deepEqual((await call("plans/"+plan.id)).memberIds,["M","N"]);
  console.log("AI HTTP testi geçti.");
} finally {
  await stopHost();
  await rm(root,{recursive:true,force:true,maxRetries:10});
}
