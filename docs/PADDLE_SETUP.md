# Paddle orqali kredit sotish (SaaS C4)

Mijoz tashkiloti Command Center'ning **Credits** sahifasida kredit paketini sotib
oladi. To'lovni **Paddle** (Merchant of Record — soliq, VAT, chek, qaytarish ham
Paddle zimmasida) qabul qiladi, kreditlarni esa Paddle webhook'i orqali
**Supabase Edge Function** qo'shadi. Avval hammasi **sandbox**'da sinaladi,
keyin production'ga o'tiladi.

## Qanday ishlaydi

```
Credits sahifasi (owner/admin)          Paddle                        Supabase
──────────────────────────────          ──────                        ────────
"Sotib olish" ─► Paddle.js overlay ─► karta Paddle'ning o'z
                 (priceId + customData   oynasida kiritiladi
                  {org_id, user_id})          │
                                             ▼
                                    transaction.completed ──► Edge Function paddle-webhook
                                    (Paddle-Signature)          1. imzo (HMAC-SHA256, ≤5 daqiqa)
                                                                2. price id → bizning paket jadvali
                                                                3. tashkilot mavjudmi
                                                                4. add_purchased_credits(org, kredit,
                                                                   txn_…)  — takror kelsa ham 1 marta
                                                                5. payment_events ga yozuv
Balans o'sguncha sahifa har 3 soniyada yangilanadi ◄───────────────────────┘
```

Qoidalar (o'zgarmaydi):

- **Karta ma'lumoti bizga hech qachon kelmaydi.** Uni Paddle'ning o'z oynasi
  (iframe) oladi; biz saqlamaymiz, ko'rmaymiz, log'ga yozmaymiz.
- **Command Center service key'ni olmaydi.** Kredit qo'shish (`add_purchased_credits`)
  faqat service role'ga ruxsat etilgan, shuning uchun webhook Command Center'da
  emas, Supabase Edge Function'da ishlaydi.
- **Miqdorni brauzer belgilamaydi.** `customData` faqat "kim uchun" ekanini aytadi;
  nechta kredit qo'shilishi Paddle price id bo'yicha bizning paket jadvalidan
  olinadi. Noma'lum price yoki mavjud bo'lmagan tashkilot — kredit qo'shilmaydi,
  hodisa `rejected` bo'lib yoziladi (pul olingan — odam hal qiladi: Paddle'da
  qaytarish yoki qo'lda `grant`).
- **Standart (operator) tashkiloti** kredit to'lamaydi, unga "Sotib olish" ko'rsatilmaydi.
- Paddle sozlanmagan bo'lsa (token bo'sh) panel umuman ko'rinmaydi.

### Paketlar

Kod ichida belgilangan (`supabase/functions/_shared/paddle.ts` va
`command-center/lib/paddle.ts` — test ikkalasi bir xilligini tekshiradi):

| Paket | Kredit | Env (Command Center) | Secret (Edge Function) |
| :-- | --: | :-- | :-- |
| Starter | 1 000 | `NEXT_PUBLIC_PADDLE_PRICE_STARTER` | `PADDLE_PRICE_STARTER` |
| Creator | 5 000 | `NEXT_PUBLIC_PADDLE_PRICE_CREATOR` | `PADDLE_PRICE_CREATOR` |
| Studio | 20 000 | `NEXT_PUBLIC_PADDLE_PRICE_STUDIO` | `PADDLE_PRICE_STUDIO` |

Narxni (dollarda) Paddle'da o'zingiz qo'yasiz. Kreditning qiymati Credits
sahifasidagi narx jadvaliga (`credit_prices`, masalan `usd` birligi) bog'liq —
paket narxini shu bilan moslang. Misol uchun `usd = 100` (1 dollar xarajat = 100
kredit) bo'lsa, 1 000 kredit ≈ 10 dollarlik xarajat; paket narxi bundan yuqori
bo'lishi kerak (marja). Price id bo'sh qoldirilgan paket sahifada ko'rsatilmaydi.

### Ochiq narxlar sahifasi — `/pricing`

Kirishsiz ochiladi (landing header va footer'dan havola bor). Narx **kodda yo'q** —
faqat ikki manbadan:

1. Paddle sozlangan bo'lsa (4-bo'lim) — brauzerda Paddle'ning o'zidan
   (`Paddle.PricePreview`): mijozning mamlakati, valyutasi va soliqiga mos, to'lov
   oynasi so'raydigan aynan o'sha summa. Sahifa aynan Paddle sotayotgan paketlarni
   ko'rsatadi.
2. Zaxira (preview yuklanguncha yoki ishlamasa) va Paddle hali ulanmagan bo'lsa —
   public env'dagi ko'rinadigan narx, yozilganidek:

   ```dotenv
   NEXT_PUBLIC_PRICE_DISPLAY_STARTER=$10
   NEXT_PUBLIC_PRICE_DISPLAY_CREATOR=$45
   NEXT_PUBLIC_PRICE_DISPLAY_STUDIO=$160
   ```

   (Bu faqat misol — o'zingiz Paddle'da qo'ygan narxni yozing; ikkalasi bir xil bo'lsin.)

Ikkalasi ham bo'lmasa sahifa **"Narxlar tez orada"** deydi — hech qachon o'ylab
topilgan raqam chiqmaydi. Tizimga kirgan foydalanuvchi qo'shimcha ravishda joriy
stavkalarni ko'radi (`credit_prices`: `video_minute` × (1+marja) va `job_minimum`);
kirmagan mehmonga ular ko'rsatilmaydi (0020 RLS), buning o'rniga "kirgach ko'rinadi"
deyiladi. `NEXT_PUBLIC_CREDITS_EXPIRY_MONTHS` bo'sh — "kreditlar muddati tugamaydi"
(tizim ham shunday).

---

## 1. Bazani tayyorlash — 0021 migratsiyasi (bir marta)

0018 (tashkilotlar) va 0020 (kreditlar) allaqachon qo'llangan bo'lishi kerak.
Supabase → **SQL Editor** → `supabase/migrations/0021_credit_refunds.sql` faylining
butun matnini qo'yib **Run**. Qayta ishga tushirish xavfsiz.

Tekshiruv (har bir ustun `true` bo'lishi kerak):

```sql
select
  (select count(*) from information_schema.tables where table_schema = 'public'
    and table_name in ('payment_events', 'credit_refunds')) = 2
    as tables_exist,
  (select bool_and(relrowsecurity) from pg_class
    where oid in ('public.payment_events'::regclass, 'public.credit_refunds'::regclass))
    as rls_enabled,
  not has_table_privilege('authenticated', 'public.payment_events', 'SELECT')
    and not has_table_privilege('authenticated', 'public.credit_refunds', 'SELECT')
    and not has_table_privilege('anon', 'public.payment_events', 'SELECT')
    and not has_table_privilege('service_role', 'public.credit_refunds', 'INSERT')
    as tables_not_writable_directly,
  not has_function_privilege('authenticated',
    'public.refund_purchased_credits(text,text,numeric,text,text)', 'EXECUTE')
    and not has_function_privilege('anon',
    'public.record_payment_event(text,text,text,timestamptz,text,text,uuid,text,text,numeric,text,bigint)', 'EXECUTE')
    and has_function_privilege('service_role',
    'public.refund_purchased_credits(text,text,numeric,text,text)', 'EXECUTE')
    as service_only_functions,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prosecdef
      and p.proname in ('record_payment_event', 'refund_purchased_credits')
      and exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%')) = 2
    as definer_functions_pin_search_path;
```

0021 nima qo'shadi:

- `payment_events` — kelgan har bir webhook hodisasi: nima qaror qilindi
  (`processed | duplicate | ignored | rejected | failed`) va nima uchun. Faqat
  id'lar va summalar — ism, email, manzil, karta yo'q.
- `credit_refunds` — har bir qaytarish/chargeback: qancha so'raldi, qancha
  olindi, qancha **olib bo'lmadi** (`shortfall`).
- `refund_purchased_credits(...)`, `record_payment_event(...)` — faqat service role.

## 2. Paddle sandbox akkaunti

1. <https://sandbox-vendors.paddle.com/signup> da ro'yxatdan o'ting (sandbox'da
   haqiqiy pul yurmaydi, hujjat tekshiruvi yo'q).
2. **Paddle → Checkout → Checkout settings → Default payment link** ga
   `https://nightshift-ai.studio/all-channels/credits` ni yozing. Paddle
   checkout ochishdan oldin shu maydon to'ldirilgan bo'lishini talab qiladi.
   (Sandbox'da domen tasdig'i shart emas; production'da domen tasdiqlanadi — 7-bo'lim.)

## 3. Mahsulot va narxlar

**Paddle → Catalog → Products → New product**:

- Nomi: `Nightshift credits`, Tax category: **Standard digital goods** (yoki
  Paddle taklif qilgan SaaS toifasi).
- Shu mahsulotga **uchta narx** (Prices → New price), har biri **One-time**
  (takrorlanmaydigan, obuna emas):
  - `Starter — 1,000 credits`
  - `Creator — 5,000 credits`
  - `Studio — 20,000 credits`
- Har bir narxning id'sini (`pri_01…`) nusxalang — ular 4- va 5-bo'limda kerak.

Miqdorni (quantity) mijoz o'zgartira olmasin: narx sozlamasida quantity
min = max = 1 qoldiring. (O'zgartirsa ham xavfli emas — webhook kreditni
`paket × quantity` qilib hisoblaydi.)

## 4. Command Center: client-side token va env

**Paddle → Developer tools → Authentication → Client-side tokens → New** —
`test_…` bilan boshlanadigan token. U brauzer uchun mo'ljallangan (ochiq),
API key emas. **API key'ni hech qayerga qo'ymang — u kerak emas.**

Server (`/opt/nightshift/.env.web`, `deploy/.env.web.example` ga qarang; odatda
GitHub o'zgaruvchilari orqali `deploy_web.yml` yozadi):

```dotenv
NEXT_PUBLIC_PADDLE_ENV=sandbox
NEXT_PUBLIC_PADDLE_CLIENT_TOKEN=test_xxxxxxxxxxxxxxxxxxxx
NEXT_PUBLIC_PADDLE_PRICE_STARTER=pri_01...
NEXT_PUBLIC_PADDLE_PRICE_CREATOR=pri_01...
NEXT_PUBLIC_PADDLE_PRICE_STUDIO=pri_01...
```

`NEXT_PUBLIC_*` build vaqtida sahifaga yoziladi — o'zgartirgandan keyin
**qayta build** kerak (`docker compose up -d --build` yoki `deploy_web.yml` ni qayta ishga tushirish).
Token muhitga mos bo'lishi shart: `sandbox` ↔ `test_…`, `production` ↔ `live_…`;
mos kelmasa panel yashiriladi (yarim yo'lda qolgan production'ga o'tish
noto'g'ri Paddle'ni ochmasligi uchun).

## 5. Webhook: Edge Function'ni deploy qilish

> **Sandbox himoyasi (`PADDLE_WEBHOOK_ENV`, `PADDLE_TEST_ORG_IDS`) — egasi
> qiladigan qadam.** Edge Function'lar **avtomatik deploy qilinmaydi**: bu
> o'zgarish ishlayotgan funksiyaga siz qo'lda qayta deploy qilmaguningizcha
> yetib bormaydi, va ungacha sandbox'dagi test karta har qanday ish maydoniga
> haqiqiy kredit qo'sha oladi. Tartib muhim:
>
> 0. Avval **0291** migratsiyasini qo'llang (`supabase/migrations/0291_payment_events_sandbox.sql`,
>    `docs/MIGRATIONS.md`). Usiz sandbox to'lovi oddiy to'lov kabi yozilardi:
>    referal mukofoti, birinchi to'lov va daromad hisobotlariga kirardi. 0291
>    qo'llanmagan bo'lsa, `PADDLE_WEBHOOK_ENV=sandbox` dagi funksiya event'ni yoza
>    olmaydi va Paddle uni 0291 qo'llanguncha qayta yuboradi (production esa
>    kutmaydi).
> 1. Avval secret'larni qo'ying (pastdagi "Secret'larni Supabase'ga qo'yish"):
>    sandbox'da `PADDLE_WEBHOOK_ENV=sandbox` va `PADDLE_TEST_ORG_IDS=<test
>    tashkilot uuid>,…`; live'da `PADDLE_WEBHOOK_ENV=production`.
> 2. Command Center uchun GitHub repository **variable** `PADDLE_TEST_ORG_IDS`
>    ga xuddi shu uuid'larni yozing va `deploy_web.yml` ni qayta ishga tushiring.
> 3. Keyin `supabase functions deploy paddle-webhook --no-verify-jwt --project-ref <REF>`.
>
> `PADDLE_WEBHOOK_ENV` qo'yilmagan (yoki noto'g'ri yozilgan) funksiya hech kimga
> hech narsa bermaydi va Paddle'ga **503** qaytaradi — shunda Paddle o'sha
> event'ni keyinroq qayta yuboradi va siz qiymatni qo'ygach u kreditlanadi.
> Refund va chargeback har doim o'tadi. Ish maydonida **allaqachon bor**
> obunaning bekor qilinishi, pauzasi va `past_due` holati ham kutmaydi — darhol
> yoziladi. Beradigan holatlar (`active`, `trialing`) va baza hali ko'rmagan
> obunaning har qanday holati 503 bilan kutadi: yangi `past_due` yozuvi pullik
> tarif hisoblanadi.
> Paddle o'z qayta urinishlarini tugatib qo'ygan bo'lsa ham event yo'qolmaydi:
> uni Paddle dashboard'idagi notification'lar (webhook yetkazishlari) ro'yxatidan
> qo'lda qayta yuborish (replay) mumkin.

### 503 retry va 200 terminal rad etish — farqi

`PADDLE_WEBHOOK_ENV` bo‘sh yoki noma’lum bo‘lsa, grant kutadi: HTTP **503**,
`payment_events.status=failed`. Haqiqiy muhit va secret mosligini tuzatgach,
Paddle retry/replay ayni event’ni bir marta qayta ishlashi mumkin; keyingi replay
ikkinchi grant bermaydi. Bu to‘g‘ri imzolangan, qolgan tekshiruvlardan o‘tgan
grant uchun; noto‘g‘ri imzo **401** bo‘lib, hech qanday grant/audit event yozilmaydi.

Ammo qiymat haqiqiy **`sandbox`** bo‘lib, tashkilot ro‘yxatda bo‘lmasa, javob
**200**, status **`rejected`** — terminal. Keyin `production`ga almashtirish yoki
tashkilotni allowlist’ga qo‘shish ayni event’ni tiklamaydi: replay avvalgi
`rejected` natijani qaytaradi. Allowlist o‘zgarishi faqat yangi event’lar uchun.
Sinov kartasidagi pulni haqiqiy to‘lov deb qabul qilmang.

### Terminal event uchun egasi nazoratidagi recovery

1. Yangi live checkout’larni ochishdan oldin Edge Function secret’i haqiqatan
   qaysi Paddle muhitiga tegishli ekanini va `PADDLE_WEBHOOK_ENV`, live narxlar,
   Command Center muhiti mosligini tekshiring. Secret qiymatini log/chatga yozmang.
2. Paddle’ning **live** dashboard’ida to‘lov haqiqatan yakunlanganini tekshiring:
   transaction/event/subscription identifikatorlari, tashkilot, mahsulot, summa,
   valyuta va davrni yozib oling. Sandbox yoki test karta tranzaksiyasi uchun
   production kredit/balans/entitlement’ni qo‘lda bermang.
3. Nightshift audit va ledger’larini taqqoslang: pack krediti, API balansi,
   obuna holati va davriy entitlement’lar alohida. Shu transaction/davr uchun
   avvalgi grant, qo‘lda tuzatish, refund, chargeback va hold recovery bor-yo‘qligini
   tekshiring. Bir xil holatni ikki operator tuzatmasligi uchun yagona recovery
   yozuvi va mas’ulini belgilang; noaniq holatda yangi grant bermang.
4. Egasi aniq remedy’ni tasdiqlasin: haqiqiy to‘lovni Paddle orqali qaytarish
   yoki faqat tekshirilgan yetishmayotgan entitlement’ni mavjud vakolatli,
   auditli qo‘llab-quvvatlash amali orqali tiklash. API to‘lovi site-credit grant
   emas; obuna statusi/davri ham oddiy pack grant bilan teng emas. Kerakli tur
   uchun xavfsiz recovery amali mavjud bo‘lmasa, refund yoki alohida ko‘rib
   chiqilgan remediation kerak; yangi SQL’ni shu runbook’dan bajarmang.
5. Reason va original transaction/event/davrga bog‘langan recovery reference’ni
   saqlang; qayta urinishdan oldin natijani o‘qib tasdiqlang. Manual grantning
   idempotentligi kafolatlanmagan bo‘lsa, uni ko‘r-ko‘rona qaytarmang. Keyingi
   refund/chargeback shu qo‘lda berilgan kompensatsiya bilan ham reconcile
   qilinishini tekshiring — webhook uni avtomatik topadi deb hisoblamang.

`payment_events` qatorini o‘chirish, statusini `failed`ga almashtirish yoki event
ID’sini yangilab resend qilish orqali grantni majburlamang: bu idempotency va
refund auditini buzadi. Terminal rad etilgan event saqlanadi; recovery alohida
izchil audit iziga ega bo‘ladi. Bu yo‘riqnoma runtime semantikasini o‘zgartirmaydi.

Supabase CLI kerak (<https://supabase.com/docs/guides/cli>). `<REF>` — Supabase
loyihangiz id'si (Settings → General → Reference ID).

```bash
cd nightshift-ai-studio            # repo ildizi
supabase login
supabase functions deploy paddle-webhook --no-verify-jwt --project-ref <REF>
```

`--no-verify-jwt` **majburiy**: Paddle Supabase JWT yubormaydi, u o'z imzosini
yuboradi — funksiya o'sha imzoni tekshiradi. Bu flag'siz Paddle har safar 401 oladi.

Funksiya manzili:

```
https://<REF>.supabase.co/functions/v1/paddle-webhook
```

### Paddle'da webhook manzili (notification destination)

**Paddle → Developer tools → Notifications → New destination**:

- Type: **Webhook**, URL: yuqoridagi funksiya manzili.
- Events: `transaction.completed`, `adjustment.created`, `adjustment.updated`
  (boshqalari ham kelsa zarari yo'q — 200 bilan `ignored` bo'ladi).
- Agar "usage type" so'ralsa — simulyatsiya ham ishlashi uchun **Platform and simulation**.
- Saqlagandan keyin **Secret key** (`pdl_ntfset_…`) ni oching va nusxalang.

### Secret'larni Supabase'ga qo'yish

Shell tarixida qolmasligi uchun faylga yozib, fayl orqali bering:

```bash
cat > /tmp/paddle.env <<'EOF'
PADDLE_WEBHOOK_SECRET=pdl_ntfset_...
PADDLE_PRICE_STARTER=pri_01...
PADDLE_PRICE_CREATOR=pri_01...
PADDLE_PRICE_STUDIO=pri_01...
PADDLE_WEBHOOK_ENV=sandbox
PADDLE_TEST_ORG_IDS=<test tashkilot uuid>,<yana biri>
EOF
supabase secrets set --env-file /tmp/paddle.env --project-ref <REF>
rm /tmp/paddle.env
supabase secrets list --project-ref <REF>    # faqat nomlar va hash ko'rinadi
```

(Bitta qiymat uchun: `supabase secrets set PADDLE_WEBHOOK_SECRET=... --project-ref <REF>`.)

`SUPABASE_URL` va `SUPABASE_SERVICE_ROLE_KEY` ni **qo'ymang** — Supabase ularni
har bir Edge Function'ga o'zi beradi. Service key shu funksiyadan tashqariga
chiqmaydi.

`PADDLE_WEBHOOK_ENV` — funksiyadagi secret qaysi Paddle'niki: `production` yoki
`sandbox`. Boshqa har qanday qiymat (bo'sh ham) — **hech narsa berilmaydi**, 503.
Sandbox'da funksiya faqat `PADDLE_TEST_ORG_IDS` dagi tashkilotlarga kredit, tarif
va API balansini beradi; qolgan har bir to'lov `rejected` ("sandbox: this
organization is not in PADDLE_TEST_ORG_IDS") bo'lib yoziladi. Sababi: sandbox
notification destination'ining secret'i bilan deploy qilingan funksiya sandbox
event'ini live event'dan ajrata olmaydi — event'ning o'zida qaysi muhitdan
kelgani yo'q — va test karta (`4242 …`) hammaga ochiq. Command Center ham
sandbox'da Sotib olish / tarif / API to'ldirish tugmalarini faqat
`PADDLE_TEST_ORG_IDS` dagi ish maydonlariga ko'rsatadi (`deploy/.env.web.example`);
ikkala ro'yxat bir xil bo'lishi kerak.

**Himoyani ikki qavat qiling.** `PADDLE_TEST_ORG_IDS` dagi har bir test ish
maydonini owner analytics hub'ida **internal** deb belgilang (u daromad va
mijoz raqamlariga kirmaydi), va uning egasini do'st taklifi (friend invite /
referal) havolalaridan uzoq tuting: test hisobi birovning havolasi orqali
qo'shilmasin. 0291 sandbox to'lovini baribir hisobga olmaydi; bu — agar biror
narsa noto'g'ri sozlansa, zaxira.

Price id'lar ikki joyda turadi (Command Center env'ida — tugmalar uchun;
Supabase secret'larida — kredit hisoblash uchun). Ikkalasi bir xil bo'lishi
kerak: Supabase'da yo'q price bilan to'langan xarid `rejected` bo'ladi.

## 6. Sinash (sandbox)

### a) Paddle webhook simulyatori

**Paddle → Developer tools → Simulations → New simulation** → destination'ni
tanlang → *Single event* → `transaction.completed` → **Run**.

Simulyator namunaviy ma'lumot yuboradi (begona `custom_data` va price id), shuning
uchun kutilgan natija: Paddle'da **200**, bazada `rejected` yozuvi — bu imzo va
manzil to'g'ri ishlayotganini ko'rsatadi. Payload'ni tahrirlab
`custom_data.org_id` ga haqiqiy tashkilot id'sini va `items[0].price.id` ga
Starter price id'sini qo'ysangiz — kredit haqiqatan qo'shiladi.

```sql
select event_id, event_type, status, detail, received_at
from public.payment_events order by received_at desc limit 20;
```

401 kelsa: `PADDLE_WEBHOOK_SECRET` noto'g'ri yoki deploy `--no-verify-jwt`
siz qilingan (Supabase logs'da farqini ko'rasiz: bizning funksiya
`signature mismatch` deb yozadi).

### b) Haqiqiy sandbox xaridi

1. `PADDLE_TEST_ORG_IDS` dagi test tashkilotni oching (owner/admin sifatida) →
   **Credits**. Ro'yxatda bo'lmagan tashkilotda sandbox'da tugma umuman ko'rinmaydi.
2. Paketni tanlang → **Sotib olish** → Paddle oynasida test karta:
   `4242 4242 4242 4242`, muddati — kelajakdagi istalgan oy, CVC `100`.
3. To'lovdan keyin sahifa "To'lov qabul qilindi…" deydi va bir necha soniyada
   balans o'sadi; Transactions jadvalida `purchase` qatori paydo bo'ladi.

```sql
select kind, amount, balance_after, external_id, note, created_at
from public.credit_transactions order by id desc limit 10;
```

Xuddi shu webhook'ni simulyatordan yoki Paddle'dan qayta yuborsangiz ham kredit
ikkinchi marta qo'shilmaydi (`external_id` = Paddle transaction id).

### c) Qaytarish (refund)

Paddle → Transactions → xaridni oching → **Refund** (to'liq yoki qisman). Sandbox'da
tasdiqlangandan keyin `adjustment.updated` (status `approved`) keladi va Credits
jadvalida manfiy `refund` qatori paydo bo'ladi. Qisman qaytarishda kredit
qaytarilgan pul ulushiga mutanosib olinadi (masalan 25% pul → 25% kredit).

## 7. Production'ga o'tish

1. <https://vendors.paddle.com> da **live** akkaunt (sandbox'dan alohida; hamma narsa
   qaytadan yaratiladi — id'lar boshqacha bo'ladi).
2. **Seller verification** (pastdagi bo'lim) va **domen tasdig'i**:
   Paddle → Checkout → Website approval → `nightshift-ai.studio`.
3. Live'da xuddi shu mahsulot va 3 ta narx; live client-side token (`live_…`);
   Default payment link = `https://nightshift-ai.studio/all-channels/credits`.
4. Live notification destination (xuddi shu funksiya URL'i) → yangi secret key.
5. Supabase secret'larini live qiymatlarga almashtiring (5-bo'limdagi fayl usuli):
   `PADDLE_WEBHOOK_SECRET`, `PADDLE_PRICE_*` va **`PADDLE_WEBHOOK_ENV=production`**
   (bo‘sh/noma’lum qiymat — 503 retry; eski `sandbox` qiymati esa ro‘yxatda yo‘q
   live tashkilotga **200 terminal rejected** beradi, replay uni tiklamaydi).
   Live savdoni ochishdan oldin secret/muhit juftligini tekshiring. Sandbox himoyasi kodi bir marta
   deploy qilingan bo'lsa, funksiyani qayta deploy qilish shart emas.
   `PADDLE_TEST_ORG_IDS` production'da e'tiborga olinmaydi — uni ikkala joydan
   (Supabase secret va GitHub variable) o'chirsangiz bo'ladi.
6. Command Center env: `NEXT_PUBLIC_PADDLE_ENV=production`, live token, live
   price id'lar → qayta build.
7. Kichik haqiqiy xarid qiling, ledger'ni tekshiring, keyin Paddle'dan refund qiling.

Bitta funksiya bir vaqtda bitta muhitga (sandbox yoki live) xizmat qiladi — secret
kimniki bo'lsa, o'sha muhitning imzosi o'tadi.

## Paddle seller verification talablari

Paddle Merchant of Record bo'lgani uchun live to'lovdan oldin biznesni va saytni
tekshiradi. Odatda so'raladi:

- **Shaxs/biznes ma'lumotlari**: yuridik nom, manzil, egasining hujjati (KYC),
  to'lov olinadigan bank hisobi.
- **Ishlab turgan sayt** (`https://nightshift-ai.studio`): mahsulot nima qilishi
  aniq yozilgan, **narxlar ochiq ko'rinadi** (kirishsiz), aloqa uchun email.
- **Terms of Service**, **Privacy Policy** va **Refund Policy** — shu domenda,
  kirishsiz ochiladi. `/terms`, `/privacy`, `/refund` va `/pricing` jonli; refund
  siyosati — alohida `/refund` sahifasi (Terms 8-bo'limini, ayniqsa 8.6–8.7 ni bir
  joyda takrorlaydi; yangi va'da qo'shmaydi, qaytarish muddatini Paddle Buyer Terms
  va qonunga qoldiradi).
- Mahsulot Paddle'ning Acceptable Use Policy'siga mos bo'lishi.

**Kod tomonidan tayyor (bu PR):**

- [x] **`/pricing`** — kirishsiz, uchta paket, kredit soni va narxi (Paddle preview yoki
      `NEXT_PUBLIC_PRICE_DISPLAY_*`), kredit nimaga yetishi, Paddle — Merchant of Record,
      soliq to'lov oynasida ko'rsatilishi, Terms va Paddle Buyer Terms havolalari.
- [x] **`/terms` 8-bo'lim** endi *"TEMPLATE — NOT IN EFFECT"* emas: oldindan to'langan
      kreditlar nima, band (reservation) → haqiqiy sarf yechiladi (banddan ko'p emas) →
      muvaffaqiyatsiz run'da band to'liq qaytadi, kreditlar muddati (env; bo'sh =
      tugamaydi), Paddle — Merchant of Record va reseller, buyurtma Paddle bilan
      ([Buyer Terms](https://www.paddle.com/legal/checkout-buyer-terms)), qaytarish
      Paddle siyosati va qonun bo'yicha, refund/chargeback ishlatilmagan kreditni olib
      qo'yadi (0021). Tepada "yurist ko'rib chiqishini kutmoqda" degan ochiq izoh.
- [x] **`/privacy`** provayderlar jadvalida **Paddle** va "Payments" paragrafi: karta va
      hisob-kitob ma'lumoti Paddle'da; bizga faqat tranzaksiya/refund id'lari, summa va
      valyuta, kredit soni, tashkilot (va foydalanuvchi) id'si keladi.

**Egasi qiladigan ishlar (live'dan oldin):**

- [ ] `/pricing` da narx ko'rinsin: live Paddle sozlamalari (4-bo'lim) yoki kamida
      `NEXT_PUBLIC_PRICE_DISPLAY_*` → qayta build. "Narxlar tez orada" qolmasin.
- [ ] `NEXT_PUBLIC_LEGAL_*` (nom, email, mamlakat, sana) — `/terms` va `/privacy` da
      **NOT CONFIGURED** belgisi qolmasin (`docs/GOOGLE_OAUTH_VERIFICATION.md`, 1-bo'lim).
- [ ] Shartlar (ayniqsa 8-bo'lim) va Maxfiylik siyosatini yurist ko'rib chiqsin; o'zgarsa
      `NEXT_PUBLIC_LEGAL_EFFECTIVE_DATE` ni yangilang.
- [ ] Paddle arizasida: Pricing URL `https://nightshift-ai.studio/pricing`, Terms
      `…/terms`, Privacy `…/privacy`, Refund policy `…/refund`.

Sandbox uchun bularning hech biri shart emas.

## Kuzatish

Odam aralashishi kerak bo'lgan hodisalar (pul olingan, kredit qo'shilmagan yoki
Paddle qayta urinib ko'ryapti). Webhook yetarli ishonch bo'lmagan to'lovni
(masalan, `totals` mos kelmasa) kredit qilmaydi va `rejected` deb yozadi — shu
so'rov aynan ularni ko'rsatadi, uni vaqti-vaqti bilan ishga tushiring:

```sql
select provider, event_id, event_type, status, detail, org_id, transaction_id, received_at
from public.payment_events
where status in ('rejected', 'failed')
order by received_at desc;
```

Qaytarishda olib bo'lmagan kreditlar (mijoz ularni allaqachon videoga sarflagan):

```sql
select refund_id, purchase_external_id, org_id, reason, requested, taken, shortfall, created_at
from public.credit_refunds where shortfall > 0 order by created_at desc;
```

### Nega balans manfiy bo'lmaydi

0020 `balance >= 0` va `reserved <= balance` ni CHECK bilan kafolatlaydi va
`reserve_credits` / `add_purchased_credits` "qarz" tushunchasini bilmaydi. Qarzni
yuritish ularni o'zgartirishni talab qilardi (additive emas) va keyingi xaridni
jimgina "yeb qo'yardi". Shuning uchun refund faqat **mavjud** (band qilinmagan)
kreditni oladi — ishlayotgan run'ning bandiga tegmaydi — qolgani `shortfall`
sifatida yoziladi va ledger izohida ochiq aytiladi. Chargeback'da shortfall bo'lsa
bu yo'qotilgan pul: tashkilotni to'xtatish yoki yo'qligini siz hal qilasiz.

Bitta xaridning qaytarishlari yig'indisi xarid miqdoridan oshmaydi. Chargeback
keyinchalik bekor qilinsa (`chargeback_reverse`), kredit avtomatik qaytarilmaydi —
kerak bo'lsa Credits sahifasidan `grant` qiling.

## Muammolar

| Belgi | Sabab | Yechim |
| :-- | :-- | :-- |
| Credits'da "Sotib olish" paneli yo'q | Standart tashkilot; yoki token/price bo'sh; yoki token muhitga mos emas | Boshqa tashkilotni oching; env'ni tekshirib qayta build |
| "Faqat owner yoki admin…" | Siz editor/viewer'siz | Tashkilot owner'i sotib oladi |
| Paddle oynasi "Something went wrong" | Default payment link qo'yilmagan; live'da domen tasdiqlanmagan | 2-bo'lim / 7-bo'lim |
| Webhook 401 | Secret noto'g'ri yoki `--no-verify-jwt` yo'q | 5-bo'lim |
| `rejected: sandbox: this organization is not in PADDLE_TEST_ORG_IDS` | Sandbox'da ro'yxatda yo'q ish maydoni to'ladi | Test to‘lovi uchun kutilgan himoya. Ro‘yxat o‘zgarishi faqat yangi event’ga; eski event replay bilan tiklanmaydi. Haqiqiy live to‘lov bo‘lsa 5-bo‘limdagi terminal recovery tartibi |
| `failed: PADDLE_WEBHOOK_ENV is not set …`, Paddle'da 503 | Funksiyada `PADDLE_WEBHOOK_ENV` yo'q | `supabase secrets set PADDLE_WEBHOOK_ENV=production` (yoki `sandbox`); Paddle qayta yuboradi |
| Log: ``PADDLE_WEBHOOK_ENV must be exactly `production` or `sandbox` ``, hamma grant 503 | Qiymat noto'g'ri yozilgan — ko'pincha `live` (Dodo'ning so'zi), qo'shtirnoq yoki bo'sh joy | Aynan `production` yoki `sandbox` yozing: `supabase secrets set PADDLE_WEBHOOK_ENV=production`; qayta deploy; Paddle qayta yuboradi |
| Log: `N entr(y/ies) in PADDLE_TEST_ORG_IDS are not organization uuids and were skipped` | Ro'yxatda xato uuid, yoki `;` bilan ajratilgan (ajratuvchi faqat vergul yoki bo'sh joy) | Har bir uuid'ni vergul bilan ajratib qayta yozing, ikki joyda ham (Supabase secret va GitHub variable) |
| Sandbox'da yangi obunaning `past_due`/`canceled` holati 503, `PADDLE_WEBHOOK_ENV` qo'yilmagan | Baza ko'rmagan obuna: yangi `past_due` yozuvi pullik tarif bo'lardi | `PADDLE_WEBHOOK_ENV` ni qo'ying; Paddle qayta yuboradi |
| `rejected: price … is not a credit pack` | Supabase'da `PADDLE_PRICE_*` yo'q yoki boshqa | `supabase secrets set …` |
| `rejected: organization does not exist` | Tashkilot o'chirilgan / payload qo'lda yasalgan | Paddle'da refund yoki qo'lda `grant` |
| `failed: purchase not recorded yet` | Refund xariddan oldin keldi | Kutish — Paddle qayta yuboradi |
| `rejected: API top-up not in USD` / `totals are not in USD` | Tranzaksiya USD'da emas | Paddle'da refund yoki qo'lda `api_adjust_balance` |
| `rejected: … paid partly from Paddle credit` | To'lovning bir qismi mijozning Paddle kredit balansidan qoplangan (`totals.credit`); paket yoki API top-up | Haqiqatan to'langan summaga qarab qo'lda `grant` / `api_adjust_balance`, yoki Paddle'da refund |
| `rejected: … do not match its line price` | Paddle `totals` qator narxiga mos emas (narx o'zgartirilgan, kam to'langan) | `payment_events.amount_minor` va Paddle'dagi tranzaksiyani solishtiring; qo'lda kredit yoki refund |
| `rejected: … inconsistent` / `grand total differs from its total` | `total ≠ subtotal + tax` yoki `grand_total ≠ total` (kredit yashirilgan bo'lishi mumkin) | Xuddi shunday: tekshirib, qo'lda kredit yoki refund |
| `rejected: … cannot be read` | `subtotal`/`tax`/`total` yo'q yoki o'qib bo'lmaydi | Paddle'dagi tranzaksiyani oching; qo'lda kredit yoki refund |
| To'lov bo'ldi, kredit 1 daqiqada tushmadi | Webhook yetib bormadi | Paddle → Notifications → destination → loglar; `payment_events` |

## Xavfsizlik

- `PADDLE_WEBHOOK_SECRET` va service key faqat Supabase secret'larida. Git'ga,
  chatga, log'ga — hech qachon. Funksiya log'ga faqat hodisa id'si va qaror
  sababini yozadi.
- Paddle API key bu integratsiyaga **kerak emas** — yaratmang yoki hech qayerga qo'ymang.
- Secret almashtirish: Paddle'da yangi secret'ni oling va darhol
  `supabase secrets set PADDLE_WEBHOOK_SECRET=…` qiling; almashtirish oralig'ida
  imzo o'tmay qolgan hodisalarni Paddle qayta yuboradi.
- Imzo 5 daqiqadan eski bo'lsa rad etiladi (qayta yuborilgan eski so'rov o'tmaydi).

## 8. API balansi (0031) — ixtiyoriy summada to'ldirish

Ochiq API (`/api/v1`, `docs/API.md`) kreditlardan alohida, **AQSh sentida**
oldindan to'lanadigan balansdan to'lanadi. Mijoz **Developers** sahifasida
$5 dan $5 000 gacha istalgan summani kiritadi; Command Center server'i Paddle
API orqali shu summaga **non-catalog price** bilan tranzaksiya yaratadi,
brauzer esa Paddle overlay'ini shu tranzaksiya bilan ochadi. Karta ma'lumotlari
faqat Paddle'da. Balansni webhook (`paddle-webhook`, service role)
`api_add_topup()` orqali qo'shadi — bitta Paddle tranzaksiyasi bir marta.

1. Supabase SQL Editor'da `supabase/migrations/0031_public_api.sql` ni
   ishga tushiring (0030 dan keyin). Fayl oxiridagi "Verify" so'rovida hamma
   ustun `true` bo'lishi kerak.
2. Paddle → Catalog → Products → **New product**: nomi masalan
   "Nightshift API balance top-up", tax category "Standard digital goods".
   Narx (price) yaratish shart emas — summani server har safar o'zi beradi.
   Mahsulot id'sini (`pro_…`) yozib oling.
3. Paddle → Developer tools → Authentication → **API key** yarating
   (transactions: write, invoices/transactions: read). Sandbox va production
   kalitlari alohida — `NEXT_PUBLIC_PADDLE_ENV` ga mos bo'lsin.
4. GitHub → Settings → Environments → `production`:
   * Secret `PADDLE_API_KEY` = 3-banddagi kalit;
   * Variable `PADDLE_API_TOPUP_PRODUCT_ID` = 2-banddagi `pro_…`.
   So'ng **Deploy web** ni qayta ishga tushiring (yoki serverdagi
   `.env.web` ga qo'shing va `up -d`).
5. Webhook: `supabase secrets set PADDLE_API_TOPUP_PRODUCT_ID=pro_…` va
   `supabase functions deploy paddle-webhook --no-verify-jwt` (yangi kod shu
   mahsulotdan boshqa qatorni API balansiga hech qachon qo'shmaydi).
6. Sinash (sandbox): Developers → Activate API → Billing → $5 → test karta.
   Bir necha soniyada balans $5.00, daraja 1 bo'ladi;
   `select * from public.api_ledger order by id desc limit 5;`.

Narxlar `public.api_prices` jadvalida (standart: daqiqasiga 120 sent, video
uchun kamida 60 sent, publish bepul, HD yuklab olish = sayt kredit narxi ×
1,5 sent). O'zgartirish: `update public.api_prices set cents = 150 where unit =
'video_minute';`. Qo'lda tuzatish:
`select public.api_adjust_balance('<org uuid>', 500, 'sabab');`.
