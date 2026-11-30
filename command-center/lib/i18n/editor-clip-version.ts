const en = {
  originalCut: "Compare result with original cut", open: "Compare another take", result: "Compare result with selected clip", title: "Compare source takes",
  target: "{name} · timeline {start}–{end} s", select: "Alternative file", empty: "Choose a library file",
  noFiles: "Add another file of this type to your project library to compare it.",
  alignment: "Alternative source range", aligned: "Use original source timecodes", segment: "Start the alternative at zero",
  before: "Original", after: "Alternative", short: "This file needs a measured duration of at least {end} s for this range.",
  missing: "Source preview unavailable. Reopen the project to refresh its media links.",
  cost: "Apply to this clip · 0 credits", undo: "You can undo this edit before or after saving in this session.",
  sound: "The clip uses the new video’s embedded sound wherever its own sound is enabled.",
  preview: "Source preview", range: "Source range {start}–{end} s",
};
const uz: typeof en = {
  originalCut: "Natijani asl kesim bilan solishtirish", open: "Boshqa variantni solishtirish", result: "Natijani tanlangan klip bilan solishtirish", title: "Manba variantlarini solishtirish",
  target: "{name} · taymlaynda {start}–{end} s", select: "Muqobil fayl", empty: "Kutubxonadan fayl tanlang",
  noFiles: "Solishtirish uchun kutubxonaga shu turdagi yana bir fayl qoʻshing.",
  alignment: "Muqobil fayldagi vaqt oraligʻi", aligned: "Asl fayldagi vaqt belgilaridan foydalanish", segment: "Muqobil faylni boshidan olish",
  before: "Asli", after: "Muqobil", short: "Bu oraliq uchun faylning oʻlchangan davomiyligi kamida {end} s boʻlishi kerak.",
  missing: "Manbani koʻrib boʻlmadi. Media havolalarini yangilash uchun loyihani qayta oching.",
  cost: "Shu klipga qoʻllash · 0 kredit", undo: "Shu seansda tahrirni saqlashdan oldin ham, keyin ham bekor qilish mumkin.",
  sound: "Klipning oʻz ovozi yoqilgan joylarda yangi videoning ovozi eshitiladi.",
  preview: "Manbani koʻrish", range: "Manbadagi oraliq {start}–{end} s",
};
const ru: typeof en = {
  originalCut: "Сравнить результат с исходным фрагментом", open: "Сравнить другой дубль", result: "Сравнить результат с выбранным клипом", title: "Сравнение исходных дублей",
  target: "{name} · на таймлайне {start}–{end} с", select: "Другой файл", empty: "Выберите файл из библиотеки",
  noFiles: "Добавьте в библиотеку ещё один файл этого типа для сравнения.",
  alignment: "Диапазон другого файла", aligned: "В исходных таймкодах", segment: "С начала другого файла",
  before: "Оригинал", after: "Вариант", short: "Для этого диапазона нужна измеренная длительность не менее {end} с.",
  missing: "Предпросмотр недоступен. Откройте проект заново, чтобы обновить ссылки.",
  cost: "Применить к клипу · 0 кредитов", undo: "В этом сеансе правку можно отменить до или после сохранения.",
  sound: "Там, где включён собственный звук клипа, будет звучать звук нового видео.",
  preview: "Предпросмотр исходника", range: "Диапазон исходника {start}–{end} с",
};
export const clipVersionStrings = { en, uz, ru };
