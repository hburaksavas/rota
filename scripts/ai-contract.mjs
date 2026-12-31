const text = {type:"string"};
const date = {...text,format:"date"};
const list = {type:"array",items:text,uniqueItems:true};
const minutes = {type:"integer",minimum:15,maximum:600000};
const phases = ["analysis","development","test"];
const object = (properties,required=[]) => ({type:"object",properties,required,additionalProperties:false});
const phase = {...object({memberId:text,minutes,completedOn:date}),minProperties:1};
const props = {
  startDate:date,endDate:date,plannedDate:date,targetDate:date,actualDate:date,due:date,
  memberIds:list,itemIds:list,dependsOnIds:list,labels:list,acceptance:{type:"array",items:text},
  phases:{...object(Object.fromEntries(phases.map(k=>[k,phase]))),minProperties:1},
  type:{enum:["Story","Bug","Task"]},planId:{type:["string","null"]},done:{type:"boolean"},closed:{const:true},
  blocker:object({reason:text,expectedAction:text,nextStep:text,ownerId:text},["reason","expectedAction","nextStep","ownerId"]),
  priority:{enum:["Kritik","Yüksek","Orta","Düşük"]},title:{...text,minLength:1,maxLength:120},name:{...text,minLength:1,maxLength:120}
};

function input(resource,schema,create) {
  const required = create ? schema.requiredOnCreate : [];
  const fields = [...new Set([...required,...schema.writable])].filter(k=>!create || k!=="closed");
  const status = resource==="releases" ? ["Planlanıyor","Hazırlanıyor","Yayına hazır","Yayınlandı","Ertelendi","İptal edildi"] :
    ["Yeni","Analiz ediliyor","Hazır","Devam ediyor","Bloke","Tamamlandı"];
  return {...object(Object.fromEntries(fields.map(k=>[k,k==="status"?{enum:status}:props[k] || text])),required),minProperties:1};
}

export function createContract(guide,filters) {
  const {resources,readOnly,archiveEnabled}=guide;
  const paths = {};
  const schemas = {};
  const steps = [];
  const media = schema => ({"application/json":{schema}});
  function add(method,path,summary,query=[],body,write=false,create=false) {
    if (readOnly && write) return;
    const parameters = query.map(name=>({in:"query",name,required:name==="phase",schema:
      name==="minutes"?minutes:name==="phase"?{enum:phases}:["from","to"].includes(name)?date:
      ["overdue","missingEffort","unassigned"].includes(name)?{type:"boolean"}:
      name==="offset"?{type:"integer",minimum:0}:name==="limit"?{type:"integer",minimum:1,maximum:500}:text}));
    if (path.includes("{id}")) parameters.unshift({in:"path",name:"id",required:true,schema:text});
    if (write) parameters.push({in:"header",name:"Idempotency-Key",schema:{...text,pattern:"^[A-Za-z0-9._-]{1,100}$"}});
    const collection = method==="get" && (resources[path.slice(1)] || ["/operations","/recommendations"].includes(path) || /\/(risks|schedule)$/.test(path));
    const response = collection ? {type:"array",items:{type:"object"}} : {type:"object"};
    const operationId = method+path.replace(/[^a-zA-Z0-9]+(.)?/g,(_,letter)=>letter?.toUpperCase() || "");
    (paths[path] ||= {})[method] = {operationId,summary,parameters,
      ...(body ? {requestBody:{required:true,content:media(body)}} : {}),
      responses:{[create?201:200]:{description:"Başarılı",content:media(response)},
        default:{description:"Geçersiz istek, erişim, kayıt veya çakışma hatası",content:media({type:"object",properties:{error:text}})}}};
  }
  for (const [name,schema] of Object.entries(resources)) {
    const path = "/"+name;
    add("get",path,schema.description,name==="items"?[...filters]:[]);
    add("get",path+"/{id}",schema.description+" · Tek kayıt");
    if (!schema.writable) continue;
    for (const create of [true,false]) {
      const key = name+(create?"Create":"Update");
      schemas[key]=input(name,schema,create);
      const ref = {$ref:"#/components/schemas/"+key};
      add(create?"post":"patch",path+(create?"":"/{id}"),schema.description+(create?" · Oluştur":" · Güncelle"),[],ref,true,create);
      steps.push(object({resource:{const:name},ref:{...text,pattern:"^[a-zA-Z][a-zA-Z0-9_]{0,31}$"},changes:ref,
        ...(create?{}:{recordId:text})},create?["resource","changes"]:["resource","recordId","changes"]));
    }
  }
  schemas.Batch = object({operations:{type:"array",minItems:1,maxItems:50,items:{oneOf:steps}}},["operations"]);
  const batch = {$ref:"#/components/schemas/Batch"};
  add("get","/context","Çalışma alanı özeti",["productId","planId","memberId"]);
  add("get","/recommendations","Faza uygun kişi önerileri",["phase","skills","domains","role","seniority","minutes","planId","from","to"]);
  for (const [path,label] of [["capacity","Ekip kapasitesi"],["calendar","Çalışma takvimi"],["members/{id}/availability","Boş süre"],["members/{id}/workload","İş yükü"]])
    add("get","/"+path,label,["from","to"]);
  for (const action of ["summary","risks","schedule"]) add("get","/plans/{id}/"+action,"Plan · "+action);
  add("get","/sprints/{id}/summary","Sprint sonucu ve kapasite");
  add("get","/releases/{id}/readiness","Release işlerinin tamamlanma durumu");
  add("post","/plans/{id}/proposals","Planlama merkezine öneri gönder",[],object({itemId:text,phase:{enum:phases},memberId:text,minutes,reason:{...text,minLength:1,maxLength:400}},["itemId","phase","memberId","reason"]),true);
  add("post","/plans/{id}/simulate","Kaydetmeden planı karşılaştır",[],batch);
  add("post","/batch/validate","İşlemleri doğrula",[],batch);
  add("post","/batch/execute","Paketi uygula",[],batch,true);
  add("get","/operations","AI işlem geçmişi");
  add("get","/operations/{id}","İşlem ayrıntısı");
  add("post","/operations/{id}/undo","Son işlemi geri al",[],null,true);
  if (archiveEnabled) for (const op of ["archive","restore"]) add("post","/items/{id}/"+op,"Arşiv · "+op,[],null,true);
  for (const path of ["health","openapi.json","guide","guide/planning","guide/items","guide/capacity","guide/examples","guide/workflows"])
    add("get","/"+path,"Rota · "+path);
  return {openapi:"3.1.0",info:{title:"Rota",version:"1.0.0",description:guide.description},
    servers:[{url:guide.base}],security:[],paths,
    components:{schemas}};
}

export function guideSections(guide) {
  return {
    planning:{steps:["GET /products ve /members ile kimlikleri öğren.","GET /recommendations ile faz ve kapasiteyi karşılaştır.",
      "GET /plans/{id}/schedule ve /risks ile takvimi incele.","POST /plans/{id}/simulate ile etkileri kontrol et."],
      rules:["Öneri bitişi mevcut boş süreye göre hesaplanır. Bağımlılık ve faz sırası için simülasyonu kullan.",
        "Açık fazın sorumlusu plan ekibinde olmalı. Birim dakikadır."]},
    items:{schema:guide.resources.items,filters:["productId","planId","memberId","type","status","priority","search","overdue","missingEffort","unassigned","limit","offset"],
      rules:guide.instructions.filter(t=>/itemIds|Backlog|phases|group|Bloke|completedOn/.test(t))},
    capacity:{query:"?from=2027-04-01&to=2027-04-30",unit:"minutes",rules:["İki tarih dahil, en çok 366 gün.",
      "Hafta sonu, tatil ve izinler düşülür. Tüm projeler aynı kapasiteyi paylaşır.",
      "Profil bilgileri Ayarlar → Takımlar bölümünden düzenlenir. Faz belirtilmemiş üyeler teyitsiz olarak sıralanır."]},
    examples:{examples:guide.examples},
    workflows:{readOnly:guide.readOnly,planning:["GET /context","GET /recommendations","POST /plans/{id}/simulate",
      "POST /batch/validate",...(!guide.readOnly?["POST /batch/execute","GET /operations"]:[])],
      delivery:guide.readOnly?["GET /sprints","GET /releases"]:["POST /sprints","GET /sprints/{id}/summary","PATCH /sprints/{id}","POST /releases"],
      readiness:"GET /releases/{id}/readiness",note:"Kapsamın tamamlanması teknik canlıya çıkış onayı değildir."}
  };
}
