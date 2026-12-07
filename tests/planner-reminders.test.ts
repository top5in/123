import { describe, expect, it, vi } from "vitest";
import {
  cancelPlannerReminder,
  reminderDate,
  requestNotificationAccess,
  restorePendingAndroidAlarms,
  schedulePlannerReminder,
  type PlannerPlatform,
  type ReminderServices,
} from "../lib/planner-reminders";
import type { PlannerTask, TaskStorage } from "../lib/planner-domain";

const NOW = new Date(2024, 2, 10, 12, 0);
const task = (overrides: Partial<PlannerTask> = {}): PlannerTask => ({
  id: "t1", title: "Позвонить", date: "2024-03-11", time: "09:30",
  done: false, reminder: true, ...overrides,
});

function services(overrides: Partial<ReminderServices> = {}): ReminderServices {
  return {
    getNotificationPermission: vi.fn(async () => ({ status: "granted" })),
    requestNotificationPermission: vi.fn(async () => ({ status: "granted" })),
    cancelNotification: vi.fn(async () => undefined),
    scheduleNotification: vi.fn(async () => "notification-1"),
    canScheduleExactAlarms: vi.fn(async () => true),
    requestExactAlarmPermission: vi.fn(async () => true),
    scheduleExactAlarm: vi.fn(async () => "alarm-1"),
    cancelExactAlarm: vi.fn(async () => undefined),
    ...overrides,
  };
}

function memoryStorage(initial: string | null): TaskStorage & { value: string | null } {
  return {
    value: initial,
    getItem: vi.fn(async function (this: { value: string | null }) { return this.value; }),
    setItem: vi.fn(async function (this: { value: string | null }, _key: string, value: string) { this.value = value; }),
  };
}

/** UT-54—UT-79: unit-проверки разрешений, планирования, отмены и восстановления напоминаний. */
describe("reminderDate и configure permission — Ф-10", () => {
  it("[UT-54] строит локальную дату с указанными часами и минутами", () => {
    const date = reminderDate(task({ date: "2024-03-11", time: "09:30" }));
    expect(date.getFullYear()).toBe(2024);
    expect(date.getMonth()).toBe(2);
    expect(date.getDate()).toBe(11);
    expect(date.getHours()).toBe(9);
    expect(date.getMinutes()).toBe(30);
  });
  it("[UT-55] не запрашивает разрешение, если оно уже выдано", async () => {
    const api = services();
    await expect(requestNotificationAccess(api)).resolves.toBe(true);
    expect(api.requestNotificationPermission).not.toHaveBeenCalled();
  });
  it("[UT-56] запрашивает разрешение и возвращает true после согласия", async () => {
    const api = services({ getNotificationPermission: vi.fn(async () => ({ status: "undetermined" })) });
    await expect(requestNotificationAccess(api)).resolves.toBe(true);
    expect(api.requestNotificationPermission).toHaveBeenCalledOnce();
  });
  it("[UT-57] возвращает false, если пользователь отказал в разрешении", async () => {
    const api = services({
      getNotificationPermission: vi.fn(async () => ({ status: "denied" })),
      requestNotificationPermission: vi.fn(async () => ({ status: "denied" })),
    });
    await expect(requestNotificationAccess(api)).resolves.toBe(false);
  });
});

describe("cancelPlannerReminder — Ф-10", () => {
  it("[UT-58] на Android отменяет native alarm и notification с одним ID", async () => {
    const api = services();
    await cancelPlannerReminder("alarm-x", "android", api);
    expect(api.cancelExactAlarm).toHaveBeenCalledWith("alarm-x");
    expect(api.cancelNotification).toHaveBeenCalledWith("alarm-x");
  });
  it("[UT-59] на iOS отменяет системное уведомление", async () => {
    const api = services();
    await cancelPlannerReminder("ios-x", "ios", api);
    expect(api.cancelNotification).toHaveBeenCalledWith("ios-x");
    expect(api.cancelExactAlarm).not.toHaveBeenCalled();
  });
  it("[UT-60] не вызывает платформенные API в web/other", async () => {
    const api = services();
    await cancelPlannerReminder("x", "web", api);
    await cancelPlannerReminder("x", "other", api);
    expect(api.cancelNotification).not.toHaveBeenCalled();
    expect(api.cancelExactAlarm).not.toHaveBeenCalled();
  });
  it("[UT-61] подавляет ошибку отмены и продолжает отмену второго Android-источника", async () => {
    const api = services({ cancelExactAlarm: vi.fn(async () => { throw new Error("native failure"); }) });
    await expect(cancelPlannerReminder("x", "android", api)).resolves.toBeUndefined();
    expect(api.cancelNotification).toHaveBeenCalledWith("x");
  });
});

describe("schedulePlannerReminder — Ф-10", () => {
  it("[UT-62] пропускает web и задачи с выключенным напоминанием", async () => {
    const api = services();
    await expect(schedulePlannerReminder(task(), "web", api, NOW)).resolves.toBeUndefined();
    await expect(schedulePlannerReminder(task({ reminder: false }), "ios", api, NOW)).resolves.toBeUndefined();
    expect(api.scheduleNotification).not.toHaveBeenCalled();
  });
  it("[UT-63] не планирует напоминание на прошедшую дату/время", async () => {
    const api = services();
    await expect(schedulePlannerReminder(task({ date: "2024-03-10", time: "11:59" }), "ios", api, NOW)).resolves.toBeUndefined();
    expect(api.scheduleNotification).not.toHaveBeenCalled();
  });
  it("[UT-64] передаёт задачу и точную дату в iOS-уведомление", async () => {
    const api = services();
    await expect(schedulePlannerReminder(task(), "ios", api, NOW)).resolves.toBe("notification-1");
    expect(api.scheduleNotification).toHaveBeenCalledWith(task(), new Date(2024, 2, 11, 9, 30));
  });
  it("[UT-65] передаёт задачу и timestamp в Android exact alarm", async () => {
    const api = services();
    await expect(schedulePlannerReminder(task(), "android", api, NOW)).resolves.toBe("alarm-1");
    expect(api.scheduleExactAlarm).toHaveBeenCalledWith(task(), new Date(2024, 2, 11, 9, 30).getTime());
  });
  it("[UT-66] просит разрешение точных будильников и уведомляет UI, если доступа нет", async () => {
    const alert = vi.fn();
    const request = vi.fn(async () => true);
    const api = services({
      canScheduleExactAlarms: vi.fn(async () => false),
      requestExactAlarmPermission: request,
      onExactAlarmPermissionRequired: alert,
    });
    await expect(schedulePlannerReminder(task(), "android", api, NOW)).resolves.toBeUndefined();
    expect(request).toHaveBeenCalledOnce();
    expect(alert).toHaveBeenCalledOnce();
    expect(api.scheduleExactAlarm).not.toHaveBeenCalled();
  });
  it("[UT-67] не ставит Android-будильник, если доступ не выдан после запроса", async () => {
    const can = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(false);
    const api = services({ canScheduleExactAlarms: can });
    await expect(schedulePlannerReminder(task(), "android", api, NOW)).resolves.toBeUndefined();
    expect(api.scheduleExactAlarm).not.toHaveBeenCalled();
  });
  it("[UT-68] возвращает undefined, если Android bridge отсутствует", async () => {
    const api = services({ canScheduleExactAlarms: undefined, scheduleExactAlarm: undefined });
    await expect(schedulePlannerReminder(task(), "android", api, NOW)).resolves.toBeUndefined();
  });
  it("[UT-69] возвращает undefined, когда установка уведомления завершилась ошибкой", async () => {
    const api = services({ scheduleNotification: vi.fn(async () => { throw new Error("notification failed"); }) });
    await expect(schedulePlannerReminder(task(), "ios", api, NOW)).resolves.toBeUndefined();
  });
  it("[UT-70] возвращает undefined, когда установка exact alarm завершилась ошибкой", async () => {
    const api = services({ scheduleExactAlarm: vi.fn(async () => { throw new Error("alarm failed"); }) });
    await expect(schedulePlannerReminder(task(), "android", api, NOW)).resolves.toBeUndefined();
  });
  it.each<PlannerPlatform>(["other"])("[UT-71] не падает на поддерживаемой платформе без notification API (%s)", async (platform) => {
    const api = services({ scheduleNotification: undefined });
    await expect(schedulePlannerReminder(task(), platform, api, NOW)).resolves.toBeUndefined();
  });
});

describe("restorePendingAndroidAlarms — Ф-11", () => {
  it("[UT-72] игнорирует платформы кроме Android", async () => {
    const api = services({ storage: memoryStorage("[]") });
    await expect(restorePendingAndroidAlarms("ios", "tasks", api, NOW)).resolves.toBeUndefined();
    expect(api.getNotificationPermission).not.toHaveBeenCalled();
  });
  it("[UT-73] не восстанавливает дела без разрешения уведомлений или exact alarm", async () => {
    const noNotification = services({ getNotificationPermission: vi.fn(async () => ({ status: "denied" })), storage: memoryStorage("[]") });
    await expect(restorePendingAndroidAlarms("android", "tasks", noNotification, NOW)).resolves.toBeUndefined();
    const noExact = services({ canScheduleExactAlarms: vi.fn(async () => false), storage: memoryStorage("[]") });
    await expect(restorePendingAndroidAlarms("android", "tasks", noExact, NOW)).resolves.toBeUndefined();
  });
  it("[UT-74] возвращает undefined, если нет хранилища или в нём нет задач", async () => {
    const noStorage = services();
    await expect(restorePendingAndroidAlarms("android", "tasks", noStorage, NOW)).resolves.toBeUndefined();
    const emptyStorage = services({ storage: memoryStorage(null) });
    await expect(restorePendingAndroidAlarms("android", "tasks", emptyStorage, NOW)).resolves.toBeUndefined();
  });
  it("[UT-75] пропускает битый JSON", async () => {
    const api = services({ storage: memoryStorage("{" ) });
    await expect(restorePendingAndroidAlarms("android", "tasks", api, NOW)).resolves.toBeUndefined();
  });
  it("[UT-76] восстанавливает только будущие незавершённые дела без сохранённого ID", async () => {
    const saved = [
      task({ id: "pending", notificationId: undefined }),
      task({ id: "done", done: true }),
      task({ id: "already", notificationId: "existing" }),
      task({ id: "expired", date: "2024-03-10", time: "11:00" }),
      task({ id: "disabled", reminder: false }),
    ];
    const storage = memoryStorage(JSON.stringify(saved));
    const api = services({ storage, scheduleExactAlarm: vi.fn(async (entry) => `alarm-${entry.id}`) });
    const updated = await restorePendingAndroidAlarms("android", "tasks", api, NOW);
    expect(api.scheduleExactAlarm).toHaveBeenCalledOnce();
    expect(updated?.map((entry) => entry.notificationId)).toEqual(["alarm-pending", undefined, "existing", undefined, undefined]);
    expect(JSON.parse(storage.value!)[0].notificationId).toBe("alarm-pending");
  });
  it("[UT-77] не перезаписывает storage, если ни один alarm не изменился", async () => {
    const storage = memoryStorage(JSON.stringify([task({ notificationId: "existing" })]));
    const api = services({ storage });
    await expect(restorePendingAndroidAlarms("android", "tasks", api, NOW)).resolves.toBeUndefined();
    expect(storage.setItem).not.toHaveBeenCalled();
  });
  it("[UT-78] сохраняет успешно назначенные alarms, даже если другая задача не назначилась", async () => {
    const saved = [task({ id: "ok" }), task({ id: "fail" })];
    const storage = memoryStorage(JSON.stringify(saved));
    const schedule = vi.fn(async (entry: PlannerTask) => {
      if (entry.id === "fail") throw new Error("failed");
      return "alarm-ok";
    });
    const api = services({ storage, scheduleExactAlarm: schedule });
    const updated = await restorePendingAndroidAlarms("android", "tasks", api, NOW);
    expect(updated?.[0].notificationId).toBe("alarm-ok");
    expect(updated?.[1].notificationId).toBeUndefined();
    expect(storage.setItem).toHaveBeenCalledOnce();
  });
  it("[UT-79] не ломает запуск, если чтение storage завершилось ошибкой", async () => {
    const storage = memoryStorage(null);
    vi.mocked(storage.getItem).mockRejectedValueOnce(new Error("storage failure"));
    const api = services({ storage });
    await expect(restorePendingAndroidAlarms("android", "tasks", api, NOW)).resolves.toBeUndefined();
  });
});
