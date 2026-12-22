# Slack → ClickUp kurulum rehberi

[English README](../README.md) · [Örnek yapılandırma](../wrangler.toml.example)

**Önce arayüzü deneyin.** Depoyu ZIP olarak indirin, arşivi açın ve `preview.html` dosyasına çift tıklayın. **Paneli dene** örnek verilerle çalışır. **Marka ve kod** üzerinden ad, renk ve logo seçebilirsiniz. Özelleştirdiğiniz dosyayı herkese açık depoya eklemeyin.

Gerçek aktarım için yönetici bir kez kurulum yapar. Çalışanlar aynı adrese tarayıcıdan girer ve kendi hesaplarını bağlar. Bilgisayarlarına Python, Docker veya bir istemci kurmaları gerekmez.

## 1. Worker ve veritabanı

1. [Cloudflare panelinde](https://dash.cloudflare.com/) **Workers & Pages** bölümünden yeni bir Worker oluşturun. İlk kurulumda ayrı bir deneme ortamı kullanın.
2. Worker'ın HTTPS adresini kopyalayın. Örneğimizde `https://migration.example.org` yerine bu adresi kullanın. Sonuna eğik çizgi eklemeyin.
3. **D1** bölümünde bir veritabanı oluşturun. Worker'ın **Bindings** bölümünde D1 bağlantısı ekleyin. Değişken adını büyük harfle `DB` yapın, oluşturduğunuz veritabanını seçin. Worker tabloları gerektiğinde oluşturur.
4. **Settings → Triggers → Cron Triggers** bölümünde `*/15 * * * *` zamanlamasını kaydedin. Bu işlem her 15 dakikada bir temizlik yapar. Kendiliğinden mesaj göndermez.

## 2. Slack ve ClickUp bağlantıları

[Slack Apps](https://api.slack.com/apps) üzerinden kaynak çalışma alanı için bir uygulama oluşturun. **OAuth & Permissions → Redirect URLs** bölümüne `https://migration.example.org/callback/slack` ekleyip kaydedin. **User Token Scopes** alanına aşağıdaki izinleri girin.

```text
im:read
im:history
users:read
users:read.email
files:read
channels:read
channels:history
groups:read
groups:history
```

Grup DM ayarınıza göre aşağıdaki ek izinleri de tanımlayın. İzinleri değiştirdikten sonra Slack uygulamasını yeniden yetkilendirin ve kullanıcıların tekrar bağlanmasını sağlayın.

| ENABLE_GROUP_DMS | Ek kullanıcı izinleri | Sonuç |
| --- | --- | --- |
| `false` | Yok | Grup DM'leri kapalı |
| `list` | `mpim:read` | Gruplar listelenir. Varsayılan ayardır. |
| `true` | `mpim:read`, `mpim:history` | Grup önizlemesi ve aktarımı açık |

Slack uygulamasının **Basic Information** bölümündeki Client ID ve Client Secret değerlerini sonraki adım için hazır tutun.

ClickUp'ta çalışma alanı sahibi veya yöneticisi olarak **Avatar → Settings → Apps → Create new app** yolunu izleyin. Yönlendirme adresini `https://migration.example.org/callback/clickup` olarak kaydedin. Uygulamanın Client ID ve Client Secret değerlerini alın.

## 3. Cloudflare ayarları

Worker'da **Settings → Variables and Secrets** bölümünü açın. Aşağıdaki değerleri **Text** olarak girin. Örnek yapılandırmadaki yer tutucuları gerçek değerlerle değiştirin.

| Değişken | Girilecek değer |
| --- | --- |
| `APP_ORIGIN` | Worker'ın HTTPS adresi, örneğin `https://migration.example.org` |
| `SLACK_TEAM_ID` | Kaynak Slack çalışma alanının T ile başlayan kimliği |
| `CLICKUP_WORKSPACE_ID` | Hedef ClickUp çalışma alanının sayısal kimliği |
| `ALLOWED_EMAIL_DOMAIN` | İki platformda da kullanılacak tek e-posta alan adı, örneğin `example.org` |
| `MIGRATION_ADMINS` | Virgülle ayrılmış yönetici e-postaları. Boş bırakırsanız yönetici atanmaz. |
| `SLACK_CLIENT_ID`, `CLICKUP_CLIENT_ID` | İlgili OAuth uygulamasının Client ID değeri |
| `ENABLE_GROUP_DMS` | Yukarıdaki tablodan seçtiğiniz değer |
| `COMPANY_NAME`, `COMPANY_LOGO_URL`, `BRAND_COLOR` | İsteğe bağlı ad, güvenilir bir HTTPS görseli ve renk kodu, örneğin `#5941ce` |

**Secret** türünde dört ayrı değer ekleyin. `SLACK_CLIENT_SECRET` ve `CLICKUP_CLIENT_SECRET` ilgili uygulamadan gelir. `SESSION_SECRET` oturumları, `MIGRATION_KEY` kayıtlı yetkileri korur. Son ikisi için parola yöneticinizle birbirinden farklı, rastgele, en az 32 karakterlik değerler üretin. Alternatif olarak terminalde aşağıdaki komutu iki kez çalıştırıp her sonucu ayrı bir alana kaydedin.

```sh
openssl rand -hex 32
```

Anahtarları depoya, destek taleplerine veya ekran görüntülerine eklemeyin. `wrangler.toml.example` komut satırından kurulum için bir şablondur. Panel kullanıyorsanız bu dosyayı yüklemeniz gerekmez.

## 4. Yayımlama ve kontrol

Worker'da **Edit code** ile [worker.js](../worker.js) içeriğini yerleştirip **Deploy** seçin. İki test hesabıyla aşağıdaki adımları küçük ve izole bir çalışma alanında deneyin.

1. Slack ve ClickUp'a aynı iş e-postasıyla bağlanın. Önce kendinize yazdığınız üç deneme mesajını önizleyin. Hedefi kontrol edin, ardından aktarın.
2. İkinci kullanıcıya **DM yazar izni** verdirin. Bu izin yedi gün boyunca ortak birebir ve grup sohbetlerinde geçerlidir. Yalnızca seçtiğiniz tek sohbete özgü değildir. İki kullanıcının mesajlarının kendi ClickUp hesaplarından geldiğini kontrol edin.
3. Bir JPEG ve bir DOCX deneyin. Dosya başına 20 MiB, mesaj başına 10 ek sınırı vardır. Aynı mesajları yeniden önizleyin ve aktarılmış olarak işaretlendiklerini doğrulayın.
4. Kanal adlarını paylaşmak aktarım başlatmaz. Kaynak kanala izin verin, yazar taramasını çalıştırın ve uygun yazarların kanal izinlerini kontrol edin. Yönetici olarak hedef üyeleri doğrulayın. Aktarım sırasında sekmeyi açık tutun.
5. **İzni doğrula** mesaj göndermez. İzni kaldırarak sonraki aktarımın engellendiğini de kontrol edin. Çıkış yapmak yeni izinleri kendiliğinden iptal etmez.

ClickUp mesajı aktarım anında oluşturur. Paylaşılan sohbetlerde Slack'teki yazar ve tarih, mesaj metninin başında yer alır. Kendinize yazdığınız notlara bu başlık eklenmez.

## Sorun giderme ve güncelleme

- **redirect_uri hatası** alınırsa iki uygulamanın adreslerini `APP_ORIGIN` ve doğru `/callback/...` yoluyla birebir karşılaştırın.
- **İzin bekleniyor** görünüyorsa iki kullanıcı da hesap eşleşmesini ve ilgili DM ya da kanal iznini kontrol etsin. Giriş yapmak tek başına yazar izni vermez.
- **Teslim sonucu belirsizse** önce ClickUp'taki mesajı ve eklerini kontrol edin. Kayıtları silip yeniden göndermek kopya oluşturabilir.
- **Sürüm değiştirirken** önceki Worker kodunu ve ayarlarını koruyun. Aynı D1 bağlantısını ve anahtarları kullanın. Önceden şirkete özel sürüm kullandıysanız alan adı, çalışma alanı kimlikleri ve yönetici listesini ayrıca tanımlayın. Eski izinlerin süresi değişmez. Gerekirse izni kaldırıp yeniden verin.
- **Geri dönüşte** aktarımları durdurun ve önceki uyumlu Worker sürümüne dönün. Kod değişikliği ClickUp'a ulaşmış mesajları geri almaz.

### Resmî belgeler

[Cloudflare D1](https://developers.cloudflare.com/d1/get-started/) · [Gizli değerler](https://developers.cloudflare.com/workers/configuration/secrets/) · [Cron](https://developers.cloudflare.com/workers/configuration/cron-triggers/) · [Slack OAuth](https://docs.slack.dev/authentication/installing-with-oauth/) · [ClickUp OAuth](https://developer.clickup.com/docs/authentication)
