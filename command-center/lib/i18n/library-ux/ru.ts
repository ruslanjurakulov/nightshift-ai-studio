import type { LibraryUxDictionary } from "./en";

/** Мелочи библиотеки: сортировка по имени, перетаскивание файлов, несколько файлов подряд. Источник — ./en.ts. */
export const libraryUxRu: LibraryUxDictionary = {
  sortName: "Имя А–Я",
  searchPlaceholder: "Поиск",
  dropHere: "Отпустите файлы, чтобы загрузить",
  dropHereFolder: "Отпустите файлы, чтобы загрузить в «{folder}»",
  dropHint: "Файлы можно также перетащить на эту страницу.",
  cancelQueue: "Остановить после этого файла",
  stoppingQueue: "Завершаем отправку файла…",
  notSent: "Не отправлено {files}.",
  dropTooMany: "Взяты только первые {max} файлов.",
  queue: "Файл {i} из {n}",
  someFailed: "Не удалось отправить {failed} из {n} файлов.",
  fileFailed: "{name}: {reason}",
  selectionHint: "Shift-клик выбирает диапазон. Esc снимает выбор.",
};
