import { describe, expect, it } from "vitest";

/**
 * В этом файле: 18 unit-тестов календарного модуля, пронумерованных UT-01—UT-18.
 * Входные данные и ожидаемый результат указаны комментарием перед каждым тестом.
 * По группам: pad — 2; dateKey/parseDateKey — 2; isPastDateTime — 3;
 * removeTaskById — 3; isTaskExpired — 3; buildCalendarDays — 5.
 */
import {
  buildCalendarDays,
  dateKey,
  isPastDateTime,
  isTaskExpired,
  pad,
  parseDateKey,
  removeTaskById,
} from "../lib/planner";

describe("pad", () => {
  // UT-01 | Вход: 0 и 7 | Ожидается: "00" и "07".
  it("[UT-01] добавляет ведущий ноль к однозначному числу", () => {
    expect(pad(0)).toBe("00");
    expect(pad(7)).toBe("07");
  });

  // UT-02 | Вход: 12 | Ожидается: "12" без изменений.
  it("[UT-02] не меняет число из двух цифр", () => {
    expect(pad(12)).toBe("12");
  });
});

describe("dateKey и parseDateKey", () => {
  // UT-03 | Вход: локальная дата 9 февраля 2024, 23:59 | Ожидается: "2024-02-09".
  it("[UT-03] формирует локальный ключ даты YYYY-MM-DD", () => {
    expect(dateKey(new Date(2024, 1, 9, 23, 59))).toBe("2024-02-09");
  });

  // UT-04 | Вход: ключ "2024-02-29" | Ожидается: год 2024, месяц 1 (февраль), день 29.
  it("[UT-04] разбирает високосную дату без сдвига часового пояса", () => {
    const parsed = parseDateKey("2024-02-29");

    expect(parsed.getFullYear()).toBe(2024);
    expect(parsed.getMonth()).toBe(1);
    expect(parsed.getDate()).toBe(29);
  });
});

describe("isPastDateTime", () => {
  // UT-05 | Вход: событие 10.03.2024 12:33; текущее время 12:34 | Ожидается: true.
  it("[UT-05] считает дату-время в прошлом прошедшей", () => {
    expect(isPastDateTime("2024-03-10", "12:33", new Date(2024, 2, 10, 12, 34))).toBe(true);
  });

  // UT-06 | Вход: событие и текущее время совпадают (10.03.2024 12:34) | Ожидается: true.
  it("[UT-06] считает точную границу прошедшей, поскольку сравнение включительное", () => {
    expect(isPastDateTime("2024-03-10", "12:34", new Date(2024, 2, 10, 12, 34))).toBe(true);
  });

  // UT-07 | Вход: событие 10.03.2024 12:35; текущее время 12:34 | Ожидается: false.
  it("[UT-07] считает ближайшую будущую минуту ещё не прошедшей", () => {
    expect(isPastDateTime("2024-03-10", "12:35", new Date(2024, 2, 10, 12, 34))).toBe(false);
  });
});

describe("removeTaskById", () => {
  const tasks = [
    { id: "a", title: "Первое" },
    { id: "b", title: "Второе" },
    { id: "c", title: "Третье" },
  ];

  // UT-08 | Вход: задачи с ID a, b, c; удалить b | Ожидается: задачи a и c в исходном порядке.
  it("[UT-08] удаляет только задачу с указанным идентификатором и сохраняет порядок", () => {
    expect(removeTaskById(tasks, "b")).toEqual([
      { id: "a", title: "Первое" },
      { id: "c", title: "Третье" },
    ]);
  });

  // UT-09 | Вход: список задач a, b, c; удалить a | Ожидается: исходный массив не изменён.
  it("[UT-09] не изменяет входной массив", () => {
    const original = [...tasks];

    removeTaskById(tasks, "a");

    expect(tasks).toEqual(original);
  });

  // UT-10 | Вход: задачи a, b, c; ID "missing" отсутствует | Ожидается: те же задачи в новой копии массива.
  it("[UT-10] возвращает копию без изменений, если идентификатор не найден", () => {
    const result = removeTaskById(tasks, "missing");

    expect(result).toEqual(tasks);
    expect(result).not.toBe(tasks);
  });
});

describe("isTaskExpired", () => {
  // UT-11 | Вход: задача 03.06.2024 08:00; проверка 04.06.2024 07:59 | Ожидается: false.
  it("[UT-11] не считает задачу просроченной до времени истечения на следующий день", () => {
    expect(isTaskExpired("2024-06-03", "08:00", new Date(2024, 5, 4, 7, 59))).toBe(false);
  });

  // UT-12 | Вход: задача 03.06.2024 08:00; проверка 04.06.2024 08:00 | Ожидается: true.
  it("[UT-12] считает задачу просроченной ровно через сутки в ту же минуту", () => {
    expect(isTaskExpired("2024-06-03", "08:00", new Date(2024, 5, 4, 8, 0))).toBe(true);
  });

  // UT-13 | Вход: задача 28.02.2024 09:15; проверка 29.02.2024 09:15 | Ожидается: true.
  it("[UT-13] корректно переносит границу истечения через високосный день", () => {
    expect(isTaskExpired("2024-02-28", "09:15", new Date(2024, 1, 29, 9, 15))).toBe(true);
  });
});

describe("buildCalendarDays", () => {
  // UT-14 | Вход: январь 2024; today=09.01.2024 | Ожидается: 35 дней, 01.01—04.02; 31 день января.
  it("[UT-14] строит пяти-недельную сетку для месяца, начинающегося в понедельник", () => {
    const days = buildCalendarDays(new Date(2024, 0, 15), "2024-01-09");

    expect(days).toHaveLength(35);
    expect(days[0].date).toBe("2024-01-01");
    expect(days.at(-1)?.date).toBe("2024-02-04");
    expect(days.filter((day) => day.currentMonth)).toHaveLength(31);
  });

  // UT-15 | Вход: сентябрь 2024; today=01.09.2024 | Ожидается: 42 дня, 26.08—06.10; сетка начинается в понедельник.
  it("[UT-15] начинает неделю с понедельника и включает соседние месяцы", () => {
    const days = buildCalendarDays(new Date(2024, 8, 1), "2024-09-01");

    expect(days).toHaveLength(42);
    expect(days[0].date).toBe("2024-08-26");
    expect(days[0].currentMonth).toBe(false);
    expect(days[0].day).toBe(26);
    expect(days.at(-1)?.date).toBe("2024-10-06");
  });

  // UT-16 | Вход: февраль 2024; today=14.02.2024 | Ожидается: единственный isToday — 14 февраля в текущем месяце.
  it("[UT-16] оставляет ровно одну отметку isToday при дате внутри сетки", () => {
    const days = buildCalendarDays(new Date(2024, 1, 1), "2024-02-14");
    const marked = days.filter((day) => day.isToday);

    expect(marked).toHaveLength(1);
    expect(marked[0].date).toBe("2024-02-14");
    expect(marked[0].currentMonth).toBe(true);
  });

  // UT-17 | Вход: февраль 2024; today=01.01.2030 вне сетки | Ожидается: нет отметок isToday.
  it("[UT-17] не отмечает today, если переданная дата находится вне отображаемой сетки", () => {
    const days = buildCalendarDays(new Date(2024, 1, 1), "2030-01-01");

    expect(days.some((day) => day.isToday)).toBe(false);
  });

  // UT-18 | Вход: февраль 2021; today=10.02.2021 | Ожидается: 28 дней, с 01.02 по 28.02.
  it("[UT-18] создаёт минимальную четырёхнедельную сетку для февраля 2021 года", () => {
    const days = buildCalendarDays(new Date(2021, 1, 1), "2021-02-10");

    expect(days).toHaveLength(28);
    expect(days[0].date).toBe("2021-02-01");
    expect(days.at(-1)?.date).toBe("2021-02-28");
  });
});
