KINGTEAM WORKERS - KURULUM

Bu proje Cloudflare Workers + Static Assets için hazırlanmıştır.

DOSYA YAPISI
- src/index.js       Worker ve Steam OpenID giriş sistemi
- public/index.html  KINGTEAM mevcut site tasarımı
- public/*.png/webp/svg görseller
- wrangler.jsonc     Cloudflare yapılandırması
- package.json       Wrangler komutları

GITHUB'A YÜKLEME
ZIP'in içindeki dosya ve klasörleri depo ana dizinine yükleyin. ZIP dosyasını ZIP olarak yüklemeyin.
Önemli: src ve public klasörleri depo kökünde olmalı; src/public adlı iç içe klasör olmamalı.

CLOUDFLARE
Workers & Pages > kingteam-workers > Settings > Variables and Secrets bölümünde:
1) KINGTEAM_SESSION_SECRET adında Secret oluşturun. En az 32 karakterlik rastgele bir değer kullanın. Bu değeri kimseyle paylaşmayın.
2) STEAM_API_KEY adında Secret oluşturun (isteğe bağlı; Steam profil adı/avatarı için). Steam Web API anahtarı: https://steamcommunity.com/dev/apikey
Secret ekledikten sonra yeniden deploy edin.

DOMAIN
Workers & Pages > kingteam-workers > Settings > Domains & Routes > Add > Custom Domain.
Alan adınız Cloudflare DNS üzerinde olmalı. İstediğiniz alan adını buradan ekleyin.

STEAM GİRİŞİ
Giriş adresi /api/auth/steam, callback /api/auth/steam/callback şeklindedir. OpenID dönüş adresi otomatik oluşturulur; sabit callback URL tanımlamanız gerekmez.

ÖNEMLİ SINIRLAR
Bu paket Steam ile giriş/oturum ve statik site sunumunu çalıştıracak altyapıyı içerir. KCoin bakiyesi, gerçek ödeme, VIP satın alma, sunucu canlı istatistikleri, görev doğrulama ve formlar için ayrıca güvenli bir veritabanı/iş mantığı ve ilgili servis entegrasyonları gerekir. Ön yüzün görünmesi bu özelliklerin gerçek işlem yaptığı anlamına gelmez.

GELİŞTİRME
npm install
npm run dev
npm run deploy


ORTAK OYUNCU/KLAN İLANLARI - ZORUNLU CLOUDFLARE AYARI
1) Cloudflare > Workers & Pages > works-kgteam > Settings > Bindings.
2) Add binding > KV namespace seç.
3) Variable name / Binding name: KINGTEAM_SESSIONS
4) Daha önce oluşturduğun KINGTEAM_SESSIONS KV namespace'ini seç ve kaydet.
5) Worker'ı yeniden deploy et.
İlanlar Steam ile giriş yapan kullanıcılar arasında ortak tutulur. İlanı yalnızca oluşturan Steam hesabı silebilir.

Steam ilan profili: Steam ile giriş zorunludur. Rust saatleri Steam Web API üzerinden okunur; Steam profilindeki oyun ayrıntıları gizliyse 'Gizli veya alınamadı' görünür. STEAM_API_KEY Worker Secret olarak tanımlı olmalıdır.


ACİL İLAN 404 DÜZELTMESİ
Önceki pakette public/index.html güncellenmiş, ancak Cloudflare Worker'daki /api/ads rotası canlıya alınmamış. Bu nedenle tarayıcı /api/ads isteğinde HTTP 404 alıyordu.
Bu pakette hem public/index.html hem de src/index.js birlikte bulunur.
GitHub deposunda:
- public/index.html dosyasını pakettekiyle değiştirin.
- src/index.js dosyasını pakettekiyle değiştirin.
Ardından Cloudflare Worker için yeniden deploy edin.
Cloudflare Settings > Bindings altında:
- Static Assets binding: ASSETS (mevcut ayarı koruyun)
- KV namespace binding adı: KINGTEAM_SESSIONS
Bu KV binding mevcut namespace'inize bağlı olmalı. Eksikse /api/ads bu kez 503 ile açık hata döndürür.
Deploy sonrası kontrol:
- https://works-kgteam.alperenyn20-dfd.workers.dev/api/ads adresini giriş yapılmış tarayıcıda açınca JSON yanıtı gelmeli.
- Giriş yapılmamışsa 401 JSON beklenir; 404 olmamalı.


Yönetim paneli ve ziyaretçi analizi
- Mevcut Cloudflare Worker ve KINGTEAM_WALLET_DO binding'i kullanılır. Yeni KV veya Durable Object migration gerekmez.
- GitHub main dalından dağıtımdan sonra admin Steam hesabı ve ADMIN_PANEL_PASSWORD ile yönetim panelini aç.
- Ziyaretçi analizi Türkiye saatiyle günlük tekil tarayıcıları ve sayfa açılışlarını gösterir. Kayıt ilk ölçüm ile başlar; eski günler veri yok olarak görünür. Son 365 gün tutulur. Tarayıcı depolaması kapalıysa veya kullanıcı ölçümü kapattıysa ziyaret sayılmaz.
- Test: Node.js 22.13+ ile npm test. Testler yerel SQLite ve sahte KV kullanır; gerçek Steam, Shopier veya Rust sunucusuna işlem göndermez.
