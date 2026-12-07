import {
  dateKey,
  isPastDateTime,
  isTaskExpired,
  parseDateKey,
  removeTaskById,
} from "./planner";

export type PlannerTask = {
  id: string;
  title: string;
  date: string;
  time: string;
  done: boolean;
  reminder: boolean;
  notificationId?: string;
};

export type TaskStorage = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
};

export type TaskDraft = {
  title: string;
  date: string;
  time: string;
  reminder: boolean;
};

export type TaskValidationError = "empty-title" | "invalid-time" | "past-time";

export function validateTaskDraft(
  title: string,
  time: string,
  date: string,
  now = new Date(),
): TaskValidationError | undefined {
  if (!title.trim()) return "empty-title";
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return "invalid-time";
  if (isPastDateTime(date, time, now)) return "past-time";
  return undefined;
}

export function createTaskRecord(draft: TaskDraft, id: string): PlannerTask {
  return {
    id,
    title: draft.title.trim(),
    date: draft.date,
    time: draft.time,
    done: false,
    reminder: draft.reminder,
  };
}

export function upsertTask(
  tasks: PlannerTask[],
  task: PlannerTask,
  editingId?: string | null,
): PlannerTask[] {
  if (!editingId) return [...tasks, task];
  return tasks.map((current) =>
    current.id === editingId ? { ...task, id: editingId, done: current.done } : current,
  );
}

export function toggleTaskCompletion(tasks: PlannerTask[], id: string) {
  const task = tasks.find((item) => item.id === id);
  if (!task) return { tasks: [...tasks], cancelledReminderId: undefined };
  const nextDone = !task.done;
  return {
    tasks: tasks.map((item) => item.id === id ? { ...item, done: nextDone } : item),
    cancelledReminderId: nextDone ? task.notificationId : undefined,
  };
}

export function deleteTask(tasks: PlannerTask[], id: string): PlannerTask[] {
  return removeTaskById(tasks, id);
}

export function moveTaskOneDayForward(task: PlannerTask): PlannerTask {
  const tomorrow = parseDateKey(task.date);
  tomorrow.setDate(tomorrow.getDate() + 1);
  return {
    ...task,
    date: dateKey(tomorrow),
    done: false,
    notificationId: undefined,
  };
}

export function getTasksForDate(tasks: PlannerTask[], date: string): PlannerTask[] {
  return tasks
    .filter((task) => task.date === date)
    .sort((a, b) => a.time.localeCompare(b.time));
}

export function hasOpenTasksOnDate(tasks: PlannerTask[], date: string): boolean {
  return tasks.some((task) => task.date === date && !task.done);
}

export function normalizeExpiredTasks(tasks: PlannerTask[], now = new Date()): PlannerTask[] {
  return tasks.map((task) => ({
    ...task,
    done: task.done || isTaskExpired(task.date, task.time, now),
  }));
}

export function getMonthNavigation(currentMonth: Date, delta: number) {
  const nextMonth = new Date(currentMonth.getFullYear(), currentMonth.getMonth() + delta, 1);
  return { visibleMonth: nextMonth, selectedDate: dateKey(nextMonth) };
}

export function formatMonth(date: Date): string {
  const label = date.toLocaleDateString("ru-RU", { month: "long", year: "numeric" });
  return label.charAt(0).toUpperCase() + label.slice(1);
}

export function formatSelectedDate(key: string): string {
  const label = parseDateKey(key).toLocaleDateString("ru-RU", {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
  return label.charAt(0).toUpperCase() + label.slice(1);
}

export function formatTaskCount(count: number): string {
  const lastTwo = count % 100;
  const last = count % 10;
  if (lastTwo >= 11 && lastTwo <= 14) return `${count} дел`;
  if (last === 1) return `${count} дело`;
  if (last >= 2 && last <= 4) return `${count} дела`;
  return `${count} дел`;
}

export function prepareWheelTime(hour: number, rawMinutes: string): string | undefined {
  const minutes = rawMinutes.replace(/\D/g, "").slice(0, 2).padStart(2, "0");
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return undefined;
  if (!/^([0-5]\d)$/.test(minutes)) return undefined;
  return `${String(hour).padStart(2, "0")}:${minutes}`;
}

export async function saveTasks(storage: TaskStorage, key: string, tasks: PlannerTask[]): Promise<void> {
  await storage.setItem(key, JSON.stringify(tasks));
}

export async function restoreTasks(
  storage: TaskStorage,
  key: string,
  now = new Date(),
): Promise<PlannerTask[] | undefined> {
  const stored = await storage.getItem(key).catch(() => null);
  if (!stored) return undefined;
  try {
    const parsed: unknown = JSON.parse(stored);
    if (!Array.isArray(parsed)) return undefined;
    const tasks = normalizeExpiredTasks(parsed as PlannerTask[], now);
    if (JSON.stringify(tasks) !== JSON.stringify(parsed)) {
      await saveTasks(storage, key, tasks).catch(() => undefined);
    }
    return tasks;
  } catch {
    return undefined;
  }
}
