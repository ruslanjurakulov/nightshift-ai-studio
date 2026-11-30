# Nightshift Brain arxitekturasi

**Qaror.** Nightshift Brain kanal dalillari va loyiha kontekstini foydalanuvchi ko‘rib chiqadigan ssenariy yoki tahrir rejasiga aylantiradi. Nightshift AI shu reja ustida suhbatlashish interfeysi. Nightshift Studio sahna, media, montaj, tasdiq va eksport uchun ish maydoni. `/[channel]/brain` sahifasi esa kanal va tashkilotdagi ishlarni kuzatish, dalilni tekshirish va kerakli loyihani ochish uchun xizmat qiladi. [Amaldagi AI shartnomasi](NIGHTSHIFT_AI.md) · [Studio navigatsiyasi](STUDIO_IA.md)

Hujjat kodda mavjud qismlar va ularni kengaytirish tartibini belgilaydi. Mavjud holat repodagi kodga tayangan.

## 1. Hozir ishlayotgan qismlar

| Qism | Kodda mavjud oqim | Kengaytiriladigan joy |
| --- | --- | --- |
| Brain sahifasi | Kanal ko‘rsatkichlari, izoh mavzulari, kredit sarfi, yaqindagi videolar va saqlangan personaj, uslub hamda brendlar soni. Kanal statistikasi va tashkilot faktlari alohida o‘qiladi. | Tashkilot va kanal ko‘lamini kartalarda aniq ko‘rsatish. Muayyan faol loyiha yoki dalildan Studio’ga davom etish. [Sahifa](../../command-center/app/%28app%29/%5Bchannel%5D/brain/page.tsx) · [Dashboard](../../command-center/components/brain/BrainDashboard.tsx) · [Tashkilot faktlari](../../supabase/migrations/0201_brain_org_facts.sql) |
| Nightshift AI | Suhbat, savol kartalari, `BRIEF v1`, variantlar, storyboard, navbatdagi holat va suhbatga qaytish. Model javobi tekshiriladi. Reja uchun vaqtli band va suhbat kvotasi bor. | Shu rejalash va tiklanish mexanizmini tahrir takliflariga moslashtirish. [AI yo‘li](../../command-center/app/api/brain/turn/route.ts) · [Rejalash](../../command-center/lib/brain/plan.ts) · [Plan lease](../../supabase/migrations/0211_ai_chat_plan_leases.sql) |
| Studio | Film drafti, sahna versiyalari, quote, foydalanuvchi tasdig‘idan keyingi start, Live, taymlayn va tayyor filmni tahrirlanadigan loyihaga ochish. | Brain rejasidan Studio’ning aniq sahnasi yoki klipiga havola. Tahrir taklifi tahrirchida ko‘rib chiqiladi. [Film rejasi](../../command-center/app/api/brain/film/route.ts) · [Montajga o‘tish](FILM_EDITOR_HANDOFF.md) |
| Tahlil va xotira | Kanal statistikasi, mavzu va fikr-mulohaza signallari dalil asosida o‘qiladi. Saqlangan personajlar va brendlar boshqa kontekst. | Tavsiyaning manbasi, ma’lumot vaqti va qo‘llanish doirasini ko‘rsatish. Kuzatuvni foydalanuvchi tasdiqlagan sozlamadan ajratish. [Research](RESEARCH_TOOLS.md) · [Intelligence](../INTELLIGENCE.md) |
| Owner Brain | Platforma faktlari va egasining AI suhbati alohida ruxsat hamda ikki bosqichli tekshiruv ostida. | Mijoz Brain’iga public proyeksiya orqali faqat mijozga ruxsat etilgan ma’lumot keladi. [Owner Brain](../OWNER_BRAIN.md) |

## 2. Mas’uliyat va ma’lumot oqimi

```mermaid
flowchart LR
    Dashboard["Nightshift Brain sahifasi"] --> Facts["Kanal va tashkilot dalillari"]
    Chat["Nightshift AI"] --> Context["Kontekst va ruxsat tekshiruvi"]
    Studio["Nightshift Studio"] --> Context
    Facts --> Context
    Context --> Plan["Rejalash va javobni tekshirish"]
    Plan <--> Adapter["Ruxsatli model adapteri"]
    Plan --> Review["Studio storyboard yoki tahrir taklifi"]
    Review -->|"Pullik ish"| Quote["Model, parametr va kredit narxi"]
    Quote --> Approve{"Foydalanuvchi tasdig‘i"}
    Review -->|"Mahalliy montaj"| Confirm{"Qo‘llash tasdig‘i"}
    Confirm --> Edit["Tasdiqlangan mahalliy montaj"]
    Approve --> Reserve["Kredit rezervi"]
    Reserve --> Worker["Mavjud navbat va worker"]
    Worker --> Events["Saqlangan ish holati va natijalar"]
    Events --> Studio
    Events --> Dashboard
    Edit --> Studio
```

- **Brain sahifasi.** Foydalanuvchi nimaga e’tibor berishi kerakligini ko‘radi. Kanal bo‘yicha ko‘rsatkich, olingan vaqt va tavsiya dalili yonma-yon chiqadi. `All channels` holatida tashkilot kreditlari jamlanadi. Kanalga tegishli ko‘rsatkichlar uchun kanal tanlanadi yoki mavjud yagona kanal ishlatiladi. [Kanal doirasi](../../command-center/lib/server/brain-channel.ts)
- **Nightshift AI.** G‘oyani aniqlaydi, yetishmayotgan ma’lumotni so‘raydi va tekshiriladigan reja qaytaradi. Prompt, tashqi izoh va foydalanuvchi yozgan loyiha metama’lumoti modelga ma’lumot sifatida beriladi. Server ularga buyruq vakolatini bermaydi. [Suhbat serveri](../../command-center/lib/server/brain/conversation.ts) · [Tashqi matn qoidasi](RESEARCH_TOOLS.md#the-untrusted_text-rule)
- **Studio.** Bir ish maydonida storyboard, Live, taymlayn va kutubxonani ochadi. Brain taklifi aniq loyiha versiyasi va tanlangan sahna yoki klipga bog‘lanadi. Tasdiqlangan montaj va eksport Studio’ning mavjud saqlash yo‘lidan yuradi. [Film va editor o‘rtasidagi uzatish](FILM_EDITOR_HANDOFF.md)
- **Server.** Mavjud Next.js ilovasidagi `lib/server/brain` va `/api/brain` xizmat chegarasi bo‘lib qoladi. Suhbatni yuborish, javobni tekshirish, loyiha drafti va quote mavjud amallarga uzatiladi. Media generatsiyasi, render va tiklanish film worker hamda navbat zimmasida. [Model adapteri](../../command-center/lib/server/brain/llm.ts) · [Film worker](../../tools/film_worker.py)

## 3. Brain sahifasining tuzilishi

| Bo‘lim | Foydalanuvchi ko‘radigan narsa | U yerdan qiladigan amali |
| --- | --- | --- |
| Umumiy ko‘rinish | Tanlangan tashkilot va kanal, ma’lumotning yangilangan vaqti, joriy loyiha va ishlashni to‘xtatgan sabab | Loyihani Studio’da ochish yoki tegishli kanalni tanlash |
| Kanal va tadqiqot | Kuzatuvlar, ko‘rsatkichlar, izoh mavzulari va dalil havolalari | Ruxsatli kanal ma’lumotini yangilash yoki tavsiyani Nightshift AI’ga olib o‘tish |
| Xotira | Personaj, uslub va brendga yo‘naltiruvchi havolalar hamda dalilga ega kanal signallari | Mavjud tegishli muharrirda yozuvni ochish |
| Ishlar va xarajat | Foydalanuvchiga ruxsat etilgan loyiha holati va haqiqiy kredit sarfi | Studio Live’da ishni kuzatish yoki kredit tafsilotini ochish |

Telefon tartibida davom ettiriladigan loyiha birinchi ko‘rinadi. Kartalar bitta ustunda joylashadi. Har karta ishlash uchun kerakli dalil va bitta asosiy amalni ko‘rsatadi. Reja tahriri va narx tasdig‘i konteksti bilan Studio’da ochiladi. Joriy `/brain` manzili, kanal tanlash va `/research` havolalari saqlanadi. [Joriy Dashboard komponenti](../../command-center/components/brain/BrainDashboard.tsx)

## 4. Kontekst, saqlash va versiya

| Obyekt | Asosiy manba | Bog‘lanish |
| --- | --- | --- |
| Ish doirasi | Server sessiyasi, tashkilot a’zoligi va tanlangan kanal | `org_id`, foydalanuvchi va ixtiyoriy kanal. Brauzerdagi ID server tekshiruviga kirish sifatida ishlatiladi. |
| Suhbat va ssenariy drafti | `ai_chat_sessions`, `ai_chat_messages` va `BRIEF v1` | Suhbat muallifiga tegishli. Loyiha yaratilgach, mavjud `film_link` yoki `handoff` ayni loyiha bilan bog‘laydi. |
| Film holati | `films`, `film_scenes`, `film_takes`, `film_segments`, `film_events` | Har amal `film_id`, loyiha versiyasi va tegishli sahna yoki take bilan tekshiriladi. |
| Montaj va eksport | Tasdiqlangan montaj reviziyasi, manba media va film snapshoti | Tayyor filmni muharrirda ochganda mavjud snapshot va editor loyiha ID’lari ishlatiladi. Yuklangan video oqimi o‘z editor loyihasi bilan boshlanadi. |
| Kanal dalili va xotira | Research RPC’lari, YouTube snapshotlari, mavjud signallar va kutubxona | Tavsiya o‘z daliliga, olingan vaqtga va kanalga bog‘lanadi. Taxmin «tavsiya» deb belgilab ko‘rsatiladi. |
| Kredit va operatsiya holati | Mavjud quote, rezerv, yechim va job yozuvlari | Reja versiyasi, narx, model, parametr va idempotency key bog‘lanadi. |

Suhbat reja haqidagi kontekstni, Film storyboardni, editor loyiha esa montajni saqlaydi. Ekranlar bu identifikatorlarni havolada olib yuradi. Tasdiqlangan editor reviziyasi montaj va eksportning asosiy ma’lumot manbai hisoblanadi. [Chat migratsiyasi](../../supabase/migrations/0199_studio_ai_chat.sql) · [Film ma’lumotlari](../../supabase/migrations/0166_films_core.sql) · [Snapshot migratsiyasi](../../supabase/migrations/0257_film_editor_handoff.sql)

## 5. Birinchi ikkita ishlash yo‘li

### G‘oyadan boshlash

1. Nightshift AI g‘oyani `BRIEF v1` ga joylaydi va yetishmayotgan savollarni beradi.
2. Brain strukturali ssenariy, sahnalar va davomiylikni qaytaradi. Studio qoralamani jonli ko‘rsatadi.
3. Foydalanuvchi rejani tahrirlaydi. Mavjud `quote_film` aniq versiyaning narxini hisoblaydi. Narx noma’lum bo‘lsa, holat sabab bilan chiqadi.
4. Tasdiqlangan quote `start_film` ga bitta idempotency key bilan beriladi. Live worker holatini ko‘rsatadi. Tahrir va eksport oxirgi tasdiqlangan Studio reviziyasiga bog‘lanadi. Uzun kanal videosi mavjud `Run now` tasdiqlash yo‘lidan o‘tadi. [Brief va handoff](NIGHTSHIFT_AI.md#handoff-after-the-persons-create) · [Filmni boshlash](../../command-center/app/api/films/%5Bid%5D/start/route.ts)

### Yuklangan videodan boshlash

1. Studio yuklangan mediani mavjud editor loyihasiga biriktiradi. Brain’ga `editor_project_id`, joriy reviziya va vaqt oralig‘i uzatiladi.
2. Mavjud transkript yoki subtitle bo‘lsa, shu vaqt belgilaridan foydalaniladi. Transkript yo‘q bo‘lsa, alohida transkripsiya amali va uning mavjudligi ko‘rsatiladi.
3. Taklif turiga media kirishi, trek, boshlanish va tugash vaqti, asos, narx holati va reviziya yoziladi. Taymlaynda xira ko‘rinadigan taklif tanlanganda Studio o‘sha joyga o‘tadi.
4. Foydalanuvchi amalni oldin–keyin solishtiradi va qaysilarini qo‘llashni belgilaydi. Tasdiq faqat ko‘rsatilgan reviziyaga tegishli. Reviziya o‘zgarganda taklif qayta tekshiriladi. Qo‘llangan natija yangi media versiyasi yoki odatiy, Undo bilan qaytariladigan montaj amali sifatida saqlanadi.

Yuklangan video uchun dastlabki takliflar kesish, subtitr, import qilingan SFX va oddiy ovoz sozlamalaridan boshlanadi. Model talab qiladigan segment tahriri narx tasdig‘i va yangi media versiyasi yo‘li tayyor bo‘lgach ulanadi. [Studio editor saqlash yo‘li](../../command-center/components/editor/TimelineEditor.tsx)

## 6. Operatsiya shartnomasi

- **So‘rov.** Tasdiqlangan ish doirasi, maqsad, loyiha yoki suhbat ID’si, asos bo‘lgan reviziya, sahna yoki klip ID’si va kerak bo‘lsa kadr oralig‘i. Timeline oraliqlari `[startFrame, endFrame)` va loyiha FPS’i bilan ifodalanadi.
- **Taklif.** Operatsiya turi, dalil, o‘zgaradigan maydonlar, saqlanadigan treklar, mos media kirishi va imkoniyat holati. Pullik taklif amaldagi quote natijasini ko‘rsatadi. Qo‘lda bajariladigan montaj amali model talab qilmaydi.
- **Narx va bajarish.** Model tanlovi amalga va kirishga bog‘liq. Server modelning mosligi, holati, mamlakat, foydalanish shartlari va narx ma’lumotini tekshiradi. Model, parametr, reviziya yoki narx o‘zgarsa, yangi quote va tasdiq kerak. Model nomi o‘zgarishsiz bajariladi yoki amaldagi sabab bilan to‘xtaydi. [Model adapteri](../../command-center/lib/server/brain/llm.ts) · [Film quote](../../command-center/app/api/films/%5Bid%5D/quote/route.ts)
- **Takror va bekor qilish.** Bir foydalanuvchi tasdig‘ining takrori ayni operatsiya yozuvini qaytaradi. Yangi amal yangi tasdiq oladi. Bekor qilish va qisman tugagan ish bo‘yicha hisob mavjud rezerv hamda hisob-kitob yo‘lidan o‘tadi. [Film hisob-kitobi](../../supabase/migrations/0171_films_money.sql) · [Film sweep](../../tools/film_sweep.py)
- **Holat va tiklanish.** `Tahlil → Reja tayyor → Tasdiq kutilmoqda → Ishda → Ko‘rib chiqishga tayyor → Qo‘llandi`. Bekor qilingan va xato holatlari alohida ko‘rsatiladi. Suhbat jarayonida mavjud NDJSON fazalari qoladi. Sahifa qayta ochilganda klient saqlangan brief, lease va job holatidan tiklanadi. Brauzer eventlari server holatini qayta o‘qishga signal beradi. Faqat worker xabar bergan miqdor o‘lchangan progress sifatida ko‘rsatiladi. [Stream shartnomasi](../../command-center/lib/brain/stream-events.ts) · [Film rejalash lease’i](../../supabase/migrations/0232_ai_chat_film_plan_leases.sql) · [Film progress](../../supabase/migrations/0246_film_take_progress.sql)

**O‘lchov.** Birinchi tekshirilgan sahna ko‘ringuncha vaqt, reja va quote xatolari, ishga qaytib bo‘lgan urinishlar, bekor qilishdan yakuniy hisobga o‘tish va media qo‘llash xatolari alohida kuzatiladi. Hodisalarda so‘rov, reja va job identifikatorlari ishlatiladi. Suhbat matni hamda kalitlar operatsion logga yozilmaydi. [Amaldagi jonli oqim o‘lchovi](S3_LIVE_MEASURE.md)

## 7. Tashkilotlar va ruxsatlar

- Ko‘rish tashkilot a’zoligi, loyiha huquqi va suhbat muallifligiga bog‘liq. Tahrir, kanalni yangilash va ish boshlash mavjud route va RPC darajasida tegishli rol bo‘yicha qayta tekshiriladi. Owner Brain ma’lumoti egasining alohida zonasida qoladi. [Research refresh](RESEARCH_TOOLS.md#refresh-is-a-separate-writer-and-only-when-the-person-asks) · [Owner chegarasi](../OWNER_BRAIN.md#isolation-an-owner-data-leak-is-critical)
- Media ID’si va hikoyaga kiritilgan reference serverda shu tashkilot bo‘yicha tekshiriladi. Tahrir taklifini ko‘rish o‘zga tashkilot media linkini ochishga asos bo‘lmaydi. Qisqa muddatli media havolasi mavjud signed URL usulidan olinadi. [Film snapshot va media cheklovlari](FILM_EDITOR_HANDOFF.md)
- Yangi saqlash jadvali kerak bo‘lsa, uning o‘qish va yozish granti, RLS, indeks, retention va migratsiyadan qaytish yo‘li birga tekshiriladi. Tashkilot va muallifga asoslangan ruxsatlar test bilan tasdiqlanadi. Faol ishlar ro‘yxati va model katalogi ham o‘sha chegaradan o‘tadi. [Supabase RLS qo‘llanmasi](https://supabase.com/docs/guides/database/postgres/row-level-security)
- Nashr uchun mavjud publish gate va foydalanuvchi tasdig‘i amal qiladi. Brain’ning chiqishi tavsiya yoki draft. MCP ham keyinchalik shu ruxsatli o‘qish va taklif kontraktiga bog‘lanadi. [Repo qoidalari](../../CLAUDE.md)

## 8. Amalga oshirish tartibi va qabul sinovlari

| Qadam | Amal | Qabul dalili |
| --- | --- | --- |
| 1. Brain sahifasini shakllantirish | Hozirgi `BrainDashboard` da kontekst, dalil, joriy ish va Studio’ga yo‘naltirishni aniqlashtirish. Mavjud `brain_org_facts` va Research reader’larini ishlatish. | 390 va 1440 px’da ikki tashkilotli test hisobida kanal almashadi. Eski karta yangi tashkilotga o‘tmaydi. Ma’lumot eskirgan, yo‘q yoki xato holatlari farqli ko‘rinadi. [Dashboard testlari](../../command-center/tests/brain-dashboard.test.ts) |
| 2. Brain rejasini Studio’ga ulash | Avval mavjud g‘oya → brief → storyboard → quote oqimini barqarorlashtirish. Keyin import → ko‘rib chiqiladigan bitta mahalliy tahrir taklifi → Undo → MP4 yo‘lini ulash. | Bepul fixture’da sahna rejalanganda sahifa yangilanadi va shu ishga qaytadi. Import qilingan videoda bitta gap kesiladi, subtitle va SFX vaqtga joylanadi, Undo hamda eksport tekshiriladi. [Plan testlari](../../command-center/tests/brain-plan-route.test.ts) · [Montaj acceptance](FILM_EDITOR_HANDOFF.md#acceptance-example) |
| 3. Qisman qayta generatsiya | Tanlangan sahna yoki segmentga versiyalangan taklif, preview va pullik quote. Avvalgi take va qo‘lda qilingan montajni saqlash. | Eski quote yangi reviziyada rad etiladi. Ikki marta tasdiqlash bir rezervga olib keladi. Boshqa sahnalar va ovoz treklari saqlanadi. Mahalliy test model javobi bilan ishlaydi. [Film lease sinovi](../../command-center/tests/brain-film-lease-bound.test.ts) · [Film start sinovi](../../command-center/tests/breach-790-film-start-route.test.ts) |
| 4. Kengaytirish | Yuqoridagi yo‘l tasdiqlangach, qayta ishlatiladigan ssenariy workflow’lari, epizodlararo personaj xotirasi, referens ritmi va ruxsatli MCP. | Har bir kengaytma narx, model mosligi, dalil, rol va tiklanish qoidalaridan o‘tadi. Tijoriy model faolligini model registridagi tasdiq belgilaydi. [Studio yo‘l xaritasi](STUDIO_IA.md) |

Uchta majburiy sinov oqimi bor. **Kichik loyiha** g‘oyadan tasdiqlangan Studio draftigacha boradi. **Import qilingan video** tasdiqlangan tahrir orqali MP4’gacha boradi. **Xato va tiklanish** sahifa yangilanishi, navbatdagi uzilish, eskirgan narx, takror bosish va o‘zga tashkilot ID’sini sinaydi. Sinovlarda mahalliy media va bepul model javoblari ishlatiladi. [Chat paneli E2E](../../command-center/tests/e2e/brain-plan-panel.e2e.mjs)
