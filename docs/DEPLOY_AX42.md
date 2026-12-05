# Command Center'ni o'z serverimizda ishga tushirish (Hetzner AX42)

Bu qo'llanma Nightshift Command Center'ni (`command-center/`) Vercel o'rniga
o'zimizning Hetzner AX42 serverimizda (8 yadro, 64 GB RAM, 2×512 GB NVMe RAID1,
Ubuntu 24.04) ishga tushirishni qadamma-qadam tushuntiradi. Sabab: Vercel Hobby
tarifi tijoriy foydalanishni taqiqlaydi, server esa baribir pipeline worker uchun
olinadi (qarang: `docs/ROADMAP_SAAS.md`).

Tuzilishi:

```
Brauzer ──HTTPS──> Caddy :443 ──> web :3000 (Next.js)
                   (sertifikat,          (faqat ichki
                    headerlar, gzip)      Docker tarmog'ida)
Supabase (Postgres + Auth + Realtime) o'zgarmaydi — brauzer unga to'g'ridan-to'g'ri ulanadi.
```

Hozir oldinda proxy yo'q (2026-11-12 da tekshirilgan): domen DNS'i Porkbun nameserverlarida, `A` yozuvi to'g'ridan-to'g'ri
serverga qaraydi, `AAAA` yo'q. Shuning uchun Caddy ko'radigan ulanish manzili tashrif buyuruvchining o'zi, va
`deploy/Caddyfile` uni `X-Nightshift-Client-IP` headeriga yozadi (`docs/GEO_BLOCK.md`). Quyidagi 5- va 8-bo'limlar
Cloudflare bilan variantni tasvirlaydi; u yoqilsa, o'sha header ham birga o'zgarishi kerak (aks holda manzil
Cloudflare'niki bo'lib qoladi).

Fayllar:

| Fayl | Nima uchun |
|---|---|
| `command-center/Dockerfile` | Next.js `standalone` image, root bo'lmagan foydalanuvchi, healthcheck |
| `deploy/docker-compose.yml` | `web` + `caddy` servislari (worker uchun joy keyin qo'shiladi) |
| `deploy/Caddyfile` | Avtomatik HTTPS, reverse proxy, xavfsizlik headerlari, gzip/zstd |
| `deploy/bootstrap.sh` | Yangi serverni bir marta sozlash va himoyalash |
| `deploy/.env.web.example` | Muhit o'zgaruvchilari shabloni (faqat nomlar, haqiqiy qiymat yo'q) |
| `.github/workflows/deploy_web.yml` | Avtomatik deploy: GitHub'dagi qiymatlardan `.env.web` yasab, SSH orqali serverga yuboradi |
| `deploy/remote-deploy.sh` | Serverda deploy'ni bajaradi (SSH kalit faqat shuni ishga tushira oladi) |
| `deploy/setup-gha-deploy.sh` | Deploy kalitini bir marta sozlaydi |

> **Qoida:** hech qanday kalit, token yoki parolni git'ga, chatga, issue'ga
> yoki skrinshotga qo'ymang. Haqiqiy qiymatlar faqat serverdagi
> `/opt/nightshift/.env.web` faylida (`chmod 600`) va parol menejeringizda turadi.
> Command Center faqat Supabase **anon** kalitini ishlatadi — **service key hech
> qachon** bu yerga yozilmaydi.

---

## Avtomatik deploy (GitHub Actions)

Server allaqachon tayyor bo'lsa (0–4-bo'limlar bajarilgan: `nightshift`
foydalanuvchisi, Docker, `/opt/nightshift/app` da repozitoriy), eng oson yo'l —
shu. Barcha qiymatlar **bir marta** GitHub'ga kiritiladi; serverdagi
`/opt/nightshift/.env.web` faylini **qo'lda yozmaysiz** — har bir deployda
workflow uni GitHub'dagi qiymatlardan qayta yozadi (6-bo'lim bu yo'lda kerak emas).

```
main'ga push (command-center/, deploy/,  ──>  "Deploy web" workflow
  pipeline kodi — g-bo'lim)
yoki Actions → Deploy web → Run workflow         │  GitHub Environment "production"
                                                 │  (variables + secrets) dan .env.web
                                                 ▼
                         SSH (faqat bitta buyruqqa ruxsat berilgan kalit)
                                                 ▼
                     serverda deploy/remote-deploy.sh:
                     .env.web (chmod 600) → git checkout <commit> → dc up -d --build
```

Xavfsizlik:

- Deploy kaliti serverda **faqat** `deploy/remote-deploy.sh` ni ishga tushira
  oladi — shell, port forwarding, pty yo'q.
- Server faqat `main` da **allaqachon bor** commit'ni deploy qiladi; begona
  commit'ni rad etadi.
- Qiymatlar hech qachon logga chiqmaydi (repozitoriy public — Actions logi ham
  hammaga ko'rinadi). Xatoda faqat **nomi** aytiladi, qiymati emas.
- Pull request'da workflow **ishlamaydi**.
- Deploy faqat **shu commit** uchun **Tests** (`tests.yml`), **Frontend**
  (`frontend.yml`) va **Security lab** (`security.yml`) muvaffaqiyatli tugagandan keyin boshlanadi (`ci-green` job,
  `deploy/require-green-ci.py`). Biri qizil, bekor qilingan yoki umuman
  ishlamagan bo'lsa, hech narsa deploy qilinmaydi; tuzatib (yoki flaky bo'lsa
  qayta ishga tushirib), deploy'ni qayta ishga tushiring. Qo'lda ishga
  tushirish ham xuddi shu tekshiruvdan o'tadi. Faqat **main** dagi `push`
  yoki qo'lda ishga tushirilgan run hisoblanadi: boshqa branch yoki pull
  request'dagi yashil run o'tmaydi, va `main` dan boshqa branch'da deploy
  ishlamaydi.
- **Bir marta, egasi qiladi:** Settings → Environments → `production` →
  Deployment branches and tags → **Selected branches** → faqat `main`.
  Boshqa branch'dan ishga tushirilgan workflow o'sha branch'dagi faylni
  ishlatadi (tekshiruvni o'chirib tashlashi mumkin); `production` sirlarini
  faqat shu sozlama to'liq yopadi.
- Supabase **service key** bu yerga hech qachon kirmaydi (u faqat bot uchun).

### Caddyfile o'zgarsa (avtomatik reload)

Caddy konteyneri checkout'dagi `deploy/Caddyfile`ni **emas**, oxirgi
**tasdiqlangan** faylni ulaydi: `/opt/nightshift/.caddyfile.loaded`
(`docker-compose.yml`, `CADDYFILE_LOADED`). Bu faylni faqat deploy yozadi —
qulf, `validate`, himoya ro'yxati va jonli tekshiruvdan **keyin**, commit'ning
o'zidan olingan nusxadan, atomar (`mv`). Shuning uchun `docker compose up`
(6-qadam, tekshiruvdan oldin ishlaydi va `caddy` servisi o'zgarsa Caddy'ni qayta
yaratadi), server reboot'i yoki `restart: unless-stopped` Caddy'ni hech qachon rad
etilgan, hali tekshirilmagan yoki `.gitattributes` o'zgartirgan baytlar bilan
ishga tushirmaydi. Fayl yo'q bo'lsa compose xato beradi (o'rniga bo'sh papka
yaratmaydi). Ishlab turgan Caddy'ga yangi fayl esa deploy'ning oxirgi qadamida
(`remote-deploy.sh`, "caddy: ..."; worker qadamlaridan keyin, shuning uchun
worker xato bersa reload bo'lmaydi) yetkaziladi, **restart qilmasdan**:

0. **Qulf (asosiy nazorat).** `deploy/remote-deploy.sh`da `CADDYFILE_APPROVED_SHA256` —
   tasdiqlangan `deploy/Caddyfile`ning sha256 qiymati (baytma-bayt,
   normalizatsiyasiz: CRLF, BOM, bo'sh qator ham "boshqa fayl"). Qiymat
   **deploy qilinayotgan commit'ning o'zidagi** `remote-deploy.sh`dan o'qiladi
   (`git show <sha>:deploy/remote-deploy.sh`, aynan shu qator, aynan bir marta) —
   serverda ishlab turgan eski nusxadan emas. Caddyfile hash'i qiymatga mos
   kelmasa deploy faylni tekshirmaydi ham, yuklamaydi ham, Caddy eski konfigda
   qoladi va qadam **qizil** bo'ladi (logda faqat commit va 12 belgili hash'lar).
   Caddyfile'ni o'zgartirgan PR shu qiymatni **o'sha commit'ning o'zida**
   yangilaydi (`sha256sum deploy/Caddyfile`); yangi Caddyfile o'sha commit'ning
   birinchi deploy'idayoq yuklanadi. CI (`tests.test_deploy_self_host`) ikkalasi
   mos kelmasa yiqiladi.

   **Bu nima uchun xavfsiz.** Commit `origin/main`da ekanligi oldin tekshiriladi
   (2-qadam), hash qilinadigan Caddyfile ham, qiymat ham — aynan shu commit'niki.
   Hash sir emas: u Caddyfile o'zgarishini ko'rib chiqilmagan holda o'tkazib
   bo'lmasligi uchun "tripwire". Yomon niyatli Caddyfile o'z qiymati bilan birga
   o'zgartirilsa, ikkala qator ham **bitta PR diff'ida** ko'rinadi — avval ham
   shunday edi (faqat bir deploy kechroq yuklanardi). Demak haqiqiy nazorat — PR'ni
   ko'rib chiqish: Caddyfile o'zgargan PR'da qiymat qatori ham o'zgargan bo'lsa,
   tekshiruvchi Caddyfile diff'ini to'liq o'qiydi. Muhit o'zgaruvchisi
   `NIGHTSHIFT_CADDYFILE_APPROVED_SHA256` (faqat testlar uchun) berilsa, u ustun;
   sshd mijoz yuborgan muhitni qabul qilmaydi, shuning uchun deploy kaliti egasi
   uni o'rnata olmaydi.

   Caddyfile ham ishchi papkadagi fayldan emas, commit'ning o'zidan
   (`git cat-file blob <sha>:deploy/Caddyfile`) o'qiladi, shuning uchun
   `.gitattributes` yoki serverdagi git sozlamalari baytlarni o'zgartira olmaydi.
   Eski deploy'ni qayta ishga tushirish (ilovani orqaga qaytarish kabi) endi o'sha
   commit'ning Caddyfile'ini yuklaydi — agar u header shartnomasidan (2-band va
   jonli tekshiruv) o'tsa.

   **Birinchi o'rnatish (tasdiqlangan fayl hali yo'q).** 6-qadamdan **oldin**
   deploy uni commit'ning qulflangan blob'idan yaratadi ("seeded"): xuddi shu
   qulf, so'ng `caddy validate` va himoya ro'yxati — `caddy` servisining bir
   martalik konteynerida (`compose run --rm --no-deps`, port ochmaydi). Biror
   tekshiruv o'tmasa deploy 6-qadamdan oldin to'xtaydi va Caddy ishga
   tushirilmaydi. Jonli tekshiruv tasdiqlamaguncha fayl "seed" deb belgilanadi
   (`.caddyfile.seeded`): u qaytarish manbai emas va keyingi deploy uni o'z
   commit'iniki bilan almashtiradi. Hech qachon ishchi papkadagi fayldan emas.
   Mavjud tasdiqlangan fayl ham har deploy'da tekshiriladi: bo'sh bo'lsa yoki
   uning sha256 qiymati tasdiqlanganda yozilgan `.caddyfile.loaded.sha256`ga mos
   kelmasa (serverda tahrirlangan, kesilgan, yozuvi yo'q), u xuddi birinchi
   o'rnatishdagidek commit'ning qulflangan fayli bilan almashtiriladi; commit'da
   Caddyfile bo'lmasa deploy 6-qadamdan oldin to'xtaydi.

   **#688'dan oldingi commit'ga qaytish** eski ulanishni ham qaytaradi: u
   commit'ning `docker-compose.yml`i yana checkout'dagi `./Caddyfile`ni ulaydi va
   yuqorida tuzatilgan muammolar (tekshiruvdan oldin qayta yaratish, rad etilgan
   faylning reboot'da yuklanishi) o'sha commit bilan qaytadi.
1. `caddy validate` (konteyner ichida, fayl `main`dagi commit'dan stdin orqali
   beriladi). Konteyner umuman ishlamayotgan bo'lsa (to'xtagan/restart loop)
   alohida xabar chiqadi — fayl ayblanmaydi.
2. Himoya ro'yxati (`CADDY_HEADERS` va h.k.): HSTS, nosniff, Referrer-Policy,
   Permissions-Policy, `-Server`, `-X-Powered-By`, `X-Frame-Options DENY` yo'q
   bo'lsa (yoki Caddy o'zi `SAMEORIGIN` qo'ysa) yuklashdan **oldin** rad etiladi.
3. `caddy reload` (uzilishsiz), so'ng `127.0.0.1` orqali haqiqiy javob tekshiriladi:
   iframe bo'lmagan so'rov — bitta `DENY`; o'z sahifamiz iframe'da (`/login`) —
   bitta `SAMEORIGIN`; `/auth/callback`, `/api/account` iframe'da — `DENY`;
   asosiy headerlar bor.
4. Biror narsa noto'g'ri bo'lsa — oldingi konfig qayta yuklanadi, deploy
   **qizil** bo'ladi va logda sababi (header nomi, yo'l) ko'rinadi. Qaytarish
   manbai (yaxshidan yomonga): oxirgi tasdiqlangan Caddyfile
   (`/opt/nightshift/.caddyfile.loaded`; "seed" bo'lsa o'tkazib yuboriladi) →
   reload oldidan olingan ishlayotgan
   konfig (`.caddy-running.json`, Caddy admin API'dan; birinchi ishga tushishda)
   → oldingi commit'dagi fayl (`.caddyfile.fallback`, oxirgi chora).

**Nimalar TEKSHIRILMAYDI.** Himoya ro'yxati va jonli tekshiruv faqat yuqoridagi
headerlarni va yo'llarni ko'radi (Permissions-Policy aniq qiymati bilan:
`/login` va `/api/account`da `microphone=()`, `/c/editor/<uuid>`da
`microphone=(self)`). CSP, CORS,
routing, upstream, TLS sozlamalari va cross-site iframe tekshirilmaydi. Haqiqiy
nazorat — qulf (0-band) va PR'ni ko'rib chiqish.

Jonli tekshiruv TLS'ni tizim CA ro'yxati bilan tekshiradi: Let's Encrypt
sertifikati bilan ishlaydi; Cloudflare Origin CA sertifikati bilan noto'g'ri
"qizil" berardi; `DOMAIN` o'zgargandan keyin yangi sertifikat 30 soniyadan
uzoq olinishi mumkin (qayta deploy xavfsiz).

**Deploy paytida 502 emas, bir necha soniya kutish.** Har deploy `web`
konteynerini qayta yaratadi (6-qadam) va shu soniyalarda `web:3000`da hech kim
javob bermaydi; avval Caddy darhol 502 qaytarardi (2026-11-14 o'lchov: har
deploy'da ~5 s 502). Endi `reverse_proxy` blokida `lb_try_duration 30s` va
`lb_try_interval 250ms` bor: Caddy so'rovni ushlab turadi va har 250 ms'da qayta
ulanadi, yangi `web` javob berishi bilan so'rov o'tadi — tashrif buyuruvchi bir
necha soniya kutadi, 502 ko'rmaydi. Ulanib bo'lmagan so'rov ilovaga yetmagan,
shuning uchun POST ham ikki marta yuborilmaydi. `web` 30 s ichida qaytmasa,
javob baribir 502. (`tests/test_deploy_self_host.py` kamida 10 s oynani
qulflaydi.) Bu sozlama Caddy'ga 7-qadamda yuklanadi, ya'ni uni olib kelgan
birinchi deploy'da `web` hali eski konfig ostida qayta yaratiladi; kutish
keyingi deploy'dan boshlab ishlaydi.

**Qayta yaratish va reboot ham faqat tasdiqlangan faylni ko'radi.** Avval
Caddy checkout'dagi `./Caddyfile`ni ulardi: 6-qadam (`compose up`) qulfdan
**oldin** ishlagani uchun `caddy` servisi o'zgargan commit Caddy'ni
tekshirilmagan fayl bilan qayta yaratishi, rad etilgan fayl esa keyingi
reboot'da yuklanishi mumkin edi. Endi ulangan fayl —
`/opt/nightshift/.caddyfile.loaded`, u faqat tekshiruvdan keyin yoziladi, va
6-qadamdan oldin mavjudligi ta'minlanadi. `docker-compose.yml`dagi `caddy`
blokining boshqa o'zgarishlari (masalan image digest'i) oddiy kod kabi PR'da ko'rib
chiqiladi. (Qadam commit'dagi faylni bir marta nusxalaydi va hash, validate,
reload hamda saqlangan, ulanadigan nusxa aynan shu baytlardan olinadi; symlink,
papka va submodule rad etiladi.)

**Qulfni yangilovchi PR: endi bitta deploy yetadi.** SSH majburiy buyrug'i
serverdagi *hozirgi* checkout'dagi `remote-deploy.sh`ni ishga tushiradi (u yangi
commit'ni checkout qilishdan oldin), ya'ni N-deploy skriptning N-1 versiyasi
bilan ishlaydi. Avval qulf qiymati ham shu eski nusxadan olinardi, shuning uchun
Caddyfile va hash'ni birga o'zgartirgan PR'ning merge-deploy'i bir marta
**qizil** bo'lib, faqat keyingi deploy'da yuklanardi (#673: 558b28e4 qizil,
84a166e7 yukladi). Endi qiymat deploy qilinayotgan commit'dan o'qiladi (0-band),
shuning uchun bunday PR **birinchi deploy'dayoq** yuklanadi. Istisno — shu
o'zgarishning (`claude/deploy-caddy-pin`) o'z merge-deploy'i: u hali eski
skript bilan ishlaydi, lekin Caddyfile'ni o'zgartirmaydi, shuning uchun yashil.
Xato xabari endi commit'ni va u tasdiqlagan hash'ni aytadi ("deploy/Caddyfile
of commit … is …, but that commit's deploy/remote-deploy.sh approves …"): bu
haqiqatan mos kelmaslik — Caddyfile o'zgargan, qiymat esa o'sha commit'da
yangilanmagan.

Shu (#427) PR uchun: uning merge-deploy'i ishlayotgan skript hali eski
(Caddy qadami yo'q), shuning uchun Caddy'ga tegilmaydi. Merge'dan keyin
**Deploy web**ni yana bir marta qo'lda ishga tushiring — shunda yangi qadam
birinchi marta ishlaydi va #426'dagi qoidani Caddy'ga yuklaydi.

Qo'lda qaytarish (serverda, `nightshift` foydalanuvchisi):

```bash
dc exec -T caddy caddy validate --config - --adapter caddyfile < /opt/nightshift/.caddyfile.loaded
dc exec -T caddy caddy reload   --config - --adapter caddyfile < /opt/nightshift/.caddyfile.loaded
```

Tekshirish (istalgan joydan, Cloudflare orqali):
`curl -sI https://nightshift-ai.studio/login | grep -i x-frame-options` — bitta `DENY`;
iframe: `curl -sI -H 'Sec-Fetch-Dest: iframe' -H 'Sec-Fetch-Site: same-origin' https://nightshift-ai.studio/login | grep -i x-frame-options` — bitta `SAMEORIGIN`.

### a) Porkbun DNS: `new` subdomen

1. <https://porkbun.com> → **Account → Domain Management** →
   `nightshift-ai.studio` → **DNS**.
2. **Add record** (yangi yozuv qo'shish):
   - **Type:** `A`
   - **Host:** `new`
   - **Answer / IP:** `168.119.142.178`
   - **TTL:** `600`
3. **Mavjud yozuvlarga tegmang** — `@` (Vercel, `216.198.79.1`) va `www`
   yozuvlari hozircha Vercel'da qoladi. Ularni **skrinshot qilib saqlang**
   (f-bosqichda orqaga qaytish uchun kerak).
4. Tekshirish (kompyuteringizda, 1–10 daqiqadan so'ng):
   `nslookup new.nightshift-ai.studio` → `168.119.142.178` chiqishi kerak.

Porkbun'da proxy yo'q — Caddy Let's Encrypt sertifikatini to'g'ridan-to'g'ri
oladi (80 va 443 portlar `bootstrap.sh` da ochilgan).

### b) Serverda: deploy kalitini yaratish (bir marta)

Bu PR `main` ga merge qilingandan keyin, kompyuteringizdan:

```bash
ssh nightshift@168.119.142.178
git -C /opt/nightshift/app pull --ff-only
bash /opt/nightshift/app/deploy/setup-gha-deploy.sh 168.119.142.178
```

Skript:

1. faqat deploy uchun alohida kalit yaratadi (`~/.ssh/gha_deploy`);
2. uni `~/.ssh/authorized_keys` ga **faqat `remote-deploy.sh` ni ishga
   tushirish** sharti bilan qo'shadi (qayta ishga tushirsangiz, takrorlamaydi);
3. GitHub'ga nima kiritishni chiqaradi:
   - `DEPLOY_KNOWN_HOSTS` uchun **bitta qator** (`168.119.142.178 ssh-ed25519 AAAA...`);
   - `DEPLOY_SSH_KEY` uchun **maxfiy kalit** (`-----BEGIN OPENSSH PRIVATE KEY-----`
     dan `-----END OPENSSH PRIVATE KEY-----` gacha, shu qatorlar bilan birga).

> **Maxfiy kalitni faqat GitHub secret `DEPLOY_SSH_KEY` ga joylashtiring** —
> chatga, eslatmaga, skrinshotga emas. GitHub'ga saqlagandan keyin serverdan
> o'chiring:
> ```bash
> bash /opt/nightshift/app/deploy/setup-gha-deploy.sh --delete-private-key
> ```
> Kalit yo'qolsa yoki oshkor bo'lsa — yangisini yarating (eskisi darhol ishlamay qoladi):
> `bash /opt/nightshift/app/deploy/setup-gha-deploy.sh --rotate 168.119.142.178`

### c) GitHub: Environment `production` ga qiymatlarni kiritish

GitHub → repozitoriy → **Settings → Environments → New environment** → nomi:
`production` → **Configure environment**. Pastda ikki bo'lim bor:

- **Environment secrets → Add environment secret** — maxfiy qiymatlar
  (logda yashiriladi);
- **Environment variables → Add environment variable** — ochiq qiymatlar.

**A) Allaqachon GitHub'da bor — hech narsa qilmang.** Bular repozitoriyning
Actions secret'lari (bot ishlatadi) va `production` dagi job ularni o'zi ko'radi:

| Server'dagi nomi | GitHub'dagi manba |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | repo secret `SUPABASE_URL` (xohlasangiz variable `NEXT_PUBLIC_SUPABASE_URL` bilan almashtirish mumkin) |
| `GOOGLE_OAUTH_CLIENT_ID` | repo secret `GOOGLE_OAUTH_CLIENT_ID` |
| `GOOGLE_OAUTH_CLIENT_SECRET` | repo secret `GOOGLE_OAUTH_CLIENT_SECRET` |
| `SLACK_WEBHOOK_URL` | repo secret `SLACK_WEBHOOK_URL` |

Standart qiymatlari bor (kiritish shart emas, boshqacha bo'lsagina variable qo'shing):

| Nomi | Standart qiymat |
|---|---|
| `DOMAIN` | `new.nightshift-ai.studio` |
| `DEPLOY_HOST` | `168.119.142.178` |
| `DEPLOY_USER` | `nightshift` |
| `GH_SECRETS_REPO` | shu repozitoriy (`ruslanjurakulov/nightshift-ai-studio`) |

**B) Qo'shish SHART:**

| Nomi | Turi | Qiymat qayerdan olinadi |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | variable | Supabase → Project → **Settings → API** → **Project API keys** → `anon` `public`. **`service_role` EMAS!** (Vercel'dagi qiymat bilan bir xil) |
| `ACME_EMAIL` | variable | Sizning email'ingiz — Let's Encrypt sertifikat muddati haqida xat yuboradi |
| `GH_SECRETS_TOKEN` | **secret** | Vercel → Project → Settings → Environment Variables → `GITHUB_SECRETS_TOKEN` qiymati (o'sha token). GitHub `GITHUB_` bilan boshlanadigan nomni **ruxsat bermaydi** — shuning uchun nomi `GH_SECRETS_TOKEN`; serverga baribir `GITHUB_SECRETS_TOKEN` bo'lib yoziladi |
| `DEPLOY_SSH_KEY` | **secret** | b-bosqichda `setup-gha-deploy.sh` chiqargan maxfiy kalit (BEGIN/END qatorlari bilan) |
| `DEPLOY_KNOWN_HOSTS` | **secret** | b-bosqichda chiqqan `168.119.142.178 ssh-ed25519 AAAA...` qatori |

**C) Ixtiyoriy (variable).** Bo'sh qolsa, sayt ishlaydi, faqat tegishli qism
"NOT CONFIGURED" / yashirin bo'ladi. Qiymatlarni Vercel → Environment
Variables'dan oling:

| Nomi | Nima uchun |
|---|---|
| `NEXT_PUBLIC_LEGAL_NAME`, `NEXT_PUBLIC_CONTACT_EMAIL`, `NEXT_PUBLIC_LEGAL_COUNTRY`, `NEXT_PUBLIC_LEGAL_EFFECTIVE_DATE` | `/privacy` va `/terms` sahifalari (Google OAuth tekshiruvi uchun kerak). **O'ylab topmang** — faqat haqiqiy ma'lumot; bo'sh bo'lsa sahifa "NOT CONFIGURED" deydi |
| `NEXT_PUBLIC_PADDLE_ENV`, `NEXT_PUBLIC_PADDLE_CLIENT_TOKEN`, `NEXT_PUBLIC_PADDLE_PRICE_STARTER` / `_CREATOR` / `_STUDIO` | Paddle orqali kredit sotib olish (`docs/PADDLE_SETUP.md`) |
| `NEXT_PUBLIC_PRICE_DISPLAY_STARTER` / `_CREATOR` / `_STUDIO`, `NEXT_PUBLIC_CREDITS_EXPIRY_MONTHS` | `/pricing` sahifasi va shartlar |
| `GH_SECRETS_REF` | "Run now" ishga tushiradigan branch (bo'sh = `main`) |
| `NIGHTSHIFT_RUN_BACKEND`, `NIGHTSHIFT_CREDITS_ENFORCE` | `deploy/.env.web.example` dagi izohga qarang |

Qoidalar: qiymatda `$` belgisi va qator uzilishi (Enter) bo'lmasin — workflow
bunday qiymatni nomini aytib rad etadi. `DOMAIN` — faqat nom
(`new.nightshift-ai.studio`), `https://` va `/` siz.

### d) Birinchi deploy

GitHub → **Actions** → chapda **Deploy web** → **Run workflow** → branch: `main`
→ **Run workflow**. Birinchi build 3–5 daqiqa oladi. Yashil belgi = `web`
konteyneri "healthy". Qizil bo'lsa — logda xato **nomi** va nima qilish kerakligi
yoziladi (masalan, `variable ACME_EMAIL is required and empty`).

Bundan keyin `main` ga `command-center/` yoki `deploy/` o'zgarishi tushganda
deploy **o'zi** ishlaydi. Qiymatni o'zgartirsangiz (masalan, yangi token) —
GitHub'da o'zgartirib, **Run workflow** ni bosing.

> Serverda avval qo'lda yozilgan `.env.web` bo'lsa, birinchi deploy uni
> almashtiradi; eski nusxa `/opt/nightshift/.env.web.prev` da (chmod 600)
> saqlanadi. Serverdagi faylni qo'lda tahrirlamang — keyingi deploy uni
> qayta yozadi.

### e) Tekshirish

1. Brauzerda <https://new.nightshift-ai.studio> → login sahifasi chiqishi kerak.
2. Supabase → Authentication → **URL Configuration** → **Redirect URLs** ga
   `https://new.nightshift-ai.studio/**` ni **qo'shing** (Vercel'nikini o'chirmang).
3. Google Cloud → Credentials → OAuth client → **Authorized redirect URIs** ga
   `https://new.nightshift-ai.studio/api/oauth/youtube/callback` ni **qo'shing**.
4. Serverda holat: `dc ps` (web: healthy, caddy: Up); muammo bo'lsa
   `dc logs --tail 100 web` va `dc logs caddy` (loglar faqat serverda ko'rinadi).

### f) Keyinroq: asosiy domen `nightshift-ai.studio` ga o'tish

`new.` da hammasi ishlagach, sokin vaqtda:

1. Porkbun → DNS → `@` yozuvi (hozir `A 216.198.79.1`, Vercel) → **Edit** →
   Answer: `168.119.142.178`. `www` ga hozircha tegmang (Caddy faqat `DOMAIN`
   ni xizmat qiladi).
2. `nslookup nightshift-ai.studio` → `168.119.142.178` chiqquncha kuting.
3. GitHub → Environments → `production` → variable **`DOMAIN`** =
   `nightshift-ai.studio` (yangi variable yoki mavjudini Edit) → Actions →
   **Deploy web → Run workflow**. Caddy yangi nomga sertifikat oladi.
   (DNS o'zgarishi bilan deploy orasida sayt bir necha daqiqa sertifikat xatosi
   ko'rsatishi mumkin — shuning uchun sokin vaqtda.)
4. Supabase **Site URL** va Google redirect URI'da `https://nightshift-ai.studio/...`
   borligini tekshiring (Vercel davridan qolgan bo'lishi kerak; 9-bo'lim).

**Orqaga qaytish (Vercel'ga):** Porkbun'da `@` yozuvini yana `216.198.79.1` ga
qaytaring (a-bosqichdagi skrinshotdagi Vercel yozuvlari bo'yicha), GitHub'da
`DOMAIN` ni `new.nightshift-ai.studio` ga qaytarib **Run workflow** — server
yana `new.` da ishlab turadi, asosiy domen Vercel'da. Vercel loyihasini o'chirmang
(11-bo'lim).

### g) Worker: videolarni shu serverda ishlab chiqarish

"Run now" bosilganda video GitHub Actions o'rniga **shu serverda** tayyorlanadi:
6 soatlik limit yo'q, `output/` (checkpoint'lar) o'chib ketmaydi, render
tezroq. Soatlik jadval (cron) hozircha Actions'da qoladi.

Kalitlarni **hech qayerga qo'lda yozmaysiz**: deploy workflow ularni
repozitoriyning Actions secret/variable'laridan (bot allaqachon ishlatayotgan
o'sha nomlar) oladi va serverda alohida `/opt/nightshift/.env.worker` (chmod 600)
fayliga yozadi. Bu fayl dashboard konteyneriga hech qachon berilmaydi.

**Oldin:** Supabase'da `0017_render_jobs.sql` qo'llangan bo'lsin
(`docs/WORKER_VPS.md`, 1-bo'lim).

1. Bu o'zgarish `main` ga tushgach, **Deploy web** bir marta o'zi ishlaydi
   (worker hali o'chiq — faqat serverdagi deploy skripti yangilanadi). Yashil
   bo'lishini kuting.
2. GitHub → Settings → Environments → `production` → **Add environment variable**:
   `NIGHTSHIFT_WORKER` = `on`.
3. Actions → **Deploy web** → **Run workflow**. Birinchi marta worker image
   yig'iladi (ffmpeg, Python kutubxonalari) — 10–15 daqiqa.
   Xato bo'lsa, logda faqat **kalit nomi** chiqadi (masalan
   `SUPABASE_SERVICE_KEY is required`) — repozitoriy secret'ini to'ldirib qayta
   ishga tushiring.
4. Serverda tekshirish: `dc ps` → `worker` **Up**; `dc logs --tail 50 worker`
   → `worker nightshift-01 started ...` qatori (qiymatlar logga chiqmaydi).
5. Shu `production` environment'ga: `NIGHTSHIFT_RUN_BACKEND` = `queue` →
   **Run workflow**. Endi Command Center'dagi "Run now" vazifani navbatga
   qo'yadi, worker uni oladi.
6. Sinov: Create → bitta qisqa video. Progress: `navbatda` → `ishlamoqda` →
   `muvaffaqiyatli`. Video `private` bo'lib yuklanadi (publish gate va
   tasdiqlar o'zgarmagan).

**Yangilanish:** `main` ga pipeline kodi (`modules/`, `tools/`, `main.py`,
`requirements.txt`, `Dockerfile.worker`) tushsa, deploy o'zi ishlaydi va
worker'ni yangilaydi. Worker video ustida ishlayotgan bo'lsa, unga tugatish
uchun 15 daqiqa beriladi; ulgurmasa video navbatga qaytadi va checkpoint'dan
davom etadi (pullik bosqichlar qayta to'lanmaydi).

**O'chirish:** `NIGHTSHIFT_WORKER` ni o'chiring (yoki `off` qiling) va
`NIGHTSHIFT_RUN_BACKEND` ni o'chiring → **Run workflow**. Worker konteyneri va
`.env.worker` fayli serverdan o'chiriladi; "Run now" yana Actions'da ishlaydi.

**Creative worker** (Command Center'dagi rasm/video/ovoz generatsiyalari,
`0036` va `0046` qo'llangan bo'lsin): xuddi shu joyga
`NIGHTSHIFT_CREATIVE_WORKER` = `on` → **Deploy web** → **Run workflow**. U
faqat `NIGHTSHIFT_WORKER` ham `on` bo'lsa ishga tushadi (o'sha `.env.worker`
faylini ishlatadi). Logda `creative-worker after 20s: state=running exit=0
restarts=0 ...` qatori chiqadi. Boshqa har qanday qiymat (yoki o'chirilgan
variable) → keyingi deployda creative worker to'xtatiladi va o'chiriladi.

**Mijozlarga yuboruvchilar** (Telegram: `notify-worker`, e-mail: `email-worker`):
har biri o'z switch'i (`NIGHTSHIFT_NOTIFY_WORKER`, `NIGHTSHIFT_EMAIL_WORKER` =
`on`) va o'z env fayli (`.env.notify`, `.env.email`) bilan, `NIGHTSHIFT_WORKER`ga
bog'liq emas. Standart — o'chiq. Nomlar va tartib: `docs/NOTIFY_TELEGRAM_SETUP.md`.

**Operator bot** (Telegram `@NightshiftAiStudio_bot`, `operator-bot`): GitHub
`schedule` buyruqlarni bir necha **soatga** kechiktiradi, shuning uchun bot
serverda doim ishlaydigan servis sifatida ham ishga tushadi. Switch:
`NIGHTSHIFT_OPERATOR_BOT` = `on` (**repository** variable, `production` environmentda emas) → **Deploy web** →
**Run workflow**; o'z env fayli `.env.operator`, `NIGHTSHIFT_WORKER`ga bog'liq emas.
Logda `operator-bot after 20s: state=running ...` qatori chiqadi. Yoqilganda
`telegram_control.yml` va `operator_alerts.yml` o'z ishini o'tkazib yuboradi
(Telegram'da bitta `getUpdates` iste'molchisi bo'ladi, 409 bo'lmaydi). Standart —
o'chiq. Portsiz, Caddy marshrutisiz; faqat chiquvchi so'rovlar. Sirlar, tartib va
nosozliklar: `docs/operator-bot.md`, "Always on, on the server".

**Brend kanali posteri** (`marketing-worker`, Telegram): switch
`NIGHTSHIFT_MARKETING_WORKER` = `on` (konteyner va `.env.marketing` bor-yo'qligi).
Standart — o'chiq; o'chiq paytda hech qanday sir kerak emas. Konteyner bor bo'lsa
ham, `NIGHTSHIFT_MARKETING_POSTS` = `on` bo'lmaguncha u hech narsa qoralamaydi va
yubormaydi. Qadamlar va nomlar: `docs/MARKETING_POSTS.md`.

**Brend skaneri** (`brand-scan-worker`, Ads Factory 2-bosqich): switch
`NIGHTSHIFT_ADS_BRAND_SCAN` = aynan `on` (repository variable; xuddi shu variable
"Scan my site" panelini ham ko'rsatadi) → **Deploy web** → **Run workflow**. O'z env
fayli `.env.brandscan` (faqat `SUPABASE_URL`, `SUPABASE_SERVICE_KEY` va switch),
`media` volume, portsiz, Caddy marshrutisiz. Standart — o'chiq. Narx bazada qo'yilmaguncha
skanerlash sotilmaydi; tartib: `docs/ADS_FACTORY.md`, "Releasing Phase 2".

---

Quyidagi 0–13-bo'limlar — serverni noldan tayyorlash va **qo'lda** deploy
(zaxira yo'l). Avtomatik deploy ishlatilsa, 6-bo'lim (`.env.web` ni qo'lda
yozish) va 7/10-bo'limlardagi `dc up -d --build` shart emas.

---

## 0. Oldindan tayyorlab qo'ying

1. **SSH kalit** (kompyuteringizda). Agar yo'q bo'lsa:
   ```bash
   ssh-keygen -t ed25519 -C "sizning-email@example.com"
   ```
   Parol (passphrase) qo'ying. Ikkita fayl hosil bo'ladi: `~/.ssh/id_ed25519`
   (**maxfiy**, hech kimga bermang) va `~/.ssh/id_ed25519.pub` (ochiq — shuni
   Hetzner'ga beramiz). Ochiq kalitni ko'rish: `cat ~/.ssh/id_ed25519.pub`.
2. **Domen** Cloudflare'da ro'yxatdan o'tgan bo'lsin (Cloudflare Registrar —
   DNS avtomatik Cloudflare'da bo'ladi).
3. Hozirgi **Vercel loyihasidagi environment variable'lar ro'yxati** — qiymatlarni
   ko'chirish uchun kerak bo'ladi (Vercel → Project → Settings → Environment
   Variables). Vercel loyihasini **o'chirmang** — orqaga qaytish (11-bo'lim) uchun
   kerak.

---

## 1. AX42'ni Hetzner Robot'da buyurtma qilish

1. <https://www.hetzner.com/dedicated-rootserver/ax42> → **Order**.
2. **Location**: Germaniya (FSN1 yoki NBG1) — Supabase va foydalanuvchilarga yaqin.
3. **Operating system**: `Ubuntu 24.04 LTS` ni tanlang.
4. **SSH key**: `id_ed25519.pub` faylining **butun** matnini joylashtiring
   (`ssh-ed25519 AAAA... email` ko'rinishida). Shunda root paroli kerak bo'lmaydi.
5. Buyurtmani tasdiqlang. Server tayyor bo'lgach, Hetzner email yuboradi:
   unda serverning **IPv4 manzili** bo'ladi (masalan `203.0.113.10`). Uni yozib
   qo'ying — quyida `SERVER_IP` deb ataladi.

### Agar server "rescue" rejimida kelsa yoki qayta o'rnatish kerak bo'lsa

1. <https://robot.hetzner.com> → **Server** → serveringiz → **Rescue** tab.
2. Operating system: `linux`, **SSH key**: o'z kalitingizni tanlang → **Activate rescue system**.
3. **Reset** tab → **Execute an automatic hardware reset** → **Send**.
4. 1–2 daqiqadan so'ng: `ssh root@SERVER_IP` (rescue tizimi).
5. `installimage` buyrug'ini ishga tushiring:
   - ro'yxatdan **Ubuntu** → **Ubuntu-2404-noble-amd64-base** ni tanlang;
   - ochilgan konfiguratsiyada tekshiring:
     ```
     SWRAID 1
     SWRAIDLEVEL 1
     HOSTNAME nightshift
     PART swap  swap  8G
     PART /boot ext3  1024M
     PART /     ext4  all
     ```
     (`SWRAID 1` — ikki disk bir-birini ko'zgulaydi; bitta disk buzilsa ham
     server ishlayveradi. Bu **backup emas**, 12-bo'limga qarang.)
   - **F10** → saqlash → tasdiqlash. O'rnatish tugagach: `reboot`.
6. Rescue tizimidagi SSH kalit odatda yangi tizimning root foydalanuvchisiga
   ko'chiriladi.

---

## 2. Birinchi SSH kirish

Kompyuteringizdan:

```bash
ssh root@SERVER_IP
```

Birinchi marta "Are you sure you want to continue connecting?" deb so'raydi —
`yes`. Agar "REMOTE HOST IDENTIFICATION HAS CHANGED" chiqsa (server qayta
o'rnatilgan bo'lsa): `ssh-keygen -R SERVER_IP` va qayta urinib ko'ring.

---

## 3. `bootstrap.sh` — serverni himoyalash va sozlash

Hali root sifatida serverda:

```bash
apt-get update && apt-get install -y git
git clone https://github.com/ruslanjurakulov/nightshift-ai-studio.git /root/nightshift-bootstrap
bash /root/nightshift-bootstrap/deploy/bootstrap.sh nightshift
```

> Repozitoriy private bo'lsa, `git clone` ishlamaydi. U holda skriptni
> kompyuteringizdan yuboring:
> `scp deploy/bootstrap.sh root@SERVER_IP:/root/` va serverda
> `bash /root/bootstrap.sh nightshift`.

Skript nima qiladi (qayta ishga tushirish xavfsiz — bajarilgan qadamlar o'tkazib yuboriladi):

1. Paketlarni yangilaydi.
2. `nightshift` foydalanuvchisini yaratadi (sudo + docker huquqi bilan) va
   root'ning SSH kalitini unga ko'chiradi. **Sudo paroli so'raladi** — yangi,
   kuchli parol o'ylab toping va parol menejeriga saqlang (SSH kirish baribir
   faqat kalit bilan bo'ladi; parol faqat `sudo` uchun).
3. **ufw** firewall: faqat 22 (SSH), 80, 443 portlar ochiq.
4. **fail2ban**: SSH'ga ko'p marta noto'g'ri urinishlarni bloklaydi.
5. **unattended-upgrades**: xavfsizlik yangilanishlari avtomatik o'rnatiladi
   (qayta yuklash avtomatik emas — pastga qarang).
6. **Docker Engine + compose plugin** — Docker'ning rasmiy apt repozitoriyasidan.
7. Swap va vaqt sinxronizatsiyasini tekshiradi.
8. **Eng oxirida** SSH'ni faqat kalit bilan kirishga o'tkazadi va root kirishini
   o'chiradi. **Himoya:** agar `nightshift` foydalanuvchisida haqiqiy SSH kalit
   bo'lmasa yoki u `sudo` qila olmasa, bu qadam **o'tkazib yuboriladi** va skript
   nima yetishmayotganini aytadi — shunda serverdan qulflanib qolmaysiz.

**Muhim:** skript tugagach, **joriy oynani yopmang**. Yangi terminal oynasida:

```bash
ssh nightshift@SERVER_IP
sudo -v          # sudo parolini so'raydi — ishlasa, hammasi joyida
docker ps        # xato bermasligi kerak (bo'sh ro'yxat)
```

Ikkalasi ishlagandan keyingina root oynasini yoping. Bundan buyon faqat
`ssh nightshift@SERVER_IP` orqali kiring.

> Agar `docker ps` "permission denied" desa — bir marta chiqib qayta kiring
> (docker guruhi yangi sessiyada kuchga kiradi).

Yadro (kernel) yangilanishidan so'ng skript yoki kirish xabari
"reboot required" desa, render ishlamayotgan vaqtda `sudo reboot` qiling.
Konteynerlar o'zi qayta ko'tariladi.

---

## 4. Repozitoriyni serverga olish

`nightshift` foydalanuvchisi sifatida. Repozitoriy private bo'lsa, faqat o'qish
huquqli **deploy key** ishlatamiz (shaxsiy tokeningiz serverda turmasin):

```bash
ssh-keygen -t ed25519 -f ~/.ssh/nightshift_deploy -N "" -C "nightshift-server"
cat ~/.ssh/nightshift_deploy.pub
```

GitHub → repozitoriy → **Settings → Deploy keys → Add deploy key** → chiqqan
`.pub` matnini joylashtiring, **Allow write access** belgilanmagan bo'lsin.

```bash
cat >> ~/.ssh/config <<'EOF'
Host github.com
  IdentityFile ~/.ssh/nightshift_deploy
  IdentitiesOnly yes
EOF
chmod 600 ~/.ssh/config
git clone git@github.com:ruslanjurakulov/nightshift-ai-studio.git /opt/nightshift/app
```

Caddy ulaydigan tasdiqlangan Caddyfile (yangi serverda birinchi `dc up`dan
oldin, bir marta; keyin uni faqat deploy yozadi). Hash skriptdagi qiymatga
mos kelishini tekshiring, mos kelmasa davom etmang:

```bash
cd /opt/nightshift/app
git cat-file blob HEAD:deploy/Caddyfile > /tmp/Caddyfile.verified
sha256sum /tmp/Caddyfile.verified
grep '^CADDYFILE_APPROVED_SHA256=' deploy/remote-deploy.sh   # ikkala hash bir xil bo'lsin
install -m 600 /tmp/Caddyfile.verified /opt/nightshift/.caddyfile.loaded
sha256sum /opt/nightshift/.caddyfile.loaded | cut -d' ' -f1 > /opt/nightshift/.caddyfile.loaded.sha256
chmod 600 /opt/nightshift/.caddyfile.loaded.sha256 && rm /tmp/Caddyfile.verified
```

(Avtomatik deploy ishlatilsa bu qadam shart emas: fayl yo'q bo'lsa deploy uni
xuddi shu tekshiruvlar bilan o'zi yaratadi.)

Qulaylik uchun qisqa buyruq (`dc`) qo'shamiz — keyingi barcha qadamlar shuni ishlatadi:

```bash
echo "alias dc='docker compose --env-file /opt/nightshift/.env.web -f /opt/nightshift/app/deploy/docker-compose.yml'" >> ~/.bashrc
source ~/.bashrc
```

---

## 5. Cloudflare DNS

Quyidagi misollarda domen — `nightshift-ai.studio` (hozir Vercel'da). Hamma
joyda u faqat `DOMAIN` orqali o'qiladi, boshqa domen bilan ham xuddi shunday
ishlaydi.

**Avval:** Cloudflare → `nightshift-ai.studio` → **DNS → Records** dagi hozirgi
Vercel yozuvlarini (odatda `@` uchun `A 76.76.21.21` yoki `CNAME
cname.vercel-dns.com`) **skrinshot qilib saqlang** — 11-bo'limda orqaga qaytish
uchun kerak.

> **Tavsiya — mashq:** sayt Vercel'da ishlab turganda uzilishsiz sinash uchun
> avval test subdomen bilan boshlang: `DOMAIN=new.nightshift-ai.studio`, DNS'da
> `new` nomli `A` yozuv. Hammasi ishlagach, `DOMAIN=nightshift-ai.studio` qilib
> `dc up -d` va asosiy yozuvni pastdagidek o'zgartiring.

1. `@` (ya'ni `nightshift-ai.studio` ning o'zi) yozuvini **Edit** qiling
   (Vercel'ning `CNAME` yozuvi bo'lsa — o'chirib, yangisini qo'shing):
   - **Type:** `A`
   - **Name:** `@`
   - **IPv4 address:** `SERVER_IP`
   - **Proxy status:** avval **DNS only** (kulrang bulut). Sabab: Caddy birinchi
     sertifikatni to'g'ridan-to'g'ri olsin; 8-qadamda Proxied'ga o'tkazamiz.

   Shu paytdan boshlab trafik serverga keladi — shuning uchun bu qadamni 6–7
   qadamlar tayyor bo'lganda (yoki darhol ketma-ket) bajaring; Caddy
   sertifikatni odatda bir daqiqada oladi.
   `www.nightshift-ai.studio` kerak bo'lsa, Cloudflare **Rules → Redirect
   Rules** orqali asosiy domenga yo'naltiring (Caddy faqat `DOMAIN` ni xizmat qiladi).
2. **SSL/TLS → Overview** → rejim: **Full (strict)**.
   - *Flexible* ni **tanlamang**: Cloudflare serverga oddiy HTTP bilan ulanadi,
     Caddy esa HTTPS'ga yo'naltiradi — cheksiz redirect bo'ladi.
   - *Full (strict)* Caddy'ning haqiqiy Let's Encrypt sertifikatini tekshiradi.
3. **SSL/TLS → Edge Certificates** → **Always Use HTTPS**: **Off**. HTTPS'ga
   yo'naltirishni Caddy o'zi qiladi va sertifikat yangilash uchun kerakli
   `/.well-known/acme-challenge/` yo'lini ochiq qoldiradi.

---

## 6. `/opt/nightshift/.env.web` faylini yaratish

> **Avtomatik deploy** (yuqoridagi bo'lim) ishlatilsa, bu bo'limni o'tkazib
> yuboring: fayl har deployda GitHub'dagi qiymatlardan qayta yoziladi va qo'lda
> kiritilgan o'zgarish yo'qoladi.

```bash
install -m 600 /opt/nightshift/app/deploy/.env.web.example /opt/nightshift/.env.web
nano /opt/nightshift/.env.web
```

Har bir qatorni to'ldiring (qiymatlarni Vercel'dagi bilan bir xil qiling).
Saqlash: `Ctrl+O`, `Enter`, chiqish: `Ctrl+X`. Fayl git repozitoriyasidan
**tashqarida** turadi — `git pull` uni hech qachon o'zgartirmaydi va commit
qilib bo'lmaydi.

Command Center kodda o'qiydigan **barcha** o'zgaruvchilar (kod bilan mosligini
`tests/test_deploy_self_host.py` tekshirib turadi):

| O'zgaruvchi | Turi | Majburiymi | Qayerdan olinadi / nima qiladi |
|---|---|---|---|
| `DOMAIN` | compose | ha | Sayt nomi, masalan `nightshift-ai.studio` (`https://` va `/` siz). Caddy sertifikatni shu nomga oladi |
| `ACME_EMAIL` | compose | ha | Let's Encrypt ogohlantirishlari uchun email |
| `NEXT_PUBLIC_SUPABASE_URL` | **public** (build vaqtida) | ha | Supabase → Settings → API → Project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | **public** (build vaqtida) | ha | Supabase → Settings → API → `anon` `public` kalit. **service_role emas!** |
| `GITHUB_SECRETS_TOKEN` | server-only | yo'q | Fine-grained token, faqat bot repozitoriyasiga: Secrets, Variables, Actions → Read and write. Bo'sh = kalitlar qo'lda qo'shiladi |
| `GITHUB_SECRETS_REPO` | server-only | yo'q | Bot repozitoriyasi, `owner/repo` (Vercel'dagi qiymat) |
| `GITHUB_SECRETS_REF` | server-only | yo'q | "Run now" ishga tushiradigan branch. Bo'sh = `main` |
| `GOOGLE_OAUTH_CLIENT_ID` | server-only | yo'q | Google Cloud → Credentials → OAuth client (Web application) |
| `GOOGLE_OAUTH_CLIENT_SECRET` | server-only | yo'q | O'sha OAuth client'ning secret'i |
| `SLACK_WEBHOOK_URL` | server-only | yo'q | Slack incoming webhook ("Send test" tugmasi uchun) |
| `APP_ORIGIN` | avtomatik | — | **Yozmang.** compose uni `https://${DOMAIN}` dan o'zi yasaydi. YouTube OAuth redirect manzili shundan quriladi |

- **public** — brauzerga yuboriladigan JavaScript ichiga *build vaqtida* yoziladi.
  Bu xavfsiz (anon kalit ochiq bo'lishi uchun mo'ljallangan, ma'lumotni RLS va
  login himoya qiladi), lekin qiymatni o'zgartirsangiz **qayta build** kerak
  (`dc up -d --build`).
- **server-only** — faqat server ichida, ishga tushganda o'qiladi; brauzerga
  hech qachon chiqmaydi, image'ga yozilmaydi. O'zgartirgandan keyin
  `dc up -d` kifoya.
- Qiymatlarda `$` belgisi bo'lmasin (compose uni o'zgaruvchi deb tushunadi);
  zarur bo'lsa `$$` deb yozing.

---

## 7. Ishga tushirish

```bash
cd /opt/nightshift/app
dc up -d --build
```

Birinchi build 3–5 daqiqa oladi. Holatni tekshirish:

```bash
dc ps                 # web: "healthy", caddy: "Up"
dc logs -f caddy      # "certificate obtained successfully" ni kuting, Ctrl+C
dc logs -f web
```

Brauzerda `https://nightshift-ai.studio` ni oching — login sahifasi chiqishi kerak.

---

## 8. Cloudflare proxy'ni yoqish

HTTPS ishlaganiga ishonch hosil qilgach:

1. Cloudflare → DNS → `@` yozuvi → **Edit** → Proxy status: **Proxied**
   (to'q sariq bulut) → Save.
2. SSL/TLS rejimi **Full (strict)** ekanini yana bir bor tekshiring.
3. Saytni qayta oching. Xato 526 chiqsa — SSL rejimi yoki Caddy sertifikati
   muammosi: `dc logs caddy` ni ko'ring.

Sertifikat yangilanishi (har ~60 kunda) Cloudflare orqali avtomatik ishlaydi,
agar **Always Use HTTPS** o'chiq bo'lsa (5-bo'lim).

---

## 9. Supabase va Google OAuth manzillarini tekshirish

Domen Vercel'dagi bilan bir xil (`nightshift-ai.studio`) bo'lsa, bu manzillar
odatda **allaqachon to'g'ri** — faqat tekshiring. Domen o'zgargan bo'lsa
(masalan, 5-bo'limdagi `new.` mashqida), yangisini **qo'shing**, eskisini
o'tish davrida qoldiring.

**Supabase** → Authentication → **URL Configuration**:

- **Site URL:** `https://nightshift-ai.studio`
- **Redirect URLs** ichida: `https://nightshift-ai.studio/**`

(Kirish email+parol bilan, lekin taklif va parolni tiklash xatlaridagi havolalar
Site URL'ga olib boradi.)

**Google Cloud Console** → APIs & Services → **Credentials** → Command Center
ishlatadigan OAuth 2.0 Client (Web application) → **Authorized redirect URIs**
ichida aynan shu bo'lsin:

```
https://nightshift-ai.studio/api/oauth/youtube/callback
```

Tekshirish: Command Center → Providers → **Connect YouTube** — Google rozilik
oynasi chiqib, qaytgach "connected" ko'rinishi kerak. (Serverda bu manzil
`APP_ORIGIN` dan quriladi; u `DOMAIN` dan avtomatik olinadi.)

---

## 10. Yangilash (yangi versiyani chiqarish)

```bash
cd /opt/nightshift/app
git pull --ff-only
dc up -d --build
docker image prune -f        # eski image'larni tozalash
```

Yangi image build bo'lguncha eski konteyner ishlab turadi; almashish bir necha
soniya oladi.

**Server ichida oldingi versiyaga qaytish:**

```bash
cd /opt/nightshift/app
git log --oneline -5                 # qaytmoqchi bo'lgan commit'ni toping
git checkout <commit>
dc up -d --build
# tuzatish main'ga tushgach:  git checkout main && git pull --ff-only && dc up -d --build
```

---

## 11. Vercel'ga qaytish (favqulodda holat)

Vercel loyihasi o'chirilmagan bo'lsa, u hali ham `*.vercel.app` manzilida
ishlaydi. Esda tuting: Hobby tarifi tijoriy foydalanishga ruxsat bermaydi —
bu faqat vaqtinchalik chora.

1. Vercel → Project → Settings → **Domains** da `nightshift-ai.studio` hali
   turganini tekshiring (o'chirilgan bo'lsa — qayta qo'shing). Cloudflare'da `@`
   yozuvini 5-bo'limda saqlagan Vercel qiymatiga qaytaring (Vercel ko'rsatgan
   yozuv, apex uchun odatda `A 76.76.21.21`), Proxy status: **DNS only**.
2. Vercel'dagi Environment Variables hali ham to'g'ri ekanini tekshiring
   (`APP_ORIGIN` Vercel'da **kerak emas** — u yerda so'rovning o'z manzili ishlatiladi).
3. Supabase Redirect URLs va Google redirect URI'da Vercel manzili borligini tekshiring.
4. Serverda: `dc down` (ixtiyoriy — worker ishlayotgan bo'lsa, faqat `dc stop web caddy`).

---

## 12. Backup — nimani saqlash kerak

| Nima | Qayerda | Qanday |
|---|---|---|
| Postgres va Auth ma'lumotlari | Supabase | Tarifdagi backup/PITR qamrovini va Auth tiklanishini tekshiring. Tiklash nuqtasining ID yoki UTC vaqtini qayd eting. |
| Supabase Storage obyektlari | Storage bucketlari | Bazada obyekt metama'lumoti turadi. Fayl baytlarini ham bucketdan alohida nusxalang va tiklash mashqida ochib ko'ring. |
| Kutubxona va generatsiya fayllari | `media` volume | Original, hosilalar, `.film-jobs` va `.creative-jobs` nazorat fayllarini quyidagi shifrlangan snapshot qamrab oladi. |
| Davom ettiriladigan pipeline | `worker_output` va `worker_history` volumelari | Checkpoint, sahnaga tegishli fayllar va kanal tarixi shu snapshot ichida saqlanadi. |
| `/opt/nightshift/.env.web` | Server | Nusxasini **parol menejeriga** saqlang (shifrlangan). Git'ga, oddiy bulutga, chatga — **yo'q** |
| Caddy sertifikatlari (`nightshift_caddy_data` volume) | Server | Pastdagi buyruq. Yo'qolsa Caddy qayta oladi, lekin tez-tez qayta olish Let's Encrypt limitiga uriladi |
| Kod | GitHub | Allaqachon saqlangan |

### Worker va media fayllarini boshqa serverga saqlash

Docker hostda Bash va Python 3 kerak. Backup uchun alohida restic repository oching, masalan, boshqa hisobdagi S3 bucket. `/etc/nightshift-backup` katalogiga faqat operator kira olsin (0700), ichidagi fayllar 0600 bo'lsin; aks holda helper ishlamaydi. Repository hech qachon Supabase Storage (uning S3 endpointi ham) bo'lmasin: film media faqat serverimizda va o'z off-site nusxamizda turadi, helper bunday manzilni rad etadi. `env` fayliga Docker env-file formatida `RESTIC_REPOSITORY`, `RESTIC_PASSWORD_FILE=/run/backup/password` va backend talab qilgan kirish sozlamalarini yozing. Restic parolini `password` faylida va serverdan tashqaridagi parol menejerida saqlang. Parolni faqat `RESTIC_PASSWORD_FILE` orqali bering; `RESTIC_PASSWORD` ni `env` fayliga yozmang. Repository manzilini fayldan bermoqchi bo'lsangiz, `RESTIC_REPOSITORY_FILE` shu katalogdagi faylni (`/run/backup/...`) ko'rsatsin. Agar backend vaqtinchalik token ishlatsa, tiklash vaqtida yangisini olish imkonini ham tekshiring.

Bo'sh, maxsus repository uchun bir marta `init` bajaring. Mavjud repository uchun `snapshots` bilan ulanishni tekshiring. Quyidagi buyruqlarni loyiha katalogidan bajaring.

```bash
cfg=/etc/nightshift-backup
image=restic/restic:0.20.0@sha256:93999df80d4ac6cb148e82d2ef1fe6a81996f17ff535e772723538211b31555a
restic_remote() {
  docker run --rm --env-file "$cfg/env" \
    --mount "type=bind,src=$cfg,dst=/run/backup,readonly" "$image" "$@"
}
restic_remote init
```

Bir-biriga mos nusxalar uchun yangi ishlarni qabul qilishni vaqtincha to'xtating, boshlangan ishlar tugashini kuting va volume hamda tegishli DB yozuvlarini o'zgartiruvchi servislarni tinch holatga keltiring. Shu oraliqda olingan DB backup ID yoki PITR vaqtini belgilang. Helper yozuvchilarni o'zi to'xtatmaydi, lekin uch volumedan biriga yoza oladigan ishlayotgan konteyner bo'lsa, backupni boshlamaydi (`docker compose --profile worker --profile brandscan stop`). Faqat o'qiydigan `web` ishlashda davom etishi mumkin. Backup oynasida GitHub'dagi deploy workflow'ini o'chirib qo'ying (Actions → workflow → Disable workflow), keyin qayta yoqing: snapshot paytida qayta ishga tushgan yoki yozishga ulangan konteyner bo'lsa, helper snapshotni `nightshift-worker-state-incomplete` deb belgilaydi va xato bilan tugaydi. Volumelar `COMPOSE_PROJECT_NAME` dagi loyihaga tegishli bo'lmasa, backup boshlanmaydi. Restic ba'zi fayllarni o'qiy olmasa (exit 3), qisman snapshot `nightshift-worker-state-incomplete` tegi bilan qayta belgilanadi va tiklash uni rad etadi. Boshqa Compose project nomi ishlatilsa, uning haqiqiy nomini `COMPOSE_PROJECT_NAME` orqali bering. Quyidagi interaktiv o'zgaruvchilar maxfiy ma'lumot talab qilmaydi.

```bash
read -r -p "DB backup ID or UTC recovery point: " db_point
snapshot=$(deploy/backup-worker-state.sh backup "$cfg" "$db_point") || { echo "backup failed" >&2; false; }
printf '%s %s\n' "$db_point" "$snapshot"
restic_remote snapshots --tag "db-$db_point"
```

To'liq snapshot ID, DB nuqtasi, Storage nusxasi va vaqtni serverdan tashqaridagi tiklash jurnaliga yozing. Yozuvchilarni yoqing. Operatsion jurnallar, vaqtinchalik upload staging va muddati cheklangan download keshi alohida siyosatga ega. O'chirilgan foydalanuvchi fayllari nusxada qancha turishini retention muddati bilan bog'lang. Jadval, saqlash muddati va nusxa olinishidagi xatolar haqida xabar qayerga borishini operator belgilaydi.

### Izolyatsiyalangan tiklash mashqi

Tiklashga yetarli disk va bo'sh joy tanlang. Helper to'liq ID, snapshot tarkibi va teglarini tekshiradi, Docker ma'lumot katalogi yoki jonli volume ichidagi manzilni va joy yetmasligini (tiklash hajmi + 10%) rad etadi, yangi katalog yaratadi va restic orqali tiklangan baytlarni tekshiradi. Haqiqiy volumelar bu buyruqqa ulanmaydi.

```bash
read -r -p "Full snapshot ID: " snapshot
read -r -p "New directory under an existing parent: " restored
deploy/backup-worker-state.sh restore "$cfg" "$snapshot" "$restored"
```

1. Mos DB nusxasini alohida tiklash muhitida oching. Kutubxonadan ma'lum aktiv yozuvini tanlang, tiklangan `media/<birinchi-ikki-belgi>/<uuid>/original` faylining SHA-256 qiymatini bazadagi qiymat bilan solishtiring. Video yoki audio oqimini `ffprobe` bilan o'qing.
2. `worker_output/<slug>/checkpoint.json` va u ko'rsatgan fayllarni asl worker katalog tuzilishida tekshiring. `worker_history` dagi tegishli kanal tarixini ham oching. Bazadagi kreditlar, hold va job holatlarini shu nuqtaga solishtiring. Tekshiruvni tashqi servis kalitlarisiz bajaring.
3. Sinov haqiqiy itemni o'qiy olgan vaqtni va nusxaning yoshini yozing. Favqulodda almashtirishda tekshirilgan uch katalog tarkibini yangi, bo'sh nomlangan volumelarga **egasi va ruxsatlarini saqlab** ko'chiring. Mos DB va Storage tiklangach, avval operator o'qish yo'lini tekshirsin. Oldin boshlangan pulli ishni qayta yuborishdan oldin uning provayderdagi natijasi va billing holatini solishtiring.

[Restic backup va restore qo'llanmasi](https://restic.readthedocs.io/en/stable/050_restore.html) · [Supabase backup qamrovi](https://supabase.com/docs/guides/platform/backups)

### Caddy sertifikatlari


```bash
mkdir -p /opt/nightshift/backup
docker run --rm -v nightshift_caddy_data:/data:ro -v /opt/nightshift/backup:/backup \
  caddy:2 tar czf /backup/caddy_data-$(date +%F).tar.gz -C /data .
```

Tiklash (yangi serverda, `dc up` dan oldin):

```bash
docker volume create nightshift_caddy_data
docker run --rm -v nightshift_caddy_data:/data -v /opt/nightshift/backup:/backup \
  caddy:2 tar xzf /backup/caddy_data-YYYY-MM-DD.tar.gz -C /data
```

RAID1 disk buzilishidan himoya qiladi, lekin o'chirib yuborilgan fayl yoki
buzilgan serverdan emas — backup'ni serverdan **tashqarida** ham saqlang
(masalan, Hetzner Storage Box yoki o'z kompyuteringiz).

---

## 13. Tez-tez uchraydigan muammolar

| Belgisi | Sababi / yechimi |
|---|---|
| `dc up`: "bind source path does not exist: /opt/nightshift/.caddyfile.loaded" | Caddy ulaydigan tasdiqlangan Caddyfile hali yo'q (yangi server yoki fayl o'chirilgan). 4-bo'limdagi buyruqlar bilan yozing (`git cat-file blob HEAD:deploy/Caddyfile`, hash'ni `CADDYFILE_APPROVED_SHA256` bilan solishtiring, `install -m 600 …`), yoki **Deploy web**ni ishga tushiring — deploy uni o'zi tekshirib yaratadi |
| `dc up` "set DOMAIN in the env file" deydi | `.env.web` da `DOMAIN` (yoki boshqa majburiy qiymat) bo'sh |
| Sayt "NOT CONFIGURED" ko'rsatadi | `NEXT_PUBLIC_SUPABASE_*` bo'sh bo'lgan holda build qilingan. To'ldiring va `dc up -d --build` |
| Cloudflare 526 | SSL rejimi Full (strict), lekin Caddy hali sertifikat olmagan: proxy'ni vaqtincha DNS only qiling, `dc logs caddy` |
| Cheksiz redirect | Cloudflare SSL rejimi *Flexible* — *Full (strict)* ga o'zgartiring |
| Google "redirect_uri_mismatch" | 9-bo'limdagi URI aniq shu ko'rinishda qo'shilmagan (`https://`, oxirida `/` yo'q) |
| SSH "Permission denied (publickey)" | Kalit noto'g'ri yoki boshqa foydalanuvchi: `ssh nightshift@SERVER_IP`. Qulflanib qolsangiz: Robot → Rescue → reset, disk'ni mount qilib `authorized_keys` ni tuzating |
| web "unhealthy" | `dc logs web` — odatda env xatosi |

Port 3000 tashqariga **ochilmagan** — bu ataylab: Docker ochgan portlar ufw'ni
chetlab o'tadi, shuning uchun faqat Caddy (80/443) internetga qaraydi.

### Deploy tayyorligini tekshirish

Web konteyneri `/api/health` dan 204 va akkauntsiz `/login` sahifasidan
200 HTML javobini olganda tayyor hisoblanadi. Bu tekshiruv veb-ilovaning
lokal ishlashini va Supabase ulanish sozlamalarining shaklini tekshiradi.

`NIGHTSHIFT_WORKER=on` bo‘lsa, deploy ishga tushgan media-worker ichida
`python tools/media_worker.py --probe` buyrug‘ini bajaradi. Har ikkala media
papkasi yozish uchun ochiq, ffmpeg va ffprobe mavjud, Supabase’dagi status
RPC javobi 2xx bo‘lishi kerak. HEIC holati axborot sifatida chiqadi.
Probe media faylni yuklamaydi yoki navbatdagi vazifani olmaydi.

Media tekshiruvi xato bersa, deploy muvaffaqiyatsiz deb belgilanadi. Bu
xato oxirida chiqadi: undan oldin boshqa xizmatlar (o‘chirilgan xizmat va
uning kaliti olib tashlanadi) va Caddy yangilanadi.
Egasi `dc ps media-worker` va `dc logs --tail 100 media-worker` orqali
serverda sababini tekshiradi. Nomzod allaqachon ishga tushirilgan bo‘lishi
mumkin. Oldingi web reliziga qaytish uchun egasi oldingi tasdiqlangan
commitni va unga mos saqlangan sozlamalarni qo‘llaydi. Caddy konfiguratsiyasi
uchun yuqoridagi tiklash tartibi amal qiladi.

SSH serverda joriy checkoutdagi deploy skriptini ishga tushiradi. Shu
o‘zgarish ilk bor deploy qilingach, media tekshiruvining yangi talabi
**Deploy web** keyingi ishga tushirilganda qo‘llanadi.
