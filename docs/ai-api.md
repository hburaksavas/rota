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

Anahtarı bilen istemci tüm listeleri okuyabilir ve izin verilen alanları onaysız değiştirebilir. API ekleri, açıklamaları ve notları sunmaz. Anahtar yalnızca AI uçlarını korur. Bilgisayardaki diğer süreçlere karşı çalışma alanını yalıtmaz.

Anahtar tanımsızsa veya 32–256 karakterlik biçime uymuyorsa API kapalıdır. ASCII harf, rakam ve `._~-` kullanılabilir. Portu ROTA_APP_PORT belirler. Origin başlığı taşıyan tarayıcı istekleri reddedilir. Erişimi kapatmak için Rota’yı kapatıp anahtarsız yeni bir oturumdan başlatın.
