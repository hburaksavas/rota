# Rota yerel AI API’si

Rota bir modele veri göndermez. Aynı bilgisayardaki istemci Rota açıkken bağlanır. İstemci okuduğu başlıkları buluta aktarabilir. Gizli veriler için modelin ve istemcinin çalışma ortamını ayrıca doğrulayın.

## Başlatma

Rota kapalıyken proje dizininde PowerShell üzerinden anahtar üretin. Yerel istemciyi aynı oturumdan başlatıp anahtarı ortam değişkeninden Bearer başlığına ekleyecek şekilde yapılandırın. Anahtarı model mesajına veya URL’ye koymayın.

```powershell
$env:ROTA_AI_TOKEN = node -p "require('node:crypto').randomBytes(32).toString('hex')"
$headers = @{ Authorization = "Bearer $env:ROTA_AI_TOKEN" }
$base = "http://127.0.0.1:41739/ai/v1"
Start-Process -FilePath (Get-Command npm.cmd).Source -ArgumentList "start" -WindowStyle Hidden
```

Rota açıldıktan sonra aynı oturumda rehberi ve listeleri okuyun.

```powershell
Invoke-RestMethod "$base/guide" -Headers $headers | ConvertTo-Json -Depth 8
Invoke-RestMethod "$base/products" -Headers $headers
Invoke-RestMethod "$base/members" -Headers $headers
Invoke-RestMethod "$base/plans" -Headers $headers
Invoke-RestMethod "$base/items" -Headers $headers
Invoke-RestMethod "$base/tasks" -Headers $headers
```

## Plan oluşturma ve atama

Ürün ve üye listelerinden gerçek kimlikleri alın. Üye listesinde kişi ve takım adları görünür. POST işlemleri 201 ile oluşturulan kaydı döndürür. Dönen kimliği sonraki isteklerde kullanın.

1. `POST /plans` için `productId`, `name`, `startDate` ve ekip için `memberIds` gönderin.
2. `POST /items` ile aynı üründe Task oluşturun. Aşağıdaki örnekte P, PLAN, M1 ve M2 yerine gerçek kimlikleri kullanın.

```json
{
  "productId": "P",
  "planId": "PLAN",
  "title": "Başvuru ekranı",
  "memberIds": ["M1", "M2"],
  "phases": {
    "analysis": {"memberId": "M1", "minutes": 60},
    "development": {"memberId": "M2", "minutes": 240},
    "test": {"memberId": "M1", "minutes": 90}
  }
}
```

3. `PATCH /items/{id}` ile yalnızca yazılım eforunu değiştirmek için `{"phases":{"development":{"minutes":300}}}` gönderin. Faz sorumluları plan ekibinde olmalı. İş ve plan için `memberIds` dizisi önceki listenin tamamını değiştirir.
4. Bağımsız kişisel görevler için `POST /tasks` ile `{"title":"Kapsamı incele","ownerId":"M1"}` gönderin. Rota kişisel görev sahibini adla saklar. Aynı adlı birden çok üye varsa bu atama reddedilir.

Örnek güncelleme seçilen planı doğrudan değiştirir.

```powershell
$id = [uri]::EscapeDataString((Read-Host "Plan kimliği"))
Invoke-RestMethod "$base/plans/$id" -Headers $headers -Method Patch -ContentType "application/json" -Body '{"targetDate":"2027-04-30"}'
```

## Erişim ve gizlilik

Varsayılan olarak anahtarı bilen istemci tüm listeleri okuyabilir ve izin verilen alanları onaysız değiştirebilir. Yalnızca analiz ve simülasyon için Rota’yı başlatmadan önce PowerShell'de `$env:ROTA_AI_READ_ONLY = "1"` ayarlayın. Rehberdeki `readOnly` değeri etkin modu gösterir. Bu ayar tüm AI istemcilerine uygulanır.

Masaüstü başlangıç verisine erişim için WebView2 oturumuna özel ayrı bir anahtar gerekir. Bu önlem, çalışma alanı dosyasını okuyabilen yerel süreçlere karşı yalıtım sağlamaz.

İzinler Rota başlatılırken okunur. Değişiklik için uygulamayı kapatıp aşağıdaki ayarlarla yeniden başlatın. Ürün kimliklerini `GET /products` ile öğrenin. Örnek kimlikleri kendi değerlerinizle değiştirin.

```powershell
$env:ROTA_AI_PRODUCT_IDS = "P1,P2"
$env:ROTA_AI_READ_ONLY = "0"
$env:ROTA_AI_ITEM_DETAILS = "0"
$env:ROTA_AI_ARCHIVE = "0"
```

| Ayar | Etki |
|---|---|
| `ROTA_AI_PRODUCT_IDS` | Tanımlanmazsa tüm ürünler açıktır. Virgülle ayrılan kimliklerle sınırlandığında kişisel görevler kapanır. Yalnızca izinli ürünlerin kayıtları ve tamamı bu ürünlere ait geçmiş işlemleri gösterilir. |
| `ROTA_AI_READ_ONLY=1` | Kalıcı değişiklikleri, arşivlemeyi ve API’den geri almayı kapatır. |
| `ROTA_AI_ITEM_DETAILS=1` | Backlog açıklaması, kabul kriterleri ve blokaj metinlerinin okunmasını ve düzenlenmesini açar. Varsayılan olarak kapalıdır. |
| `ROTA_AI_ARCHIVE=1` | Yazma izni varsa Backlog arşivleme ve arşivden çıkarmayı açar. Varsayılan olarak kapalıdır. |

Ürün kısıtı altında üye ve takım adları, izin tarihleri ve tüm ürünlerin toplam kapasite kullanımı ortaktır. Kapsam dışındaki işlerin kimlikleri listelenmez. Bu yüzden görünür işlerin dakika toplamı, ayrılan toplam süreden düşük olabilir. Ekler ve kişisel notlar API üzerinden sunulmaz. Etkin izinleri `GET /guide` içindeki `productIds`, `readOnly`, `itemDetails` ve `archiveEnabled` alanlarından kontrol edin.

## Bağlam, arama ve Backlog

`GET /context` aktif ürünleri, üyeleri, planların tahmini bitişlerini, kapasiteyi ve açık işlerin sayısını verir. Hedef tarihe göre sıralanmış ilk 25 açık işi içerir. `?productId=P1`, `?planId=PLAN` veya `?memberId=M1` ile daraltabilirsiniz. Kapasite hesabında diğer projelerin yükü de dikkate alınır.

`GET /items?productId=P1&type=Bug&unassigned=true&limit=25&offset=0` atanmamış hataları getirir. Diğer filtreler `planId`, `memberId`, `priority`, `status`, `overdue`, `missingEffort` ve `search` alanlarıdır. Arama kimlik ve başlıkta yapılır. Üye filtresi hem iş hem faz atamalarına bakar. `unassigned` iş düzeyindeki atamayı, `missingEffort` faz eforunun girilmemiş olmasını denetler. Sayfa boyutu belirtilirse 1–500 arasında olmalıdır.

- `POST /items` ile `{"productId":"P1","title":"Limit kontrolü","type":"Story","labels":["kredi"]}` gönderin. Tür seçenekleri Story, Task ve Bug. Etiket ve kabul kriteri dizileri mevcut listenin tamamını değiştirir.
- Ayrıntı izni açıksa `PATCH /items/{id}` ile `{"description":"Limit doğrulaması","acceptance":["Limit aşımında uyarı gösterilir"]}` gönderilebilir.
- Blokaj örneği için `{"status":"Bloke","blocker":{"reason":"Yanıt bekleniyor","nextStep":"Tekrar dene","expectedAction":"Servis onayı","ownerId":"M1"}}` kullanın. Blokajı çözmek için örneğin `{"status":"Devam ediyor"}` gönderin.
- `{"phases":{"analysis":{"completedOn":"2026-12-15"}}}` mevcut analiz fazını tamamlar. Gelecek tarih ve önceki açık fazı atlama kabul edilmez. `{"planId":null}` işi plandan çıkarır ve faz eforlarını korur.
- Arşiv izniyle gövdesiz `POST /items/{id}/archive` ve `POST /items/{id}/restore` kullanılabilir. Arşivlenen kayıt aktif listeden çıkar. Geri getirmek için kimliğini saklayın.

## Rehber ve OpenAPI

Tüm isteklerde aynı Bearer anahtarını kullanın. `GET /health` uygulamanın çalışma alanına eriştiğini doğrular. `GET /openapi.json` etkin izinlere göre OpenAPI 3.1 sözleşmesini döndürür. Salt okunur modda simülasyon ve doğrulama kullanılabilir. Rehberdeki alan tanımlarını bu işlemlerde de kullanabilirsiniz.

| GET | İçerik |
|---|---|
| `/guide` | İzinler, kaynaklar, adresler ve örnekler |
| `/guide/planning` | Plan hazırlama adımları |
| `/guide/items` | İş alanları ve filtreler |
| `/guide/capacity` | Takvim ve uygunluk kuralları |
| `/guide/examples` | Örnek istekler |
| `/guide/workflows` | Planlama ve teslimat için çağrı sırası |

## Yetkinlik bazlı aday önerileri

**Ayarlar → Takımlar** bölümünde takımı düzenleyin. Üye satırındaki **Yetkinlikler** altında rol, kıdem, teknoloji, uzmanlık alanı ve çalışabileceği fazları kaydedin. Teknolojileri ve uzmanlık alanlarını virgülle ayırın. Bu profil bilgileri ortak üye dizininde `GET /members` ile paylaşılır.

```http
GET /ai/v1/recommendations?phase=development&skills=Java,Kotlin&domains=Kredi&minutes=240&planId=PLAN
```

`phase` zorunludur ve `analysis`, `development` veya `test` olabilir. `role` ve `seniority` tam eşleşme filtreleridir. `planId` verilirse yalnızca o planın üyeleri değerlendirilir. `from` ve `to` kapasite sorgularıyla aynı aralığı kullanır. Varsayılan efor 60 dakikadır.

Fazı açıkça kapsam dışı bırakan üyeler elenir. Faz tercihleri boşsa üye `phaseConfirmed: false` ile listelenir. Önce yeterli boş süresi olanlar, ardından daha fazla teknoloji ve alan eşleşmesi olanlar, fazı teyit edilenler ve daha erken bitirebilenler sıralanır. `finish` yalnızca boş süreye göre tahmin edilir. Bağımlılıkların etkisini kontrol etmek için seçilen üyeyi önce simülasyonda deneyin. Sorgu kendiliğinden atama yapmaz.

## Sprint ve release

Liste için `GET /sprints` veya `GET /releases`, tek kayıt için sonuna `/{id}` ekleyin. Oluşturmak için POST, güncellemek için kimlikli adrese PATCH gönderin. Örneklerde P, T ve I değerlerini ürün, takım ve iş kimlikleriyle değiştirin. Takım kimliğini `GET /members` sonucundaki `teamId` alanından alın.

```http
POST /ai/v1/sprints
Content-Type: application/json

{"productId":"P","teamId":"T","name":"Sprint 1","goal":"Başvuru akışı","startDate":"2027-04-01","endDate":"2027-04-14","itemIds":["I"]}
```

- `itemIds` tüm kapsamı değiştirir. Sprintte aynı üründen en az bir iş bulunmalıdır. Liste sırası sprint sırasıdır. Sprint süresi 1–366 gündür.
- `GET /sprints/{id}/summary` açık sprint için iş sayılarını, bloke işleri ve takım kapasitesini verir. `PATCH /sprints/{id}` ile `{"closed":true}` gönderildiğinde kapanış kaydedilir. Özet artık kapanış anındaki iş durumlarını gösterir. Kapanan sprint düzenlenemez. Tamamlanmamış işler sonraki sprinte taşınabilir.

```http
POST /ai/v1/releases
Content-Type: application/json

{"productId":"P","name":"Nisan yayını","plannedDate":"2027-04-30","itemIds":["I"]}
```

- `PATCH /releases/{id}` ile planlanan tarihi değiştirirken `dateReason` gönderin. `Yayınlandı` durumu için `actualDate` gerekir. Geçerli durumlar OpenAPI sözleşmesinde listelenir.
- `GET /releases/{id}/readiness` kapsamı, açık ve bloke işleri gösterir. `allItemsDone` yalnızca dolu bir kapsamdaki tüm işler tamamlandığında doğru olur. Bu alan teknik yayın onayı vermez. Rota'da durumu değiştirmek harici bir dağıtım başlatmaz.
- Toplu işlemlerde `itemIds` içine önceki adımda oluşturulan işin `$ref` değerini ekleyebilirsiniz. İş ve teslimat kayıtları birlikte geri alınır.

Anahtar tanımsızsa veya 32–256 karakterlik biçime uymuyorsa API kapalıdır. ASCII harf, rakam ve `._~-` kullanılabilir. Portu ROTA_APP_PORT belirler. Origin başlığı taşıyan tarayıcı istekleri reddedilir. Erişimi kapatmak için Rota’yı kapatıp anahtarsız yeni bir oturumdan başlatın.

## Kapasite ve proje takvimi

Tüm yollar `/ai/v1` altında çalışır. Süreler dakika cinsindendir. İlk dört sorguya `?from=2027-04-01&to=2027-04-30` ekleyebilirsiniz. İki tarih de dahildir. Varsayılan aralık bugünden itibaren 30 gün, üst sınır 366 gündür.

| GET | Sonuç |
|---|---|
| `/capacity` | Tüm ekip için toplam, ayrılan ve boş süre ile ilk boş gün |
| `/calendar` | Hafta sonları, tatiller ve üye izinleri. İzin açıklamaları paylaşılmaz. |
| `/members/{id}/availability` | Günlük kapasite ve boş süre |
| `/members/{id}/workload` | Tüm projelerde iş başına ayrılan süre |
| `/plans/{id}/schedule` | İş ve faz tarihleri, öncüller, iş paketleri |
| `/plans/{id}/summary` | Tahmini bitiş, hedef sapması, hesaplanamayan iş sayısı ve efor |
| `/plans/{id}/risks` | Bloke olan, geciken, takvimlenemeyen veya kapasite için başka bir işle çakışan işler |

Bir açık iş takvimlenemiyorsa özetin `finish` alanı boş döner. `conflicts` aynı zaman dilimindeki diğer işlerin kimliklerini içerir. Motor çakışan işi sonraki boş zamana kaydırabilir.

## Bir değişikliği deneme ve uygulama

Önce `POST /plans/{id}/simulate` ile deneyin. Örnek, mevcut plana yeni bir öncül iş ekler ve mevcut bir işi ona bağlar. P, PLAN, M ve I yerine gerçek kimlikleri kullanın. `dependsOnIds` önceki listenin tamamını değiştirir. Korunacak bağımlılıkları da ekleyin.

```json
{
  "operations": [
    {
      "resource": "items",
      "ref": "analiz",
      "changes": {
        "productId": "P", "planId": "PLAN", "title": "Kapsamı netleştir",
        "group": "Hazırlık", "phases": {"analysis": {"memberId": "M", "minutes": 120}}
      }
    },
    {
      "resource": "items", "recordId": "I",
      "changes": {"dependsOnIds": ["$analiz"]}
    }
  ]
}
```

- Simülasyon `before` ve `after` içinde seçilen planın özetini, takvimini ve risklerini verir. Diğer planların yükü hesaba katılır. Değişiklikler kaydedilmez.
- `POST /batch/validate` aynı gövdeyle kayıt kurallarını denetler. Geçici kimlikleri saklamayın.
- `POST /batch/execute` güncel veride tüm adımları yeniden doğrular ve tek seferde kaydeder. Herhangi bir adım geçersizse paket uygulanmaz. Simülasyon kayıtları kilitlemez. Sonuçlar, aradaki değişikliklere veya eşit öncelikli işlerin sırasına göre farklılaşabilir.
- Bir pakette en fazla 50 adım ve 128 KiB kabul edilir. `recordId` yoksa kayıt oluşturulur. Önceki adımın `ref` değerini `recordId`, `planId` veya `dependsOnIds` içinde `$ad` olarak kullanın. İş paketi adını boş metinle, bağımlılıkları boş diziyle temizleyebilirsiniz.

## Geçmiş ve geri alma

Rota’da **Ayarlar → AI işlemleri** bölümünde tarih, işlem kimliği, kayıtlar ve değiştirilen alanlar görünür. Ayrıntılar için satırı açın. Uygunsa **İşlemi geri al** düğmesiyle paketin tamamını geri alabilirsiniz. Bu yerel ekran çalışma alanının tamamını gösterir.

Yazma isteklerine benzersiz bir `Idempotency-Key` başlığı ekleyebilirsiniz. Son 100 işlemde aynı anahtar varsa sunucu 409 ve önceki `operationId` değerini döndürür. 503 veya 504 alırsanız yeniden göndermeden önce kayıtları ve geçmişi kontrol edin.

`GET /operations` ve `GET /operations/{id}` zaman, etkilenen kayıt kimlikleri, alan adları ve `canUndo` bilgisini verir. İşlem geçmişi çalışma alanıyla saklanır. Geri alma kopyası yalnızca bellekte tutulur. Aynı oturumda, çalışma alanı değişmeden önce son AI işlemi bildirimdeki **Geri al** düğmesiyle veya gövdesiz `POST /operations/{id}/undo` ile geri alınabilir. Uygulama yeniden açıldığında geçmiş korunur ve geri alma kapanır.
