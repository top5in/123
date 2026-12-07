import { describe, expect, it, vi } from "vitest";
import {
  createTaskRecord,
  deleteTask,
  formatMonth,
  formatSelectedDate,
  formatTaskCount,
  getMonthNavigation,
  getTasksForDate,
  hasOpenTasksOnDate,
  moveTaskOneDayForward,
  normalizeExpiredTasks,
  prepareWheelTime,
  restoreTasks,
  saveTasks,
  toggleTaskCompletion,
  upsertTask,
  validateTaskDraft,
  type PlannerTask,
  type TaskStorage,
} from "../lib/planner-domain";

const NOW = new Date(2024, 2, 10, 12, 0);
const task = (overrides: Partial<PlannerTask> = {}): PlannerTask => ({
  id: "t1", title: "Позвонить", date: "2024-03-11", time: "09:30",
  done: false, reminder: true, ...overrides,
});

/** UT-19—UT-53a: unit-проверки бизнес-правил задач, времени, навигации и локального хранилища. */
describe("validateTaskDraft — Ф-03/04", () => {
  it("[UT-19] принимает заполненный заголовок и валидное будущее время", () => {
    expect(validateTaskDraft("  Встреча  ", "12:01", "2024-03-10", NOW)).toBeUndefined();
  });
  it("[UT-20] отклоняет пустую строку и пробелы вместо названия", () => {
    expect(validateTaskDraft("   ", "13:00", "2024-03-11", NOW)).toBe("empty-title");
  });
  it.each(["9:00", "24:00", "12:60", "12.30", "", "-1:00"])("[UT-21-%#] отклоняет некорректное время %s", (time) => {
    expect(validateTaskDraft("Дело", time, "2024-03-11", NOW)).toBe("invalid-time");
  });
  it("[UT-22] считает текущее время прошедшим и принимает следующую минуту", () => {
    expect(validateTaskDraft("Дело", "12:00", "2024-03-10", NOW)).toBe("past-time");
    expect(validateTaskDraft("Дело", "12:01", "2024-03-10", NOW)).toBeUndefined();
  });
  it("[UT-23] принимает время в будущем на следующую дату", () => {
    expect(validateTaskDraft("Дело", "00:01", "2024-03-11", NOW)).toBeUndefined();
  });
});

describe("createTaskRecord и upsertTask — Ф-03/04", () => {
  it("[UT-24] создаёт новое незавершённое дело и обрезает пробелы в названии", () => {
    expect(createTaskRecord({ title: "  Купить хлеб ", date: "2024-03-11", time: "09:30", reminder: true }, "id-1"))
      .toEqual({ id: "id-1", title: "Купить хлеб", date: "2024-03-11", time: "09:30", done: false, reminder: true });
  });
  it("[UT-25] добавляет новое дело в конец списка, не меняя исходный массив", () => {
    const original = [task()];
    const result = upsertTask(original, task({ id: "t2" }));
    expect(result.map((item) => item.id)).toEqual(["t1", "t2"]);
    expect(original).toHaveLength(1);
  });
  it("[UT-26] редактирует дело с тем же ID и сохраняет его отметку выполнения", () => {
    const original = [task({ done: true }), task({ id: "t2" })];
    const result = upsertTask(original, task({ id: "temporary", title: "Новое название", done: false }), "t1");
    expect(result[0]).toMatchObject({ id: "t1", title: "Новое название", done: true });
    expect(result[1]).toEqual(original[1]);
  });
  it("[UT-27] при редактировании неизвестного ID не добавляет постороннее дело", () => {
    const original = [task()];
    expect(upsertTask(original, task({ id: "other" }), "missing")).toEqual(original);
    expect(upsertTask(original, task({ id: "other" }), "missing")).not.toBe(original);
  });
});

describe("toggleTaskCompletion и deleteTask — Ф-05/06", () => {
  it("[UT-28] отмечает дело выполненным и возвращает ID его напоминания для отмены", () => {
    const result = toggleTaskCompletion([task({ notificationId: "alarm-1" })], "t1");
    expect(result.tasks[0].done).toBe(true);
    expect(result.cancelledReminderId).toBe("alarm-1");
  });
  it("[UT-29] возвращает завершённое дело в незавершённые без отмены напоминания", () => {
    const result = toggleTaskCompletion([task({ done: true, notificationId: "alarm-1" })], "t1");
    expect(result.tasks[0].done).toBe(false);
    expect(result.cancelledReminderId).toBeUndefined();
  });
  it("[UT-30] не меняет другие дела при переключении одного ID", () => {
    const original = [task(), task({ id: "t2", done: true })];
    const result = toggleTaskCompletion(original, "t1");
    expect(result.tasks[1]).toEqual(original[1]);
    expect(original[0].done).toBe(false);
  });
  it("[UT-31] неизвестный ID не меняет список и не отменяет напоминание", () => {
    const original = [task()];
    const result = toggleTaskCompletion(original, "missing");
    expect(result.tasks).toEqual(original);
    expect(result.tasks).not.toBe(original);
    expect(result.cancelledReminderId).toBeUndefined();
  });
  it("[UT-32] удаляет только задачу с указанным ID", () => {
    expect(deleteTask([task(), task({ id: "t2" })], "t1").map((item) => item.id)).toEqual(["t2"]);
  });
});

describe("moveTaskOneDayForward — Ф-07", () => {
  it("[UT-33] переносит дело на следующий календарный день и снимает done/notificationId", () => {
    const moved = moveTaskOneDayForward(task({ date: "2024-03-11", done: true, notificationId: "old" }));
    expect(moved).toMatchObject({ date: "2024-03-12", done: false, notificationId: undefined, title: "Позвонить", reminder: true });
  });
  it("[UT-34] корректно переносит дело через конец месяца и високосный день", () => {
    expect(moveTaskOneDayForward(task({ date: "2024-02-28" })).date).toBe("2024-02-29");
    expect(moveTaskOneDayForward(task({ date: "2024-02-29" })).date).toBe("2024-03-01");
  });
  it("[UT-35] корректно переносит дело через конец года", () => {
    expect(moveTaskOneDayForward(task({ date: "2024-12-31" })).date).toBe("2025-01-01");
  });
});

describe("список дел и занятость календаря — Ф-08/09", () => {
  it("[UT-36] выбирает дела только выбранного дня и сортирует их по времени", () => {
    const input = [task({ id: "late", time: "18:00" }), task({ id: "other", date: "2024-03-12" }), task({ id: "early", time: "08:00" })];
    expect(getTasksForDate(input, "2024-03-11").map((item) => item.id)).toEqual(["early", "late"]);
    expect(input[0].id).toBe("late");
  });
  it("[UT-37] возвращает false, если на дату нет дел", () => {
    expect(hasOpenTasksOnDate([], "2024-03-11")).toBe(false);
  });
  it("[UT-38] считает дату занятой, когда есть хотя бы одно незавершённое дело", () => {
    expect(hasOpenTasksOnDate([task({ done: true }), task({ id: "t2", done: false })], "2024-03-11")).toBe(true);
  });
  it("[UT-39] не считает занятыми даты только с завершёнными делами или делами другой даты", () => {
    expect(hasOpenTasksOnDate([task({ done: true }), task({ id: "t2", date: "2024-03-12" })], "2024-03-11")).toBe(false);
  });
  it("[UT-40] помечает просроченные задачи выполненными, не снимая существующую отметку", () => {
    const result = normalizeExpiredTasks([
      task({ id: "expired", date: "2024-03-09", time: "10:00" }),
      task({ id: "pending", date: "2024-03-11" }),
      task({ id: "done", done: true }),
    ], NOW);
    expect(result.map((item) => item.done)).toEqual([true, false, true]);
  });
});

describe("переходы месяца и отображаемые подписи — Ф-01/02/08", () => {
  it("[UT-41] переводит месяц вперёд и выбирает первое число нового месяца", () => {
    const result = getMonthNavigation(new Date(2024, 0, 19), 1);
    expect(result.visibleMonth).toEqual(new Date(2024, 1, 1));
    expect(result.selectedDate).toBe("2024-02-01");
  });
  it("[UT-42] переводит январь назад через границу года", () => {
    const result = getMonthNavigation(new Date(2024, 0, 1), -1);
    expect(result.visibleMonth).toEqual(new Date(2023, 11, 1));
    expect(result.selectedDate).toBe("2023-12-01");
  });
  it.each([[1, "1 дело"], [2, "2 дела"], [4, "4 дела"], [5, "5 дел"], [11, "11 дел"], [14, "14 дел"], [21, "21 дело"], [24, "24 дела"], [25, "25 дел"]])
    ("[UT-43-%#] правильно склоняет счётчик %i", (count, expected) => {
      expect(formatTaskCount(count)).toBe(expected);
    });
  it("[UT-44] возвращает название месяца с заглавной буквы", () => {
    expect(formatMonth(new Date(2024, 0, 1))).toBe("Январь 2024 г.");
  });
  it("[UT-45] форматирует дату выбранного дня на русском языке", () => {
    expect(formatSelectedDate("2024-03-11")).toContain("11");
    expect(formatSelectedDate("2024-03-11")[0]).toBe(formatSelectedDate("2024-03-11")[0].toLocaleUpperCase("ru-RU"));
  });
});

describe("ввод времени колёсиком — Ф-03/04", () => {
  it("[UT-46] собирает корректное время с ведущими нулями", () => {
    expect(prepareWheelTime(9, "5")).toBe("09:05");
  });
  it("[UT-47] принимает границы часов и минут", () => {
    expect(prepareWheelTime(0, "00")).toBe("00:00");
    expect(prepareWheelTime(23, "59")).toBe("23:59");
  });
  const cases: [number, string, string | undefined][] = [
    [-1, "00", undefined], [24, "00", undefined], [9, "60", undefined],
    [9, "-1", "09:01"], [9, "", "09:00"],
  ];
  it.each(cases)("[UT-48-%#] обрабатывает часы/минуты %i:%s", (hour, minute, expected) => {
    expect(prepareWheelTime(hour, minute)).toBe(expected);
  });
});

describe("локальное хранение — Ф-12", () => {
  const createStorage = (initial: string | null = null): TaskStorage & { value: string | null } => ({
    value: initial,
    getItem: vi.fn(async function (this: { value: string | null }) { return this.value; }),
    setItem: vi.fn(async function (this: { value: string | null }, _key: string, value: string) { this.value = value; }),
  });
  it("[UT-49] сохраняет список в JSON под заданным ключом", async () => {
    const storage = createStorage();
    await saveTasks(storage, "tasks", [task()]);
    expect(storage.setItem).toHaveBeenCalledWith("tasks", JSON.stringify([task()]));
    expect(JSON.parse(storage.value!)).toEqual([task()]);
  });
  it("[UT-50] восстанавливает задачи и сохраняет нормализованный просроченный список", async () => {
    const saved = [task({ date: "2024-03-09", time: "10:00" })];
    const storage = createStorage(JSON.stringify(saved));
    const result = await restoreTasks(storage, "tasks", NOW);
    expect(result?.[0].done).toBe(true);
    expect(storage.setItem).toHaveBeenCalledOnce();
  });
  it("[UT-51] не переписывает хранилище, когда нормализация не изменила список", async () => {
    const storage = createStorage(JSON.stringify([task()]));
    await restoreTasks(storage, "tasks", NOW);
    expect(storage.setItem).not.toHaveBeenCalled();
  });
  it("[UT-52] возвращает undefined для пустого хранилища, битого JSON и не-массива", async () => {
    expect(await restoreTasks(createStorage(null), "tasks", NOW)).toBeUndefined();
    expect(await restoreTasks(createStorage("{"), "tasks", NOW)).toBeUndefined();
    expect(await restoreTasks(createStorage("{}"), "tasks", NOW)).toBeUndefined();
  });
  it("[UT-53] переживает отказ чтения хранилища", async () => {
    const storage = createStorage();
    vi.mocked(storage.getItem).mockRejectedValueOnce(new Error("storage error"));
    await expect(restoreTasks(storage, "tasks", NOW)).resolves.toBeUndefined();
  });
  it("[UT-53a] возвращает прочитанные дела, даже если не удалось записать нормализацию", async () => {
    const saved = [task({ date: "2024-03-09", time: "10:00" })];
    const storage = createStorage(JSON.stringify(saved));
    vi.mocked(storage.setItem).mockRejectedValueOnce(new Error("write failure"));
    const restored = await restoreTasks(storage, "tasks", NOW);
    expect(restored?.[0].done).toBe(true);
  });
});
