import { isPastDateTime, parseDateKey } from "./planner";
import type { PlannerTask, TaskStorage } from "./planner-domain";

export type PlannerPlatform = "android" | "ios" | "web" | "other";

type PermissionResult = { status: string };

export type ReminderServices = {
  getNotificationPermission(): Promise<PermissionResult>;
  requestNotificationPermission(): Promise<PermissionResult>;
  cancelNotification(id: string): Promise<unknown>;
  scheduleNotification?(task: PlannerTask, at: Date): Promise<string>;
  canScheduleExactAlarms?(): Promise<boolean>;
  requestExactAlarmPermission?(): Promise<boolean>;
  scheduleExactAlarm?(task: PlannerTask, timestamp: number): Promise<string>;
  cancelExactAlarm?(id: string): Promise<unknown>;
  storage?: TaskStorage;
  onExactAlarmPermissionRequired?(): void;
};

export function reminderDate(task: PlannerTask): Date {
  const [hour, minute] = task.time.split(":").map(Number);
  const target = parseDateKey(task.date);
  target.setHours(hour, minute, 0, 0);
  return target;
}

export async function requestNotificationAccess(services: ReminderServices): Promise<boolean> {
  const current = await services.getNotificationPermission();
  if (current.status === "granted") return true;
  const requested = await services.requestNotificationPermission();
  return requested.status === "granted";
}

export async function cancelPlannerReminder(
  id: string,
  platform: PlannerPlatform,
  services: ReminderServices,
): Promise<void> {
  if (platform === "android") {
    await services.cancelExactAlarm?.(id).catch(() => undefined);
    await services.cancelNotification(id).catch(() => undefined);
  } else if (platform === "ios") {
    await services.cancelNotification(id).catch(() => undefined);
  }
}

export async function schedulePlannerReminder(
  task: PlannerTask,
  platform: PlannerPlatform,
  services: ReminderServices,
  now = new Date(),
): Promise<string | undefined> {
  if (platform === "web" || !task.reminder) return undefined;
  const target = reminderDate(task);
  if (target.getTime() <= now.getTime()) return undefined;

  if (platform === "android") {
    if (!services.canScheduleExactAlarms || !services.scheduleExactAlarm) return undefined;
    try {
      let allowed = await services.canScheduleExactAlarms();
      if (!allowed) {
        await services.requestExactAlarmPermission?.();
        services.onExactAlarmPermissionRequired?.();
        return undefined;
      }
      allowed = await services.canScheduleExactAlarms();
      if (!allowed) return undefined;
      return await services.scheduleExactAlarm(task, target.getTime());
    } catch {
      return undefined;
    }
  }

  if (!services.scheduleNotification) return undefined;
  try {
    return await services.scheduleNotification(task, target);
  } catch {
    return undefined;
  }
}

export async function restorePendingAndroidAlarms(
  platform: PlannerPlatform,
  key: string,
  services: ReminderServices,
  now = new Date(),
): Promise<PlannerTask[] | undefined> {
  if (platform !== "android" || !services.storage || !services.canScheduleExactAlarms || !services.scheduleExactAlarm) {
    return undefined;
  }

  const permission = await services.getNotificationPermission().catch(() => ({ status: "denied" }));
  if (permission.status !== "granted") return undefined;
  const exactAlarmAllowed = await services.canScheduleExactAlarms().catch(() => false);
  if (!exactAlarmAllowed) return undefined;

  const stored = await services.storage.getItem(key).catch(() => null);
  if (!stored) return undefined;
  let savedTasks: PlannerTask[];
  try {
    const parsed: unknown = JSON.parse(stored);
    if (!Array.isArray(parsed)) return undefined;
    savedTasks = parsed as PlannerTask[];
  } catch {
    return undefined;
  }

  let changed = false;
  const updatedTasks = await Promise.all(savedTasks.map(async (task) => {
    if (!task.reminder || task.done || task.notificationId || isPastDateTime(task.date, task.time, now)) return task;
    const target = reminderDate(task);
    try {
      const notificationId = await services.scheduleExactAlarm!(task, target.getTime());
      changed = true;
      return { ...task, notificationId };
    } catch {
      return task;
    }
  }));

  if (!changed) return undefined;
  await services.storage.setItem(key, JSON.stringify(updatedTasks));
  return updatedTasks;
}
