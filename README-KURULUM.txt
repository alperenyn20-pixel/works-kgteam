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
