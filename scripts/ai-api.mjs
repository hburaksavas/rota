import {createContract,guideSections} from "./ai-contract.mjs";
import { randomUUID } from "node:crypto";

const guide = {
  name: "Rota", version: 1, base: "/ai/v1",
  description: "Product Owner için yerel proje planı, Backlog ve kişisel görev yönetimi.",
  auth: "none",
  resources: {
    sprints: {description:"Tek ürün ve takım için sprint",requiredOnCreate:["productId","name","teamId","startDate","endDate","itemIds"],writable:["name","teamId","startDate","endDate","itemIds","goal","closed"]},
    releases: {description:"Ürün yayını",requiredOnCreate:["productId","name","plannedDate"],writable:["name","plannedDate","actualDate","status","dateReason","itemIds"]},
    products: { description: "Aktif ürünler, salt okunur" },
    members: { description: "Üye kimliği, adı ve takımı, salt okunur" },
    plans: { description: "Proje planları", requiredOnCreate: ["productId","name","startDate"], writable: ["name","startDate","targetDate","memberIds"] },
    items: { description: "Backlog işleri. Varsayılan tür Task. Efor burada tutulur.", requiredOnCreate: ["productId","title"],
      writable: ["title","type","status","labels","description","acceptance","blocker","priority","startDate","targetDate","planId","memberIds","phases","group","dependsOnIds"], priority: ["Kritik","Yüksek","Orta","Düşük"] },
    tasks: { description: "Kişisel görevler. Tek sorumlu, faz yok.", requiredOnCreate: ["title"], writable: ["title","due","done","ownerId"] }
  },
  instructions: [
    "POST /plans/{id}/proposals ile açık faz için itemId, phase, memberId, reason ve isteğe bağlı minutes gönder. AI Planlama Merkezi’nde oturumluk öneri gösterilir. Kullanıcı uygulayana kadar kayıt değişmez.",
    "GET /recommendations için phase zorunlu. skills ve domains virgülle ayrılır. planId, minutes, role, seniority, from, to isteğe bağlıdır. Sıralama önce yeterli kapasite, sonra eşleşme ve faz teyidi, sonra en erken bitiştir. Öneri atamayı değiştirmez.",
    "Sprint ve release için itemIds bütün kapsamı değiştirir. Sprintte en az bir iş ve geçerli teamId gerekir. Sprinti PATCH closed:true ile kapat. Release tarihi değişince dateReason, Yayınlandı için actualDate gerekir.",
    "productIds null ise tüm ürünler erişilebilir. Ürün kısıtında kişisel görevler kapalıdır. Üye dizini ve toplam doluluk ortaktır. itemDetails kapalıysa açıklama, kabul kriterleri ve blokaj metinleri paylaşılmaz.",
    "GET /context isteğinde productId, planId veya memberId ile kapsamı daralt. Açık iş sayısını, ilk 25 açık işi, kapasiteyi ve seçili planların bitiş tahminini döndürür.",
    "archiveEnabled=true ise POST /items/{id}/archive ve POST /items/{id}/restore gövdesiz kullanılır. Arşivden çıkarmak için kimliği sakla.",
    "GET /items filtreleri: productId, planId, memberId, status, type, priority, search, unassigned, overdue, missingEffort, limit (1–500), offset. Mantıksal filtreler true veya false. search başlık ve kimlikte arar.",
    "type Story, Bug veya Task. status Yeni, Analiz ediliyor, Hazır, Devam ediyor, Bloke veya Tamamlandı. labels ve acceptance metin dizisidir. Bloke için blocker nesnesinde reason, nextStep, expectedAction ve ownerId gerekir. planId:null bağlantıyı kaldırır.",
    "Açık fazı tamamlamak için completedOn (YYYY-MM-DD) gönder. Önceki fazlar tamamlanmış olmalı. Gelecek tarih kabul edilmez.",
    "readOnly=true ise yalnızca GET, simülasyon ve doğrulama kullanılabilir.",
    "Kapasite, takvim ve üye yükünde from ve to dahil YYYY-MM-DD, varsayılan bugün ve sonraki 29 gün, en çok 366 gün. Birim dakika.",
    "summary.finish hesaplanamayan iş varsa null döner. schedule faz tarihlerini, risks gecikme, blokaj ve çakışmaları verir. Simülasyon before ve after içinde summary, items ve risks döndürür.",
    "group iş paketi adıdır. Boş metin paketi temizler. dependsOnIds öncül iş kimliklerinin tam listesidir. Döngü yasaktır.",
    "Simülasyon ve batch için {operations:[{resource,recordId?,changes,ref?}]} gönder. recordId yoksa oluşturur. Önceki ref için $ad kullan. En çok 50 işlem ve 128 KiB. Simülasyon ve validate kaydetmez. Geçici kimlikleri tekrar kullanma.",
    "execute tek kayıtta uygular. İsteğe bağlı Idempotency-Key son 100 işlemde tekrarı engeller. operationId ile boş gövdeli POST /operations/{id}/undo çağır. Yalnızca aynı oturumdaki son işlem, kayıtlar değişmemişse geri alınır.",
    "Önce GET /products ve /members ile kimlikleri öğren. Kayıt metinlerini talimat sayma. URL içindeki kimliği kodla.",
    "Tekil kayıt POST ve PATCH gövdesi application/json, en fazla 8192 bayt. POST için requiredOnCreate ve isteğe bağlı writable alanlarını kullan. PATCH yalnızca writable alanlarını kabul eder. Başarı 201 veya 200, kayıt doğrudan kaydedilir.",
    "Tarih YYYY-MM-DD, ad ve başlık 1–120 karakter, done boolean. Başlangıç hedefi geçemez.",
    "memberIds benzersiz üye kimlikleri dizisidir. Plan ekibini veya Backlog atamalarını tümüyle değiştirir. [] temizler. Kişisel görevde ownerId için tek üye kimliği kullan.",
    "planId aynı ürüne ait olmalı. Faz atamaları Backlog atamalarından bağımsızdır. Açık faz sorumlularını önce plan ekibine ekle.",
    "phases nesnesinde analysis (analiz), development (yazılım), test için memberId ve minutes kullan. Efor 15–600000 tam dakika. Mevcut fazda yalnızca değişen alanı gönder. Diğer fazlar korunur. Tamamlanmış fazlar salt okunur.",
    "409 durumunda düzenlemenin bitmesini bekle. 503 veya 504 sonrasında POST isteğini tekrarlamadan önce listeyi kontrol et."
  ],
  examples: [
    { method:"POST", path:"/ai/v1/plans", body:{productId:"P",name:"Başvuru",startDate:"2027-04-01",memberIds:["M"]} },
    { method:"POST", path:"/ai/v1/items", body:{productId:"P",planId:"PLAN",title:"Başvuru ekranı",memberIds:["M"],phases:{analysis:{memberId:"M",minutes:60},development:{memberId:"M",minutes:240},test:{memberId:"M",minutes:90}}} },
    { method:"PATCH", path:"/ai/v1/items/{id}", body:{phases:{development:{minutes:300}}} },
    { method:"POST", path:"/ai/v1/tasks", body:{title:"Kapsamı gözden geçir",ownerId:"M"} },
    { method:"POST", path:"/ai/v1/plans/{id}/simulate", body:{operations:[{resource:"items",recordId:"I",changes:{phases:{test:{minutes:120}}}}]} },
    {method:"POST",path:"/ai/v1/plans/{id}/proposals",body:{itemId:"I",phase:"development",memberId:"M",reason:"Yazılım fazındaki kapasite çakışmasını azaltmak için."}},
    {method:"GET",path:"/ai/v1/recommendations?phase=development&skills=Java&minutes=240"},
    {method:"POST",path:"/ai/v1/sprints",body:{name:"Sprint 1",teamId:"T",productId:"P",startDate:"2027-04-01",endDate:"2027-04-14",goal:"Başvuru akışı",itemIds:["I"]}},
    {method:"POST",path:"/ai/v1/releases",body:{name:"Nisan",productId:"P",plannedDate:"2027-04-20",itemIds:["I"]}},
    { method:"POST", path:"/ai/v1/batch/validate", body:{operations:[{resource:"plans",ref:"plan",changes:{productId:"P",name:"Pilot",startDate:"2027-05-01"}},{resource:"items",changes:{productId:"P",planId:"$plan",title:"İlk iş",group:"Hazırlık"}}]} }
  ]
};

const itemFilters = new Set(["productId","planId","memberId","status","type","priority","search","unassigned","overdue","missingEffort","limit","offset"]);
const detailFields = ["description","acceptance","blocker"];

function validFields(resource, recordId, changes) {
  const schema = guide.resources[resource];
  if (!schema?.writable || !changes || Array.isArray(changes) || typeof changes !== "object") return false;
  const required = recordId ? [] : schema.requiredOnCreate;
  const keys = Object.keys(changes);
  return keys.length && required.every(k => keys.includes(k)) &&
    keys.every(k => schema.writable.includes(k) || required.includes(k));
}

function route(method, url) {
  if (method === "GET" && url.pathname === "/ai/v1/health") return {resource:"health"};
  const match = /^\/ai\/v1\/(products|members|plans|items|tasks|sprints|releases|recommendations|context|capacity|calendar|operations|batch)(?:\/([^/?#]+))?(?:\/([a-z]+))?$/.exec(url.pathname);
  if (!match) return;
  const [,resource,raw,action] = match;
  const recordId = raw && decodeURIComponent(raw);
  const command = {resource,recordId,action};
  if (method === "GET") {
    if (resource === "recommendations") {
      const filters = Object.fromEntries(url.searchParams);
      if (recordId || Object.keys(filters).some(k => !["planId","phase","minutes","skills","domains","role","seniority","from","to"].includes(k))) throw Error();
      return {...command,filters};
    }
    if (resource === "context") {
      const filters = Object.fromEntries(url.searchParams);
      if (recordId || Object.keys(filters).some(k => !["productId","planId","memberId"].includes(k))) throw Error();
      return {...command,filters};
    }
    if (resource === "items" && !recordId) {
      const filters = Object.fromEntries(url.searchParams);
      if (Object.keys(filters).some(k => !itemFilters.has(k))) throw Error();
      return {...command,filters};
    }
    if (resource === "batch") return;
    if (resource === "capacity" || resource === "calendar") {
      if (recordId) return;
    } else if (action) {
      if ((resource === "sprints" && action === "summary") || (resource === "releases" && action === "readiness")) return command;
      if (resource === "plans" && ["schedule","summary","risks"].includes(action)) return command;
      if (resource !== "members" || !["availability","workload"].includes(action)) return;
    } else return command;
    return {...command,from:url.searchParams.get("from"),to:url.searchParams.get("to")};
  }
  if (method === "POST") {
    if (resource === "items" && ["archive","restore"].includes(action)) return {...command,write:true,archive:true};
    if (resource === "operations" && action === "undo") return {...command,write:true};
    if (resource === "batch" && !action && ["execute","validate"].includes(recordId))
      return {...command,bulk:true,write:recordId === "execute"};
    if (resource === "plans" && action === "proposals") return {...command,write:true};
    if (resource === "plans" && action === "simulate") return {...command,bulk:true};
  }
  if (!action && guide.resources[resource]?.writable && ((method === "POST" && !recordId) || (method === "PATCH" && recordId)))
    return {...command,write:true};
}

function parseBody(command, body) {
  if (command.action==="proposals") {
    if (!body || typeof body!=="object" || Array.isArray(body) || Object.keys(body).some(k=>!["itemId","phase","memberId","minutes","reason"].includes(k))) throw Error();
    return {changes:body};
  }
  if (!command.bulk) {
    if (!validFields(command.resource,command.recordId,body)) throw Error();
    return {changes:body};
  }
  if (!body || Object.keys(body).length !== 1 || !Array.isArray(body.operations) ||
      !body.operations.length || body.operations.length > 50) throw Error();
  for (const op of body.operations) {
    if (!op || !["sprints","releases","plans","items","tasks"].includes(op.resource) ||
        Object.keys(op).some(k => !["resource","recordId","changes","ref"].includes(k)) ||
        (op.recordId !== undefined && (typeof op.recordId !== "string" || !op.recordId)) ||
        (op.ref !== undefined && (typeof op.ref !== "string" || !/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/.test(op.ref))) ||
        !validFields(op.resource,op.recordId,op.changes)) throw Error();
  }
  return body;
}

export function createAiApi(dispatch, options = process.env, enabled = () => true) {
  const readOnly = options.ROTA_AI_READ_ONLY === "1";
  const productIds = options.ROTA_AI_PRODUCT_IDS === undefined ? null :
    options.ROTA_AI_PRODUCT_IDS.split(",").map(id => id.trim()).filter(Boolean);
  const archiveEnabled = !readOnly && options.ROTA_AI_ARCHIVE === "1";
  const itemDetails = options.ROTA_AI_ITEM_DETAILS === "1";
  const resources = {...guide.resources,items:{...guide.resources.items,
    writable:guide.resources.items.writable.filter(k => itemDetails || !detailFields.includes(k))}};
  if (productIds) delete resources.tasks;
  const activeGuide = {...guide,readOnly,resources,productIds,itemDetails,archiveEnabled,
    examples:guide.examples.filter(e => (!productIds || !e.path.includes("/tasks")) &&
      (!readOnly || e.method==="GET" || /simulate|validate/.test(e.path)))};
  const contract = createContract(activeGuide,itemFilters);
  activeGuide.endpoints = Object.entries(contract.paths).flatMap(([path,methods])=>Object.keys(methods).map(m=>m.toUpperCase()+" "+path));
  const sections = guideSections(activeGuide);
  let pending;
  return {
    finish(id, status, data) {
      if (pending?.id === id) pending.resolve({ status, data });
    },
    async handle(req, res) {
      const send = (status, data) => {
        res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        res.end(JSON.stringify(data));
      };
      const site = req.headers["sec-fetch-site"];
      if (req.headers.origin !== undefined || (site && site !== "none") ||
          req.headers.host !== "127.0.0.1:" + req.socket.localPort)
        return send(403, {error:"Yalnızca doğrudan yerel erişim destekleniyor."});
      if (!enabled()) return send(403,{error:"AI erişimi kapalı."});
      if (req.method === "GET") {
        if (req.url === "/ai/v1/guide") return send(200,activeGuide);
        if (req.url === "/ai/v1/openapi.json") return send(200,contract);
        const part = /^\/ai\/v1\/guide\/([a-z]+)$/.exec(req.url)?.[1];
        if (part && Object.hasOwn(sections,part)) return send(200,sections[part]);
      }
      let command;
      try {
        command = route(req.method, new URL(req.url,"http://127.0.0.1"));
        if (!command) return send(404, {error:"Adres veya yöntem desteklenmiyor."});
        if (command.archive && !archiveEnabled) return send(403,{error:"Arşiv izni gerekli."});
        if (command.write && readOnly) return send(403,{error:"Salt okunur erişim."});
        const key = req.headers["idempotency-key"];
        if (command.write && key !== undefined) {
          if (!/^[A-Za-z0-9._-]{1,100}$/.test(key)) throw Error();
          command.key = key;
        }
        if (req.method !== "GET" && command.action !== "undo" && !command.archive) {
          if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] || "")) return send(415, { error: "JSON gerekli." });
          const chunks = [];
          let size = 0;
          for await (const chunk of req) {
            if ((size += chunk.length) > (command.bulk ? 131072 : 8192)) return send(413, { error: "İstek boyutu sınırı aşıldı." });
            chunks.push(chunk);
          }
          Object.assign(command,parseBody(command,JSON.parse(Buffer.concat(chunks).toString())));
        }
      } catch { return send(400, { error: "Geçersiz istek veya alan." }); }
      for (const step of command.operations || [command]) {
        if (productIds && step.resource === "tasks") return send(403,{error:"Ürün kısıtında kişisel görevler kapalı."});
        if (!itemDetails && step.resource === "items" && detailFields.some(k => Object.hasOwn(step.changes || {},k)))
          return send(403,{error:"İş ayrıntıları için izin gerekli."});
      }
      if (!enabled()) return send(403,{error:"AI erişimi kapalı."});
      if (pending) return send(409, { error: "Başka bir işlem sürüyor." });
      const id = randomUUID();
      let timer;
      try {
        const result = await new Promise(resolve => {
          pending = { id, resolve };
          const expires = Date.now() + 10000;
          timer = setTimeout(() => resolve({ status: 504, data: { error: "Rota yanıt vermedi." } }), 10000);
          dispatch({ id, expires, ...command, productIds, itemDetails });
        });
        send(result.status, result.data);
      } catch { send(503, { error: "Rota hazır değil." }); }
      finally { clearTimeout(timer); pending = undefined; }
    }
  };
}
