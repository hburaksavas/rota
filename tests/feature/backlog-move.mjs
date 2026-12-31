import assert from "node:assert/strict";
import {chromium} from "playwright";
import {pathToFileURL} from "node:url";
const browser = await chromium.launch({channel:"msedge",headless:true});
try {
  const page = await browser.newPage({viewport:{width:1440,height:900}});
  page.setDefaultTimeout(4500);
  page.on("pageerror",e=>console.error(e.message));
  await page.goto(pathToFileURL(process.cwd()+"/index.html").href);
  await page.locator('#setup-form button[type="submit"]').click();
  for (const [count,board] of [[4,false],[240,false],[70,true]]) {
    await page.evaluate(count=>{
      const key="rota-po-workspace-v1";
      const state=JSON.parse(localStorage.getItem(key));
      state.items=Array.from({length:count},(_,i)=>({...state.items[0],id:"MOVE-"+i,title:"Sıra "+i,status:"Yeni",priority:i?"Orta":"Kritik"}));
      localStorage.setItem(key,JSON.stringify(state));
    },count);
    await page.reload();
    await page.locator('[data-view="backlog"]').click();
    const sort=page.locator('[data-sort-column="priority"]');
    if (await page.locator('th[data-backlog-column="priority"]').getAttribute("aria-sort")!=="descending") await sort.click();
    if (board) await page.locator('[data-action="kanban"]').click();
    const row=page.locator((board?".board-card":".backlog-work-row")+'[data-open-item="MOVE-0"]');
    await (board?row:row.locator(".backlog-title-open")).click();
    await page.locator('[data-detail-badge="priority"]').click();
    await page.locator("#detail-priority").selectOption("Düşük");
    await page.keyboard.press("Escape");
    if (count>4) await page.locator(".backlog-jump").click();
    await page.locator('.backlog-move-highlight[data-open-item="MOVE-0"]').waitFor();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    assert.ok(await row.evaluate(node=>{
      const rect=node.getBoundingClientRect();
      const area=node.closest(".board-cards,.backlog-table-wrap").getBoundingClientRect();
      return node.classList.contains("backlog-move-highlight") && rect.top>=area.top-1 && rect.bottom<=area.bottom+1;
    }));
    if (count===4) {
      await page.locator('[data-sort-column="status"]').click();
      const first=page.locator(".backlog-work-row").first();
      const id=await first.getAttribute("data-open-item");
      await first.locator('[data-inline-action="edit-status"]').click();
      await page.locator("[data-inline-status]").selectOption("Devam ediyor");
      await page.locator('[data-inline-action="save-status"]').click();
      await page.locator('.backlog-move-highlight[data-open-item="'+id+'"]').waitFor();
    }
    console.log(count,board,"geçti");
  }
} finally {await browser.close();}
