# Slack → ClickUp kurulum ve geçiş rehberi

[English README](../README.md) · [Örnek yapılandırma](../wrangler.toml.example) · [Veri güvenliği](../SECURITY.md)

**Önce arayüzü deneyin.** Depoyu ZIP olarak indirin, arşivi açın ve `preview.html` dosyasına çift tıklayın. Üst çubuktan giriş ekranı, çalışan, geçiş sorumlusu ve geçiş bitince görünümleri arasında geçebilirsiniz. **Marka ve kod** ile ad, renk ve logo seçip kendi `worker.js` dosyanızı indirebilirsiniz. Özelleştirdiğiniz dosyayı herkese açık depoya eklemeyin.

Yönetici kurulumu bir kez yapar. Çalışanlar aynı adrese tarayıcıdan girer ve kendi hesaplarını bağlar, bilgisayarlarına bir şey kurmaları gerekmez.

## 1. Worker ve veritabanı

> **Workers Paid planı gerekir.** Ücretsiz planda tek çalıştırmada 50 dış istek ve 50 D1 sorgusu sınırı vardır, aktarım bu sınıra takılır.

1. [Cloudflare panelinde](https://dash.cloudflare.com/) **Workers & Pages** bölümünden yeni bir Worker oluşturun. İlk kurulumda ayrı bir deneme ortamı kullanın.
2. Worker'ın HTTPS adresini kopyalayın. Aşağıdaki örneklerde `https://migration.example.org` yerine bu adresi kullanın. Sonuna eğik çizgi eklemeyin.
3. **D1** bölümünde bir veritabanı oluşturun. Worker'ın **Bindings** bölümünde D1 bağlantısı ekleyin, değişken adını büyük harfle `DB` yapın. Worker tabloları kendisi oluşturur.
4. **Settings → Triggers → Cron Triggers** bölümüne `* * * * *` ekleyin. Başlattığınız aktarımlar bu görevle, sayfa kapalıyken de dakikada bir ilerler. Cron değişikliğinin yayılması 15 dakika sürebilir. Panel, görevin çalışmadığını veya seyrek çalıştığını fark ederse uyarır.

## 2. Slack ve ClickUp bağlantıları

[Slack Apps](https://api.slack.com/apps) üzerinden kaynak çalışma alanı için bir uygulama oluşturun. Uygulamayı dağıtıma açmayın (**Manage Distribution** kapalı kalsın). Slack, dağıtıma açık olup Marketplace onayı olmayan uygulamalarda geçmiş okumayı dakikada bir isteğe ve istek başına 15 mesaja düşürür, aktarım günlerce uzar.

**OAuth & Permissions → Redirect URLs** bölümüne `https://migration.example.org/callback/slack` ekleyip kaydedin. **User Token Scopes** alanına aşağıdaki izinleri girin. Hepsi okuma iznidir.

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

Grup DM'leri için ayarınıza göre ek izin tanımlayın. İzinleri değiştirince uygulamayı yeniden yetkilendirin, kullanıcılar da yeniden bağlansın.

| ENABLE_GROUP_DMS | Ek kullanıcı izinleri | Sonuç |
| --- | --- | --- |
| `false` | Yok | Grup DM'leri kapalı |
| `list` | `mpim:read` | Gruplar yalnızca listelenir. Varsayılan ayardır. |
| `true` | `mpim:read`, `mpim:history` | Grup DM'leri taşınabilir |

Slack uygulamasının **Basic Information** bölümündeki Client ID ve Client Secret değerlerini not edin.

ClickUp'ta çalışma alanı sahibi veya yöneticisi olarak **Avatar → Settings → Apps → Create new app** yolunu izleyin. Yönlendirme adresini `https://migration.example.org/callback/clickup` olarak kaydedin, Client ID ve Client Secret değerlerini alın.

## 3. Cloudflare ayarları

Worker'da **Settings → Variables and Secrets** bölümünü açın. Aşağıdaki değerleri **Text** olarak girin.

| Değişken | Girilecek değer |
| --- | --- |
| `APP_ORIGIN` | Worker'ın HTTPS adresi, örneğin `https://migration.example.org` |
| `SLACK_TEAM_ID` | Slack çalışma alanının T ile başlayan kimliği |
| `CLICKUP_WORKSPACE_ID` | ClickUp çalışma alanının sayısal kimliği |
| `ALLOWED_EMAIL_DOMAIN` | İki platformda da kullanılan tek e-posta alan adı, örneğin `example.org` |
| `EMAIL_ALIASES` | İsteğe bağlı. Slack'te kişisel adresiyle kayıtlı olanların şirket adresi: `ad@mail.example.com=ad@example.org`. Birden fazlaysa virgülle ayırın. |
| `MIGRATION_ADMINS` | Virgülle ayrılmış yönetici e-postaları. Kanal aktarımlarını başlatır ve izler, bekletilen kanallar için karar verirler. Boşsa yönetici yoktur. |
| `MIGRATION_OWNER` | Geçiş sorumlusunun e-postası. Yönetici listesinde de olmalıdır. |
| `SLACK_CLIENT_ID`, `CLICKUP_CLIENT_ID` | İlgili uygulamanın Client ID değeri |
| `ENABLE_GROUP_DMS` | Yukarıdaki tablodan seçtiğiniz değer |
| `MESSAGE_LANGUAGE` | Taşınan her mesajın başındaki satırın dili, `tr` veya `en`. Boşsa Türkçe. Bu satırı bütün şirket okuduğu için ilk aktarımdan önce seçin. |
| `COMPANY_NAME`, `COMPANY_LOGO_URL`, `BRAND_COLOR` | İsteğe bağlı ad, güvenilir bir HTTPS görseli ve renk kodu, örneğin `#5941ce`. Logo varsa başlıkta adın yerini alır, ad tarayıcı sekmesinde görünür. Renk düğmelerde ve bağlantılarda kullanılır. |

Arayüz Türkçe ve İngilizcedir. Tarayıcısının dili Türkçe olan kişide Türkçe, diğerlerinde İngilizce açılır. Herkes üst çubuktan değiştirebilir, seçim o tarayıcıda kalır.

Kişi listesini, kayıtları, izin verilmemiş kanalları ve taşınamayan mesajların listesini **yalnızca geçiş sorumlusu** görür. Tek yönetici varsa sorumlu odur. Birden fazla yönetici varken `MIGRATION_OWNER` boşsa bu görünümler herkese kapalıdır. Sorumlu dahil hiç kimse panelde mesaj metni görmez.

**Secret** türünde dört değer ekleyin: `SLACK_CLIENT_SECRET`, `CLICKUP_CLIENT_SECRET`, `SESSION_SECRET` ve `MIGRATION_KEY`. Son ikisi için birbirinden farklı, rastgele, en az 32 karakterlik değerler üretin.

```sh
openssl rand -hex 32
```

Anahtarları depoya, destek taleplerine veya ekran görüntülerine eklemeyin. `wrangler.toml.example` komut satırından kurulum içindir, panel kullanıyorsanız gerekmez.

## 4. Yayımlama ve deneme

Worker'da **Edit code** ile [worker.js](../worker.js) içeriğini yerleştirip **Deploy** seçin. Gerçek kanallara geçmeden önce bir deneme kanalıyla şunları görün.

1. İki kişi Slack ve ClickUp hesabını aynı iş e-postasıyla bağlasın. İkisi de deneme kanalına izin versin.
2. Kanalda birkaç mesaj, bir yanıt dizisi, bir JPEG, bir PDF ve gizli olmayan bir örnek anahtar olsun. Aktarımı başlatın ve sayfayı kapatın.
3. ClickUp'ta yazarları, yanıtları, ekleri ve anahtarın harfi harfine geldiğini kontrol edin.
4. Slack'e yeni bir mesaj yazın, kanalın ayrıntılarından **Yeni mesajları al** deyin. Yalnızca yeni mesaj gelmelidir.
5. Bir kişinin iznini kaldırın ve yeni mesajının taşınmadığını görün.

## 5. Geçişi yürütme

1. **Duyurun.** Genel bakış ve Kişiler sekmelerindeki hatırlatma metinlerini kopyalayıp paylaşabilirsiniz. Metin, sayfanın açık olduğu dilde kopyalanır. Taşınan her mesaj ClickUp'ta yeni mesaj sayılır. Çalışanlardan geçiş boyunca sohbet bildirimlerini sessize almalarını isteyin. ClickUp bağlanırken **DM izni ver** ve **Özel kanallarımın adlarını geçiş sorumlusuyla paylaş** kutuları seçili gelir. İşareti kaldıran o izin olmadan bağlanır, ikisi de sonradan **İzinler** sekmesinden verilip kaldırılabilir. Duyurunuzda bunu yazın. Kanal izni ayrıca verilir, [bağlı üyeler adına siz de verebilirsiniz](#bağlı-üyeler-adına-izin).
2. **Kapsamı tamamlayın.** Kanallar sekmesinin altındaki **Henüz izin verilmemiş kanallar** listesi, Slack'te kalacak kanalları gösterir. Üyesi olduğunuz kanallara kendiniz izin verebilirsiniz. Üyesi olmadığınız özel kanallar, bir üye kanal adlarını paylaşırsa görünür. ClickUp'ta aynı adlı kanalı olanlar listede işaretlidir. Slack'te arşivlenmiş kanalları yalnızca yönetici ekler: **Arşivdekileri göster** deyip kanalın yanındaki **Ekle** düğmesine basın. Üyesi olmadığınız özel kanalları [üyeleri adına ekleyebilir veya üyelerinden isteyebilirsiniz](#kimsenin-izin-vermediği-özel-kanallar).
3. **Gereksizleri ayıklayın.** Henüz hiçbir mesajı taşınmamış kanalların satırında son mesajın tarihi ve göndereni yazar. Ayrıntılarda ve **Başlat** penceresinde Slack'teki son 5 mesajın tarihi ve göndereni yeniden eskiye sıralanır, uygulamalar ayrıca belirtilir. Kanala artık gerek yoksa aynı yerden **Kapsam dışına al** deyin. Liste son taramaya aittir, ayrıntılardaki **Geçmişi yeniden tara** ile yenilenir. Kimsenin izin vermediği kanallar okunmadığı için onlarda bu bilgi yoktur.
4. **Başlatın.** Taraması biten kanallar **Hazır** görünür. Topluca başlatabilirsiniz, pencerede en uzun süredir yazılmayan kanallar üstte durur. İzni eksik yazarı olan kanal bekler, izin gelince kendiliğinden sürer. Tek tek beklemek istemezseniz [bağlı üyeler adına izin verebilirsiniz](#bağlı-üyeler-adına-izin). Hiç bağlanmayanlar için kanalın ayrıntılarındaki **İzin vermeyenleri bekleme** seçeneğini veya **İzin bekleyen** listesindeki **İzin beklemeden taşı** düğmesini kullanın. Aktarım bitmeden önce geçmiş bir kez daha okunur, beklerken veya taşınırken yazılanlar da gelir. Vazgeçtiğiniz aktarımı [iptal edebilirsiniz](#bir-aktarımı-iptal-etme).
5. **Bekletilenler için karar verin.** Slack'te arşivlenmiş veya ClickUp'ta zaten mesajı olan kanallar varsayılan olarak taşınmaz. [Ayrıntısı aşağıda](#varsayılan-olarak-taşınmayan-kanallar).
6. **Karar bekleyenleri çözün.** Panel, kendi çözemediği durumları ayrı bir listede ve ne yapılacağıyla birlikte gösterir.
7. **Slack'i yazmaya kapatın**, ardından Genel bakış'taki **Son eşitleme** ile biten kanallarda yeni mesajları alın. Yalnızca eksikler taşınır. İzinler 7 gün sürdüğü için kapanış tarihini buna göre seçin, süresi dolan izinler yeniden istenir.
8. **Slack'i kapatmaya hazır mıyız?** listesindeki satırlar tamamlanınca Slack'ten yönetici olarak bir dışa aktarım da alıp saklayın, sonra planı kapatın. Slack planını geçiş bitmeden düşürmeyin, eski mesaj ve dosyalar gizlenir.
9. **Temizleyin.** Slack uygulamasını ve ClickUp OAuth uygulamasını silin, Worker'ın secret değerlerini kaldırın. D1 veritabanını yeniden aktarım ihtimali bitene kadar saklayın, içindeki teslim kayıtları kopya oluşmasını önler. Sonra onu da silin.

## Bağlı üyeler adına izin

Slack ve ClickUp kanal bazında izin istemez, bu kuralı araç koyar. Geçiş sorumlusu, hesabını bağlamış ve herhangi bir izni süren yazarlar adına kanal iznini verebilir: **Genel bakış** veya **Kanallar** sekmesindeki **Bağlı üyeler adına izin ver**. Varsayılan olarak kapalıdır.

- Mesajlar yine yazanın kendi ClickUp hesabından gider. Bunun için DM izniyle veya başka bir kanal izniyle saklanan ClickUp erişimi kullanılır.
- Bütün kanallar, yeni eklenenler ve sonradan bağlananlar için geçerlidir. Bir kanalı ayrıntılarındaki aynı adlı seçenekle hariç tutabilir veya yalnızca tek kanalda açabilirsiniz.
- Kanalı okumak için bir üyesinin Slack erişimi gerekir. Kimsenin izin vermediği özel kanallar [aşağıda](#kimsenin-izin-vermediği-özel-kanallar) anlatılıyor. Özel sohbetleri etkilemez.
- Hiçbir iznin süresi uzamaz. Süresi dolan veya hiç bağlanmamış kişi adına izin verilemez, çünkü ClickUp mesajı yalnızca gönderen hesaptan kabul eder.
- Herkes adına izin verilen kanalları **İzinler** sekmesinde görür, birini veya hepsini reddedebilir. Kendisinden istenen kanalları siz açmadan önce de aynı yerden reddedebilir. Ret bir sonraki mesajdan itibaren geçerlidir. Birinin reddettiği veya iznini kaldırdığı kanala onun adına izin verilmez.
- Açtığınızda giriş ekranı bunu yeni bağlananlara yazar, kayıtlar hangi kanalda kimin için kullanıldığını gösterir.

**Önce ekibinize haber verin** ve reddetmek isteyenlere zaman tanıyın, açtığınızda bekleyen kanallar bir dakika içinde sürer. Çalışanlar bağlanırken neyin taşınacağını kendilerinin seçeceğini okudu. Bilgilendirmenin yeterli olup olmadığını, çalışanlarınızın bulunduğu ülkelerin veri koruma kuralları açısından sorumlu kişiye sorun.

## Kimsenin izin vermediği özel kanallar

Slack, özel bir kanalı yalnızca üyesine okutur. **Hesap bağlamak kimsenin Slack erişimini saklamaz.** Erişim, kişi bir kanala izin verdiğinde veya sohbet aktarımı başlattığında 7 günlüğüne şifreli saklanır. **Henüz izin verilmemiş kanallar** listesinde üyesi olmadığınız kanalların yanında iki düğmeden biri çıkar:

- **Üyesi adına izin ver:** Bağlı bir üyesinin erişimi kayıtlıdır. Kanal onunla hemen taranır, tarama bitince diğerleri gibi başlatırsınız. Bunun için bağlı üyeler adına izin açık olmalı.
- **Üyelerinden iste:** Kayıtlı erişim yoktur. İstek, kanal adlarını paylaşmış üyelerin **Genel bakış** sekmesinde çıkar ve hatırlatma metni kopyalanır. Birinin izin vermesi yeterlidir. Üyelerden biri başka bir kanala izin verir veya sohbet aktarımı başlatırsa kanal kendiliğinden açılır.

Bu yolla açılan izin, erişimin alındığı izinle birlikte biter. Üye bunu **İzinler** sekmesinde görür ve reddedebilir. O zaman başka bir bağlı üyenin erişimi denenir. Kanalın içeriğini siz de görmezsiniz. Kayıtlarda hangi kanalın kimin erişimiyle okunduğu yazar.

## Varsayılan olarak taşınmayan kanallar

Henüz hiçbir mesajı taşınmamış bir kanal iki durumda **Bekletilen** listesine düşer.

- Kanal Slack'te arşivlenmiştir.
- ClickUp'ta aynı adlı veya adı çok benzeyen bir kanal vardır ve içinde mesaj bulunur. Kanal daha önce başka bir araçla taşınmış olabilir.

Satırda iki taraftaki mesaj sayısı yan yana durur. ClickUp'taki sayıya yanıtlar dahildir, Slack'teki sayıya sistem kayıtları dahil değildir. **Karar ver** penceresi iki tarafın ilk ve son mesaj tarihini ve Slack'teki son 5 mesajın gönderenlerini de gösterir. Sayılar birbirine yakınsa kanal büyük olasılıkla zaten taşınmıştır.

- **Yine de taşı** aktarımı başlatır. Slack'teki mesajlar ClickUp'taki aynı adlı kanala, oradakilerin altına eklenir. Başka bir yere gitmelerini istiyorsanız önce ayrıntılardan **Hedefi seç** deyin.
- **Kapsam dışına al** kanalı Slack'te bırakır. Hiçbir şey seçmezseniz de kanal Slack'te kalır, geçişin tamamlanmasını engellemez.
- **Sayıları yenile** ayrıntılardadır ve iki tarafı baştan sayar.

Karar verilene kadar kimseden bu kanal için izin istenmez. Daha önce verilmiş izinler geçerli kalır. Arşivdeki bir kanalı yönetici listeye kendisi eklediyse arşivde olması yeniden sorulmaz. Aktarımı başlamış kanallar etkilenmez, bu yüzden kanalları Slack'te taşındıktan sonra arşivleyin.

## Bir aktarımı iptal etme

**Duraklat** aktarımı olduğu yerde bekletir, **İptal et** sona erdirir ve kanalı **Kapsam dışı** listesine alır. Düğme, süren ve duraklatılmış aktarımların satırında, izin veya karar bekleyenlerin ayrıntılarındadır. **Süren**, **İzin bekleyen** ve **Karar bekleyen** listelerinde hepsini birlikte iptal edebilirsiniz.

- Taşınmış mesajlar ClickUp'ta kalır, sıradakiler taşınmaz. Araç ClickUp'tan hiçbir şey silmez. Taşınanları da istemiyorsanız ve kanalda başka yazışma yoksa kanalı ClickUp'ta silin.
- Bu kanal için kimseden izin istenmez. Verilmiş izinler geçerli kalır, yalnızca üyesi adına açılan erişim kapanır.
- Fikriniz değişirse **Kapsam dışı** listesinde **Kapsama al** deyin. Kanal yeniden taranır, başlattığınızda kaldığı yerden sürer ve hiçbir mesaj iki kez gönderilmez.
- Daha önce bitmiş bir kanalda **Yeni mesajları al** sürerken iptal ederseniz kanal **Biten** listesinde kalır, yalnızca yeni mesajların aktarımı durur.
- Özel sohbetin aktarımını yalnızca başlatan kişi **Sohbetler** sekmesinden iptal edebilir. Sohbet **Taşınmayı bekleyenler** listesine döner, yeniden seçilene kadar taşınmaz. Sohbetteki başka biri de aynı sohbeti taşıyorsa onun aktarımı sürer.

## Bir kanalı baştan taşıma

Eksik veya yanlış taşınan bir kanalı baştan taşıyabilirsiniz.

1. Kanalı ClickUp'ta silin.
2. Paneli açın. Silinen kanallar birkaç saniye içinde **Karar bekleyen** listesine düşer. **Baştan taşı** deyin, birden fazlaysa üstteki düğmeyle hepsini birlikte başlatın.
3. Slack geçmişi yeniden okunur ve bütün mesajlar yeni kanala gönderilir. İzinleri süren yazarların bir şey yapması gerekmez, süresi dolan izinler yeniden istenir.

- ClickUp silinen kanalı 30 gün çöp kutusunda tutar. Aynı adla yeni kanal açılamazsa panel bunu yazar. Eski kanalı çöp kutusundan kalıcı olarak silin, aktarım birkaç dakika içinde kendiliğinden sürer.
- Kanal ClickUp'ta duruyorsa **Baştan taşı** düğmesi kanalın ayrıntılarındadır. İçinde mesaj varsa panel uyarır, çünkü mesajlar orada iki kez görünür.
- Sildiğiniz kanalı ClickUp'ta hiç istemiyorsanız ayrıntılardan **Kapsam dışına al** deyin.
- Şirketten ayrılmış biriyle olan sohbetin arşiv kanalı da baştan taşınabilir. Bunu sohbetin sahibi **Sohbetler** sekmesinden yapar. Birebir ve grup sohbetlerinde bu seçenek yoktur.

## Ne taşınır, ne taşınmaz

- Mesaj metni süzülmez. Anahtarlar, şifreler, kart ve seri numaraları olduğu gibi gider. Anahtarlar için geçiş, yenileme fırsatıdır.
- Herkesin mesajı kendi ClickUp hesabından gönderilir. Metnin başında Slack'teki yazar ve tarih yer alır. Mesajlar çevrilmez. ClickUp'ın gösterdiği tarih aktarım anıdır, geçmiş tarihle mesaj gönderilemez.
- Şirketten ayrılan, ClickUp hesabı olmayan veya kanalın üyesi olmayan yazarların mesajları, kanala izin veren bir üyenin hesabından **Slack arşivi** başlığıyla gönderilir.
- Yanıtlar ClickUp'ta da yanıt olarak kalır. İletilen mesajlar alıntı, Drive gibi dış dosyalar bağlantı olarak gelir.
- Dosya başına 500 MiB, mesaj başına 10 ek sınırı vardır. ClickUp planınızın dosya ve depolama sınırı daha düşükse o geçerlidir. Taşınamayan dosya aktarımı durdurmaz, kontrol listesine düşer.
- Slack'te arşivlenmiş veya ClickUp'ta zaten mesajı olan kanallar, yönetici karar vermeden taşınmaz.
- Uygulama mesajları varsayılan olarak taşınmaz, yanıt almış olanlar taşınır. Kanal ayrıntılarından hepsini açabilirsiniz.
- Emoji tepkileri, sabitlenenler, düzenleme geçmişi ve Slack sistem kayıtları taşınmaz.
- Hız ClickUp planına bağlıdır. Free, Unlimited ve Business planlarında hesap başına dakikada 100 istek kabul edilir. Aktarım kota dolunca bekler ve kendiliğinden sürer.

## Özel kanallar ve sohbetler

- Özel kanal yalnızca özel bir ClickUp kanalına gider. Hedefte Slack kanalının üyesi olmayan tek bir hesap varsa aktarım başlamaz.
- Herkese açık hedef kanalda şirket dışından hesap varsa aktarım durur, geçiş sorumlusu onaylamadan sürmez.
- Birebir ve grup sohbetlerini yalnızca katılımcıları başlatabilir. ClickUp'ta aynı kişilerle açılan sohbete gider. Karşı taraf şirkette değilse, yalnızca taşıyan kişinin gördüğü bir arşiv kanalı açılır. Aktarım başladıktan sonra ayrılan olursa kalan mesajlar aynı sohbete gider.
- Yöneticiler, izin verilmiş kanallarda yazarların adını ve son 5 mesajın kimden, ne zaman geldiğini görür, metnini görmez. Özel sohbetlerin ne adını ne içeriğini görür. Geçiş sorumlusu kişi başına sayıları görür.

## 2.x sürümünden yükseltme

1. Süren aktarımları durdurun ve önceki `worker.js` ile ayarları saklayın.
2. Aynı D1 bağlantısını, `SESSION_SECRET` ve `MIGRATION_KEY` değerlerini koruyun. Daha önce taşınmış mesajlar yeniden gönderilmez. Eski sürümün "gönderim sonucu belirsiz" diye bıraktığı mesajlar ClickUp'ta aranır, gerçekten gitmemiş olanlar gönderilir.
3. `MIGRATION_OWNER` ekleyin, cron'u `* * * * *` yapın, yeni `worker.js` dosyasını yayımlayın.
4. Herkes bir kez yeniden giriş yapar. Eski kanal izinleri kendi süresi ve koşuluyla geçerlidir, sahibinin onay anına kadar yazdıklarını kapsar. Kanal bu izinle okunmaz, çünkü sonradan yazılanlar eksik kalırdı. Kanal başına bir üyenin izni yenilemesi yeterlidir: **Kanallar** sekmesindeki izin düğmesi veya **İzinler → Yenile**.
5. **Geri dönüş için** aktarımları duraklatın, önceki `worker.js` dosyasını yayımlayın ve cron'u eski hâline getirin. ClickUp'a ulaşmış mesajlar geri alınmaz.

## 3.x sürümleri arasında yükseltme

Yeni `worker.js` içeriğini **Edit code** ile yerleştirip **Deploy** seçin. Ayarlar, D1 ve cron aynı kalır, kimsenin yeniden giriş yapması gerekmez.

3.2.1, daha önce eski koşullu (2.x) izinle okunmuş olabilecek kanalları ilk açılışta bir kez baştan okur.

- Süren aktarımlar birkaç dakika sonra kendiliğinden devam eder.
- Bitmiş bir kanalda eksik mesaj çıkarsa kanal **Hazır** görünür, siz başlatırsınız. Çıkmazsa yeniden **Bitti** olur.
- Yalnızca eski izni olan kanallar **İzin bekliyor** görünür. Erişiminiz olanlara Genel bakış'tan veya **Kanallar** sekmesinden topluca izin verebilirsiniz. Diğerleri için daha önce izin vermiş üyelerden kendi sayfalarında istenir, kim olduklarını geçiş sorumlusu **Kişiler** sekmesinde görür.

3.2.2'den itibaren DM izni ve özel kanal adlarının paylaşımı bağlanırken seçili gelir. Daha önce bağlanmış olanlar bunları **İzinler** sekmesinden verebilir veya çıkış yapıp yeniden bağlanabilir.

3.3.0, hazır olan veya izin bekleyen ve henüz hiçbir mesajı gitmemiş kanalları birkaç dakika içinde bir kez kontrol eder. Slack'te arşivlenmiş veya ClickUp'ta zaten mesajı olanlar **Bekletilen** listesine geçer, daha önce başlatmış olsanız da. Verilmiş izinler, oturumlar ve mesajı gitmeye başlamış aktarımlar etkilenmez.

3.4.0'ın gösterdiği son mesajlar önceki taramalardan gelir. Yeniden tarama veya yeni izin gerekmez.

3.5.0'daki bağlı üyeler adına izin, siz açana kadar kapalıdır. Verilmiş izinler, süreleri ve süren aktarımlar değişmez.

3.6.0'da kimsenin izin vermediği özel kanalları siz ekleyene kadar hiçbiri okunmaz. 3.5.0'a dönerseniz eklediğiniz kanallar, erişimin alındığı izin bitene kadar okunmaya devam eder.

3.7.0 başlatılmış aktarımları iptal etmeyi ekler. Süren aktarımlar ve verilmiş izinler değişmez. Taraması duraklatılmış bir kanalda **Devam ettir** artık yalnızca taramayı sürdürür, aktarımı siz başlatırsınız. 3.6.0'a dönerseniz iptal edilmiş sohbetler orada yeniden başlatılamaz.

## Sorun giderme

- **redirect_uri hatası:** İki uygulamanın adreslerini `APP_ORIGIN` ve doğru `/callback/...` yoluyla birebir karşılaştırın.
- **Slack [S6], şirket hesabınla giriş yap:** Kişi Slack'te başka bir adresle kayıtlıdır. [Slack'teki adresini düzeltin](https://slack.com/help/articles/360002069588-Fix-and-prevent-duplicate-accounts) veya `EMAIL_ALIASES` değişkenine iki adresini yazın. Verilmiş izinler etkilenmez. Kişinin mesajı olan kanallar artık arşivden göndermek yerine onun iznini bekler.
- **İzin bekleniyor:** Kanalın ayrıntılarında kimin beklendiği yazar. Giriş yapmak kanal izni vermez.
- **Bekletiliyor:** Kanal Slack'te arşivlenmiştir veya ClickUp'ta zaten mesajı vardır. [İki sayıya bakıp karar verin](#varsayılan-olarak-taşınmayan-kanallar).
- **Bir çalışan, kanalını İzinler sekmesinde bulamıyor:** Kanal Slack'te arşivlenmiştir. Kanallar sekmesinin altındaki listeden siz ekleyin, sayfasını yenileyince görür.
- **İzni eski koşullarla verilmiş:** 2.x'te verilen izin onaydan sonra yazılanları kapsamaz, bu yüzden kanal okunmaz. Kanala erişiminiz varsa satırdaki **Kanala izin ver** yeterlidir. Yoksa daha önce izin vermiş bir üyesi yenilemelidir, **Kişiler** sekmesinden hatırlatabilirsiniz.
- **Listede "DM" adlı bir kanal var:** Gerçek bir kanal değildir, özel sohbet aktarımlarını etkilemez. 3.2.2 ve öncesinde veritabanına bir an ulaşılamayınca oluşabiliyordu. 3.2.3 onu kendiliğinden kaldırır, daha eski sürümde **Kapsam dışına al** yeterlidir.
- **Hedefi seç:** ClickUp'ta aynı adda birden fazla kanal, farklı gizlilikte bir kanal veya göremediğiniz bir kanal vardır. Doğru hedefi ayrıntılardan seçin.
- **ClickUp'taki kanalı silinmiş:** Daha önce taşınan mesajlar kanalla birlikte silinmiştir. [Baştan taşıyın](#bir-kanalı-baştan-taşıma) veya kapsam dışına alın. **Yeni mesajları al** ve **Geçmişi yeniden tara** daha önce gönderilenleri yeniden göndermez.
- **Art arda 8 mesaj taşınamadı:** Aktarım güvenlik için durur. Kontrol listesinde nedeni görün, düzeltince sürdürün.
- **Gönderildi mi belli değil:** ClickUp yanıtı kaybolmuş ve mesaj aranınca bulunamamıştır. ClickUp'a bakıp **ClickUp'ta var** veya **Yok, yeniden gönder** deyin.
- **Teknik ayrıntı:** Kayıtlar sekmesini süzün veya CSV indirin. Cloudflare'de **Observability → Logs** yalnızca hata kodlarını tutar, ad ve kanal yazmaz.

### Resmî belgeler

[Workers sınırları](https://developers.cloudflare.com/workers/platform/limits/) · [D1 sınırları](https://developers.cloudflare.com/d1/platform/limits/) · [Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/) · [Secret değerler](https://developers.cloudflare.com/workers/configuration/secrets/) · [Slack OAuth](https://docs.slack.dev/authentication/installing-with-oauth/) · [Slack istek sınırları](https://docs.slack.dev/apis/web-api/rate-limits/) · [ClickUp istek sınırları](https://developer.clickup.com/docs/rate-limits) · [ClickUp OAuth](https://developer.clickup.com/docs/authentication)
