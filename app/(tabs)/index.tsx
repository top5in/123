import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Haptics from "expo-haptics";
import * as Notifications from "expo-notifications";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  AppState,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  NativeModules,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import MaterialIcons from "@expo/vector-icons/MaterialIcons";

import { ScreenContainer } from "@/components/screen-container";
import { useColors } from "@/hooks/use-colors";
import { buildCalendarDays, dateKey, isPastDateTime, pad, parseDateKey } from "@/lib/planner";
import {
  createTaskRecord,
  deleteTask as deleteTaskFromList,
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
} from "@/lib/planner-domain";
import {
  cancelPlannerReminder,
  requestNotificationAccess,
  restorePendingAndroidAlarms,
  schedulePlannerReminder,
  type ReminderServices,
} from "@/lib/planner-reminders";

// Ф‑13 — здесь не реализуется: авторизация находится в hooks/use-auth.ts и lib/_core/*; синхронизации дел нет.

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
});

const TASKS_STORAGE_KEY = "daily-planner-tasks-v1";
const WEEK_LABELS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
const ACCENT = "#E36B4E";
const GREEN = "#26856B";
const TaskAlarm = NativeModules.TaskAlarm as {
  canScheduleExactAlarms(): Promise<boolean>;
  requestExactAlarmPermission(): Promise<boolean>;
  schedule(id: string, title: string, timestamp: number): Promise<string>;
  cancel(id: string): Promise<void>;
} | undefined;

const reminderServices: ReminderServices = {
  getNotificationPermission: () => Notifications.getPermissionsAsync(),
  requestNotificationPermission: () => Notifications.requestPermissionsAsync(),
  cancelNotification: (id) => Notifications.cancelScheduledNotificationAsync(id),
  scheduleNotification: (task, date) => Notifications.scheduleNotificationAsync({
    content: {
      title: "Время дела",
      body: task.title,
      data: { taskId: task.id },
      sound: "default",
      priority: Notifications.AndroidNotificationPriority.MAX,
    },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.DATE,
      date,
      channelId: "planner-alarm-reminders",
    },
  }),
  ...(TaskAlarm ? {
    canScheduleExactAlarms: () => TaskAlarm.canScheduleExactAlarms(),
    requestExactAlarmPermission: () => TaskAlarm.requestExactAlarmPermission(),
    scheduleExactAlarm: (task: PlannerTask, timestamp: number) => TaskAlarm.schedule(task.id, task.title, timestamp),
    cancelExactAlarm: (id: string) => TaskAlarm.cancel(id),
  } : {}),
  storage: AsyncStorage,
  onExactAlarmPermissionRequired: () => Alert.alert(
    "Разрешите точные будильники",
    "Android открыл настройки специального доступа. Разрешите будильники и вернитесь в приложение — задача будет автоматически назначена.",
  ),
};

async function configureNotifications() {
  return requestNotificationAccess(reminderServices);
}

async function cancelReminder(id: string) {
  await cancelPlannerReminder(id, Platform.OS as "android" | "ios" | "web" | "other", reminderServices);
}

async function scheduleReminder(task: PlannerTask) {
  return schedulePlannerReminder(task, Platform.OS as "android" | "ios" | "web" | "other", reminderServices);
}

async function reschedulePendingAndroidAlarms() {
  return restorePendingAndroidAlarms(
    Platform.OS as "android" | "ios" | "web" | "other",
    TASKS_STORAGE_KEY,
    reminderServices,
  );
}

const WHEEL_ROW_HEIGHT = 50;
const WHEEL_VISIBLE_ROWS = 5;

function TimeWheel({
  values,
  selectedValue,
  onValueChange,
  muted,
  border,
  accent,
}: {
  values: number[];
  selectedValue: number;
  onValueChange: (value: number) => void;
  muted: string;
  border: string;
  accent: string;
}) {
  const scrollRef = useRef<ScrollView>(null);
  const currentIndex = useRef(selectedValue);
  const ready = useRef(false);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      scrollRef.current?.scrollTo({ y: selectedValue * WHEEL_ROW_HEIGHT, animated: false });
      ready.current = true;
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <View style={styles.wheelFrame}>
      <ScrollView
        ref={scrollRef}
        showsVerticalScrollIndicator={false}
        bounces={false}
        snapToInterval={WHEEL_ROW_HEIGHT}
        snapToAlignment="start"
        decelerationRate="fast"
        scrollEventThrottle={16}
        contentContainerStyle={styles.wheelContent}
        onScroll={(event) => {
          if (!ready.current) return;
          const index = Math.max(0, Math.min(values.length - 1, Math.round(event.nativeEvent.contentOffset.y / WHEEL_ROW_HEIGHT)));
          if (index !== currentIndex.current) {
            currentIndex.current = index;
            onValueChange(values[index]);
          }
        }}
      >
        {values.map((value, index) => (
          <Pressable
            key={value}
            accessibilityRole="button"
            accessibilityLabel={String(value).padStart(2, "0")}
            onPress={() => scrollRef.current?.scrollTo({ y: index * WHEEL_ROW_HEIGHT, animated: true })}
            style={styles.wheelItem}
          >
            <Text style={[
              styles.wheelNumber,
              { color: value === selectedValue ? accent : muted, opacity: Math.abs(index - selectedValue) > 1 ? 0.5 : 0.8 },
              value === selectedValue && { fontWeight: "900" },
            ]}>{String(value).padStart(2, "0")}</Text>
          </Pressable>
        ))}
      </ScrollView>
      <View pointerEvents="none" style={[styles.wheelSelectionBand, { borderColor: border }]} />
    </View>
  );
}

export default function HomeScreen() {
  const colors = useColors();
  const today = useMemo(() => new Date(), []);
  const todayKey = dateKey(today);
  const [visibleMonth, setVisibleMonth] = useState(new Date(today.getFullYear(), today.getMonth(), 1));
  const [selectedDate, setSelectedDate] = useState(todayKey);
  const [tasks, setTasks] = useState<PlannerTask[]>([]);
  const [showComposer, setShowComposer] = useState(false);
  const [actionTask, setActionTask] = useState<PlannerTask | null>(null);
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [showTimePicker, setShowTimePicker] = useState(false);
  const [timePickerSession, setTimePickerSession] = useState(0);
  const [pickerHour, setPickerHour] = useState(9);
  const [pickerMinutes, setPickerMinutes] = useState("00");
  const [title, setTitle] = useState("");
  const [time, setTime] = useState("09:00");
  const [reminder, setReminder] = useState(true);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    restoreTasks(AsyncStorage, TASKS_STORAGE_KEY)
      .then((restoredTasks) => {
        if (restoredTasks) setTasks(restoredTasks);
      })
      .catch(() => undefined)
      .finally(() => setIsLoading(false));

    if (Platform.OS !== "web") {
      configureNotifications().catch(() => undefined);
    }
  }, []);

  useEffect(() => {
    if (isLoading || tasks.length === 0) return;
    const timer = setInterval(() => {
      setTasks((currentTasks) => {
        const normalizedTasks = normalizeExpiredTasks(currentTasks);
        if (normalizedTasks.some((task, index) => task.done !== currentTasks[index].done)) {
          void AsyncStorage.setItem(TASKS_STORAGE_KEY, JSON.stringify(normalizedTasks));
        }
        return normalizedTasks;
      });
    }, 60_000);
    return () => clearInterval(timer);
  }, [isLoading, tasks.length]);

  useEffect(() => {
    if (isLoading || Platform.OS !== "android" || !TaskAlarm) return;
    let active = true;
    let syncing = false;
    const syncPendingAlarms = async () => {
      if (syncing) return;
      syncing = true;
      try {
        const updatedTasks = await reschedulePendingAndroidAlarms();
        if (active && updatedTasks) setTasks(updatedTasks);
      } catch {
        // Keep the saved task; a later app activation can retry scheduling.
      } finally {
        syncing = false;
      }
    };
    void syncPendingAlarms();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void syncPendingAlarms();
    });
    return () => {
      active = false;
      subscription.remove();
    };
  }, [isLoading, tasks]);

  // Ф‑12 — Начало: сохранить дела локально.
  const persistTasks = async (nextTasks: PlannerTask[]) => {
    setTasks(nextTasks);
    await saveTasks(AsyncStorage, TASKS_STORAGE_KEY, nextTasks);
  };

  // Ф‑12 — Конец: сохранить дела локально.
  const calendarDays = useMemo(
    () => buildCalendarDays(visibleMonth, todayKey),
    [visibleMonth, todayKey],
  );

  const selectedTasks = useMemo(
    () => getTasksForDate(tasks, selectedDate),
    [selectedDate, tasks],
  );

  // Ф‑02 — Начало: выбрать дату календаря.
  const selectDate = (date: string) => {
    setSelectedDate(date);
    void Haptics.selectionAsync().catch(() => undefined);
  };
  // Ф‑02 — Конец: выбрать дату.

  // Ф‑09 — Начало: проверить, есть ли незавершённое дело на дату.
  const hasOpenTasks = (date: string) => hasOpenTasksOnDate(tasks, date);
  // Ф‑09 — Конец: проверить занятость даты.

  // Ф‑03/04 — Начало: открыть форму создания или редактирования.
  const openComposer = (task?: PlannerTask) => {
    setEditingTaskId(task?.id ?? null);
    setTitle(task?.title ?? "");
    setTime(task?.time ?? "09:00");
    setReminder(task?.reminder ?? true);
    setShowComposer(true);
  };

  // Ф‑03/04 — Конец: открыть форму.
  // Ф‑03/04 — Начало: открыть выбор времени.
  const openTimePicker = () => {
    const [hour, minute] = time.split(":").map(Number);
    setPickerHour(Number.isFinite(hour) ? hour : 9);
    setPickerMinutes(Number.isFinite(minute) ? pad(minute) : "00");
    setTimePickerSession((session) => session + 1);
    setShowComposer(false);
    setShowTimePicker(true);
  };

  // Ф‑03/04 — Конец: открыть выбор времени.
  // Ф‑03/04 — Начало: применить выбранное время.
  const applyTime = () => {
    const selectedTime = prepareWheelTime(pickerHour, pickerMinutes);
    if (!selectedTime) {
      Alert.alert("Проверьте время", "Введите часы от 00 до 23 и минуты от 00 до 59.");
      return;
    }
    setTime(selectedTime);
    setShowTimePicker(false);
    setShowComposer(true);
  };

  // Ф‑03/04 — Конец: применить время.
  // Ф‑03/04 — Начало: закрыть выбор времени.
  const closeTimePicker = () => {
    setShowTimePicker(false);
    setShowComposer(true);
  };

  // Ф‑03/04 — Конец: закрыть выбор времени.
  // Ф‑03/04 — Начало: создать дело или сохранить изменения.
  const saveTask = async () => {
    const validationError = validateTaskDraft(title, time, selectedDate);
    if (validationError === "empty-title") {
      Alert.alert("Добавьте название", "Напишите, что нужно сделать.");
      return;
    }
    if (validationError === "invalid-time") {
      Alert.alert("Проверьте время", "Используйте формат ЧЧ:ММ, например 18:30.");
      return;
    }
    if (validationError === "past-time") {
      Alert.alert("Это время уже прошло", "Выберите время позже текущего или будущую дату.");
      return;
    }

    const nextTask = createTaskRecord(
      { title, date: selectedDate, time, reminder },
      editingTaskId ?? `${Date.now()}`,
    );

    const previousTask = editingTaskId ? tasks.find((task) => task.id === editingTaskId) : undefined;
    if (previousTask?.notificationId) {
      await cancelReminder(previousTask.notificationId);
    }
    if (reminder && Platform.OS !== "web") {
      const allowed = await configureNotifications();
      if (allowed) {
        nextTask.notificationId = await scheduleReminder(nextTask);
        if (!nextTask.notificationId && (Platform.OS !== "android" || !TaskAlarm)) nextTask.reminder = false;
      } else {
        nextTask.reminder = false;
        Alert.alert("Разрешите уведомления", "Без разрешения приложение не сможет показать кнопку «Стоп» для звонящего будильника.");
      }
    }

    const nextTasks = upsertTask(tasks, nextTask, editingTaskId);
    await persistTasks(nextTasks);
    setShowComposer(false);
    setEditingTaskId(null);
    await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
  };

  // Ф‑03/04 — Конец: сохранить дело.
  // Ф‑05 — Начало: отметить дело выполненным или вернуть отметку.
  const toggleTask = async (task: PlannerTask) => {
    const transition = toggleTaskCompletion(tasks, task.id);
    if (transition.cancelledReminderId) {
      await cancelReminder(transition.cancelledReminderId);
    }
    const nextTasks = transition.tasks;
    await persistTasks(nextTasks);
    await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
  };

  // Ф‑05 — Конец: переключить отметку.
  // Ф‑06 — Начало: удалить дело и его напоминание.
  const deleteTask = async (task: PlannerTask) => {
    if (task.notificationId) {
      await cancelReminder(task.notificationId);
    }
    await persistTasks(deleteTaskFromList(tasks, task.id));
    setActionTask(null);
  };

  // Ф‑06 — Конец: удалить дело.
  // Ф‑06 — Начало: запросить подтверждение удаления.
  const removeTask = (task: PlannerTask) => {
    if (Platform.OS === "web") {
      if (typeof window === "undefined" || window.confirm(`Удалить дело «${task.title}»?`)) {
        void deleteTask(task);
      }
      return;
    }
    Alert.alert("Удалить дело?", task.title, [
      { text: "Отмена", style: "cancel" },
      { text: "Удалить", style: "destructive", onPress: () => { void deleteTask(task); } },
    ]);
  };

  // Ф‑06 — Конец: подтверждение удаления.
  // Ф‑04 — Начало: открыть выбранное дело для редактирования.
  const editSelectedTask = () => {
    const task = actionTask;
    setActionTask(null);
    if (task) openComposer(task);
  };

  // Ф‑04 — Конец: открыть редактирование.
  // Ф‑06 — Начало: удалить выбранное дело из меню.
  const deleteSelectedTask = () => {
    const task = actionTask;
    setActionTask(null);
    if (task) removeTask(task);
  };

  // Ф‑06 — Конец: удалить из меню.
  // Ф‑01 — Начало: переключить месяц календаря.
  const moveMonth = (delta: number) => {
    const next = getMonthNavigation(visibleMonth, delta);
    setVisibleMonth(next.visibleMonth);
    setSelectedDate(next.selectedDate);
  };

  // Ф‑01 — Конец: переключение месяца.
  // Ф‑07 — Начало: перенести дело на следующий день.
  const moveTaskToTomorrow = async (task: PlannerTask) => {
    if (task.notificationId) {
      await cancelReminder(task.notificationId);
    }
    const movedTask = moveTaskOneDayForward(task);
    if (Platform.OS !== "web" && !isPastDateTime(movedTask.date, movedTask.time)) {
      const allowed = await configureNotifications();
      if (allowed) {
        movedTask.notificationId = await scheduleReminder(movedTask);
        if (!movedTask.notificationId && (Platform.OS !== "android" || !TaskAlarm)) movedTask.reminder = false;
      } else {
        movedTask.reminder = false;
      }
    }
    await persistTasks(tasks.map((item) => item.id === task.id ? movedTask : item));
    setActionTask(null);
  };

  // Ф‑07 — Конец: перенос дела.
  return (
    <ScreenContainer containerClassName="bg-background" className="px-5">
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.scrollContent}>
        <View style={styles.topRow}>
          <View>
          </View>
          <Pressable
            accessibilityLabel="Добавить дело"
            onPress={() => openComposer()}
            style={({ pressed }) => [styles.addHeaderButton, { backgroundColor: ACCENT }, pressed && styles.pressed]}
          >
            <MaterialIcons name="add" size={25} color="#FFFFFF" />
          </Pressable>
        </View>

        {/* Ф‑01/02/09 — Начало: календарь, выбор даты и индикатор занятости. */}
        <View style={[styles.monthCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <View style={styles.monthHeader}>
            <Pressable onPress={() => moveMonth(-1)} style={({ pressed }) => [styles.iconButton, pressed && styles.pressed]}>
              <MaterialIcons name="chevron-left" size={24} color={colors.foreground} />
            </Pressable>
            <Text style={[styles.monthTitle, { color: colors.foreground }]}>{formatMonth(visibleMonth)}</Text>
            <Pressable onPress={() => moveMonth(1)} style={({ pressed }) => [styles.iconButton, pressed && styles.pressed]}>
              <MaterialIcons name="chevron-right" size={24} color={colors.foreground} />
            </Pressable>
          </View>

          <View style={styles.weekRow}>
            {WEEK_LABELS.map((label) => <Text key={label} style={[styles.weekLabel, { color: colors.muted }]}>{label}</Text>)}
          </View>
          <FlatList
            data={calendarDays}
            extraData={selectedDate}
            numColumns={7}
            scrollEnabled={false}
            keyExtractor={(item) => item.date}
            columnWrapperStyle={styles.calendarRow}
            renderItem={({ item }) => {
              const selected = item.date === selectedDate;
              const dayHasTasks = hasOpenTasks(item.date);
              return (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={parseDateKey(item.date).toLocaleDateString("ru-RU", { weekday: "long", day: "numeric", month: "long" })}
                  accessibilityState={{ selected }}
                  onPress={() => selectDate(item.date)}
                  style={({ pressed }) => [
                    styles.dayCell,
                    pressed && styles.pressed,
                  ]}
                >
                  <View style={[styles.dayMark, selected && styles.selectedDayMark]}>
                    <Text style={[
                      styles.dayText,
                      { color: item.currentMonth ? colors.foreground : colors.muted },
                      selected && styles.selectedDayText,
                      item.isToday && !selected && { color: ACCENT, fontWeight: "800" },
                    ]}>{item.day}</Text>
                    {dayHasTasks && <View style={[styles.taskDot, { backgroundColor: selected ? "#FFFFFF" : ACCENT }]} />}
                  </View>
                </Pressable>
              );
            }}
          />
        </View>

        {/* Ф‑01/02/09 — Конец: календарь. */}
        {/* Ф‑08 — Начало: список дел выбранного дня. */}
        <View style={styles.sectionHeader}>
          <View>
            <Text style={[styles.sectionTitle, { color: colors.foreground }]}>{formatSelectedDate(selectedDate)}</Text>
            <Text style={[styles.sectionSubtitle, { color: colors.muted }]}>Список дел на выбранную дату</Text>
          </View>
          <View style={[styles.countBadge, { backgroundColor: "#FCE8E1" }]}>
            <Text style={[styles.countText, { color: ACCENT }]}>{formatTaskCount(selectedTasks.length)}</Text>
          </View>
        </View>

        {selectedTasks.length > 0 && (
          <Pressable onPress={() => openComposer()} style={({ pressed }) => [styles.addAnotherButton, { borderColor: ACCENT }, pressed && styles.pressed]}>
            <MaterialIcons name="add" size={18} color={ACCENT} />
            <Text style={[styles.addAnotherText, { color: ACCENT }]}>Добавить ещё дело</Text>
          </Pressable>
        )}

        {/* Ф‑08: дела выбранного дня, отсортированные по времени. */}
        {isLoading ? (
          <View style={styles.emptyState}>
            <Text style={[styles.emptyTitle, { color: colors.foreground }]}>Загружаем ваш план…</Text>
          </View>
        ) : (
          <FlatList
            data={selectedTasks}
            scrollEnabled={false}
            keyExtractor={(item) => item.id}
            contentContainerStyle={selectedTasks.length === 0 ? styles.emptyList : undefined}
            ListEmptyComponent={
              <View style={styles.emptyState}>
                <View style={[styles.emptyIcon, { backgroundColor: "#FCE8E1" }]}>
                  <MaterialIcons name="event-note" size={28} color={ACCENT} />
                </View>
                <Text style={[styles.emptyTitle, { color: colors.foreground }]}>День пока свободен</Text>
                <Text style={[styles.emptyText, { color: colors.muted }]}>Добавьте дело, чтобы день стал понятнее.</Text>
                <Pressable onPress={() => openComposer()} style={({ pressed }) => [styles.emptyButton, { borderColor: ACCENT }, pressed && styles.pressed]}>
                  <Text style={[styles.emptyButtonText, { color: ACCENT }]}>Добавить дело</Text>
                </Pressable>
              </View>
            }
            renderItem={({ item }) => (
              <Pressable
                onLongPress={() => setActionTask(item)}
                style={({ pressed }) => [styles.taskCard, { backgroundColor: colors.surface, borderColor: colors.border }, pressed && styles.pressed]}
              >
                <View style={styles.taskMain}>
                  <Text style={[styles.taskTime, { color: ACCENT }]}>{item.time}</Text>
                  <Text style={[styles.taskTitle, { color: colors.foreground }, item.done && styles.doneText]}>{item.title}</Text>
                  {item.reminder && !item.done && <View style={styles.reminderLine}><MaterialIcons name="notifications-none" size={14} color={colors.muted} /><Text style={[styles.reminderText, { color: colors.muted }]}>Будильник включён</Text></View>}
                </View>
                <View style={styles.taskActions}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={item.done ? `Снять отметку: ${item.title}` : `Отметить выполненным: ${item.title}`}
                    accessibilityState={{ checked: item.done }}
                    onPress={() => toggleTask(item)}
                    style={({ pressed }) => [styles.checkButton, { backgroundColor: item.done ? "#E9F3EE" : colors.background, borderColor: colors.border }, pressed && styles.pressed]}
                  >
                    <View style={[styles.checkbox, { borderColor: item.done ? GREEN : colors.border }, item.done && { backgroundColor: GREEN }]}>
                      {item.done && <MaterialIcons name="check" size={17} color="#FFFFFF" />}
                    </View>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Действия для дела: ${item.title}`}
                    onPress={() => setActionTask(item)}
                    style={({ pressed }) => [styles.deleteButton, { backgroundColor: colors.background, borderColor: colors.border }, pressed && styles.pressed]}
                  >
                    <MaterialIcons name="more-horiz" size={26} color={colors.muted} />
                  </Pressable>
                </View>
              </Pressable>
            )}
          />
        )}

        {/* Ф‑08 — Конец: список дел выбранного дня. */}
        <View style={[styles.tipCard, { backgroundColor: "#E9F3EE" }]}>
          <View style={[styles.tipIcon, { backgroundColor: "#D1E9DE" }]}><MaterialIcons name="lightbulb-outline" size={20} color={GREEN} /></View>
          <View style={styles.tipCopy}>
            <Text style={[styles.tipTitle, { color: GREEN }]}>Маленький шаг — тоже план</Text>
            <Text style={[styles.tipText, { color: "#4C7565" }]}>Разбейте большие дела на конкретные действия с временем.</Text>
          </View>
        </View>
      </ScrollView>

      <Modal visible={actionTask !== null} transparent animationType="fade" onRequestClose={() => setActionTask(null)}>
        <View style={styles.actionBackdrop}>
          <View style={[styles.actionMenu, { backgroundColor: colors.background }]}> 
            <View style={styles.actionMenuTitleRow}>
              <View style={{ flex: 1 }}>
                <Text style={[styles.actionMenuEyebrow, { color: ACCENT }]}>ДЕЙСТВИЯ</Text>
                <Text style={[styles.actionMenuTitle, { color: colors.foreground }]} numberOfLines={1}>{actionTask?.title}</Text>
              </View>
              <Pressable onPress={() => setActionTask(null)} style={styles.closeButton}>
                <MaterialIcons name="close" size={20} color={colors.muted} />
              </Pressable>
            </View>
            <Pressable
              onPress={editSelectedTask}
              accessibilityRole="button"
              accessibilityLabel="Изменить данные дела"
              style={({ pressed }) => [styles.actionRow, pressed && styles.pressed]}
            >
              <View style={[styles.actionIcon, { backgroundColor: "#FCE8E1" }]}><MaterialIcons name="edit" size={20} color={ACCENT} /></View>
              <View><Text style={[styles.actionTitle, { color: colors.foreground }]}>Изменить данные</Text><Text style={[styles.actionSubtitle, { color: colors.muted }]}>Название, время или напоминание</Text></View>
            </Pressable>
            <Pressable
              onPress={() => {
                if (actionTask) moveTaskToTomorrow(actionTask);
              }}
              style={({ pressed }) => [styles.actionRow, pressed && styles.pressed]}
            >
              <View style={[styles.actionIcon, { backgroundColor: "#E9F3EE" }]}><MaterialIcons name="event-repeat" size={20} color={GREEN} /></View>
              <View><Text style={[styles.actionTitle, { color: colors.foreground }]}>Перенести на завтра</Text><Text style={[styles.actionSubtitle, { color: colors.muted }]}>Сохранить дело и напоминание</Text></View>
            </Pressable>
            <Pressable
              onPress={deleteSelectedTask}
              accessibilityRole="button"
              accessibilityLabel="Удалить дело"
              style={({ pressed }) => [styles.actionRow, pressed && styles.pressed]}
            >
              <View style={[styles.actionIcon, { backgroundColor: "#FBE8E6" }]}><MaterialIcons name="delete-outline" size={20} color="#C9584C" /></View>
              <View><Text style={[styles.actionTitle, { color: "#C9584C" }]}>Удалить дело</Text><Text style={[styles.actionSubtitle, { color: colors.muted }]}>Это действие нельзя отменить</Text></View>
            </Pressable>
          </View>
        </View>
      </Modal>

      <Modal visible={showTimePicker} transparent animationType="slide" onRequestClose={closeTimePicker}>
        <KeyboardAvoidingView style={styles.modalRoot} behavior={Platform.OS === "ios" ? "padding" : undefined}>
          <Pressable style={styles.modalBackdrop} onPress={closeTimePicker} />
          <View style={[styles.timeSheet, { backgroundColor: colors.background }]}>
            <View style={styles.sheetHandle} />
            <View style={styles.sheetHeader}>
              <View>
                <Text style={[styles.sheetEyebrow, { color: ACCENT }]}>ВРЕМЯ ДЕЛА</Text>
                <Text style={[styles.sheetTitle, { color: colors.foreground }]}>Выберите время</Text>
              </View>
              <Pressable onPress={closeTimePicker} style={({ pressed }) => [styles.closeButton, pressed && styles.pressed]}>
                <MaterialIcons name="close" size={22} color={colors.muted} />
              </Pressable>
            </View>
            <View style={styles.wheelsRow}>
              <View style={styles.wheelColumn}>
                <Text style={[styles.wheelLabel, { color: colors.muted }]}>ЧАСЫ</Text>
                <TimeWheel
                  key={`hours-${timePickerSession}`}
                  values={Array.from({ length: 24 }, (_, hour) => hour)}
                  selectedValue={pickerHour}
                  onValueChange={setPickerHour}
                  muted={colors.muted}
                  border={ACCENT}
                  accent={ACCENT}
                />
              </View>
              <Text style={[styles.wheelColon, { color: ACCENT }]}>:</Text>
              <View style={styles.wheelColumn}>
                <Text style={[styles.wheelLabel, { color: colors.muted }]}>МИНУТЫ</Text>
                <TimeWheel
                  key={`minutes-${timePickerSession}`}
                  values={Array.from({ length: 60 }, (_, minute) => minute)}
                  selectedValue={Number(pickerMinutes) || 0}
                  onValueChange={(minute) => setPickerMinutes(pad(minute))}
                  muted={colors.muted}
                  border={ACCENT}
                  accent={ACCENT}
                />
              </View>
            </View>
            <Text style={[styles.wheelHint, { color: colors.muted }]}>Прокрутите колёса вверх или вниз</Text>
            <Pressable onPress={applyTime} style={({ pressed }) => [styles.saveButton, { backgroundColor: ACCENT }, pressed && styles.pressed]}>
              <MaterialIcons name="check" size={20} color="#FFFFFF" />
              <Text style={styles.saveButtonText}>Выбрать {pad(pickerHour)}:{pickerMinutes || "00"}</Text>
            </Pressable>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Ф‑03/04: форма создания и редактирования дела. */}
      <Modal visible={showComposer} transparent animationType="slide" onRequestClose={() => setShowComposer(false)}>
        <KeyboardAvoidingView style={styles.modalRoot} behavior={Platform.OS === "ios" ? "padding" : undefined}>
          <Pressable style={styles.modalBackdrop} onPress={() => setShowComposer(false)} />
          <View style={[styles.sheet, { backgroundColor: colors.background }]}>
            <View style={styles.sheetHandle} />
            <View style={styles.sheetHeader}>
              <View>
                <Text style={[styles.sheetEyebrow, { color: ACCENT }]}>{editingTaskId ? "РЕДАКТИРОВАНИЕ" : "НОВОЕ ДЕЛО"}</Text>
                <Text style={[styles.sheetTitle, { color: colors.foreground }]}>{editingTaskId ? "Изменить дело" : "Что запланировать?"}</Text>
              </View>
              <Pressable onPress={() => setShowComposer(false)} style={({ pressed }) => [styles.closeButton, pressed && styles.pressed]}>
                <MaterialIcons name="close" size={22} color={colors.muted} />
              </Pressable>
            </View>
            <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
              <Text style={[styles.inputLabel, { color: colors.muted }]}>ДЕЛО</Text>
              <TextInput
                autoFocus
                value={title}
                onChangeText={setTitle}
                placeholder="Например, позвонить клиенту"
                placeholderTextColor={colors.muted}
                style={[styles.textInput, { color: colors.foreground, borderColor: colors.border, backgroundColor: colors.surface }]}
                returnKeyType="done"
              />
              <View style={styles.formRow}>
                <View style={styles.timeField}>
                  <Text style={[styles.inputLabel, { color: colors.muted }]}>ВРЕМЯ</Text>
                  <Pressable onPress={openTimePicker} style={({ pressed }) => [styles.timeInputWrap, { borderColor: colors.border, backgroundColor: colors.surface }, pressed && styles.pressed]}>
                    <MaterialIcons name="schedule" size={19} color={ACCENT} />
                    <Text style={[styles.timeInput, { color: colors.foreground }]}>{time}</Text>
                    <MaterialIcons name="keyboard-arrow-down" size={19} color={colors.muted} />
                  </Pressable>
                </View>
                <View style={styles.dateField}>
                  <Text style={[styles.inputLabel, { color: colors.muted }]}>ДАТА</Text>
                  <View style={[styles.datePill, { backgroundColor: "#FCE8E1" }]}>
                    <MaterialIcons name="event" size={17} color={ACCENT} />
                    <Text style={[styles.datePillText, { color: ACCENT }]}>{parseDateKey(selectedDate).toLocaleDateString("ru-RU", { day: "numeric", month: "short" })}</Text>
                  </View>
                </View>
              </View>
              <View style={[styles.reminderToggle, { borderColor: colors.border, backgroundColor: colors.surface }]}>
                <View style={styles.reminderCopy}>
                  <View style={[styles.reminderIcon, { backgroundColor: "#FCE8E1" }]}><MaterialIcons name="notifications-none" size={21} color={ACCENT} /></View>
                  <View><Text style={[styles.reminderTitle, { color: colors.foreground }]}>Будильник в это время</Text><Text style={[styles.reminderSubtext, { color: colors.muted }]}>Звук и вибрация на телефоне</Text></View>
                </View>
                <Switch value={reminder} onValueChange={setReminder} trackColor={{ false: colors.border, true: "#F4B29F" }} thumbColor={reminder ? ACCENT : "#F4F5F5"} />
              </View>
                <Pressable onPress={saveTask} style={({ pressed }) => [styles.saveButton, { backgroundColor: ACCENT }, pressed && styles.pressed]}>
                <MaterialIcons name="check" size={20} color="#FFFFFF" />
                <Text style={styles.saveButtonText}>{editingTaskId ? "Сохранить изменения" : "Сохранить дело"}</Text>
              </Pressable>
              {Platform.OS === "web" && <Text style={[styles.webNote, { color: colors.muted }]}>В веб-просмотре напоминания не показываются, но в мобильной версии они будут работать.</Text>}
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  scrollContent: { paddingTop: 18, paddingBottom: 34 },
  topRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 22 },
  eyebrow: { fontSize: 11, fontWeight: "800", letterSpacing: 1.5, marginBottom: 5 },
  title: { fontSize: 31, lineHeight: 38, fontWeight: "800", letterSpacing: -0.7 },
  addHeaderButton: { width: 48, height: 48, borderRadius: 16, alignItems: "center", justifyContent: "center", shadowColor: ACCENT, shadowOpacity: 0.2, shadowRadius: 9, shadowOffset: { width: 0, height: 5 }, elevation: 4 },
  monthCard: { borderRadius: 26, borderWidth: 1, paddingHorizontal: 12, paddingTop: 18, paddingBottom: 17, marginBottom: 22 },
  monthHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 20 },
  monthTitle: { fontSize: 20, fontWeight: "800" },
  iconButton: { width: 42, height: 42, alignItems: "center", justifyContent: "center", borderRadius: 15 },
  weekRow: { flexDirection: "row", marginBottom: 9 },
  weekLabel: { flex: 1, textAlign: "center", fontSize: 13, fontWeight: "800" },
  calendarRow: { justifyContent: "space-around" },
  dayCell: { width: "14.28%", height: 52, alignItems: "center", justifyContent: "center" },
  dayMark: { width: 42, height: 42, borderRadius: 21, alignItems: "center", justifyContent: "center", position: "relative" },
  selectedDayMark: { backgroundColor: ACCENT, borderWidth: 2, borderColor: "#B74831", elevation: 4 },
  dayText: { fontSize: 20, fontWeight: "700", lineHeight: 26, fontVariant: ["tabular-nums"] },
  selectedDayText: { color: "#FFFFFF", fontWeight: "800" },
  taskDot: { width: 5, height: 5, borderRadius: 3, position: "absolute", bottom: 5 },
  sectionHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 13 },
  sectionTitle: { fontSize: 18, fontWeight: "800", marginBottom: 3 },
  sectionSubtitle: { fontSize: 12, lineHeight: 17 },
  countBadge: { borderRadius: 12, paddingHorizontal: 10, paddingVertical: 7 },
  countText: { fontSize: 11, fontWeight: "800" },
  addAnotherButton: { alignSelf: "flex-start", minHeight: 48, borderWidth: 1, borderRadius: 15, paddingHorizontal: 16, paddingVertical: 11, flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 14 },
  addAnotherText: { fontSize: 14, fontWeight: "800" },
  emptyList: { minHeight: 220 },
  emptyState: { alignItems: "center", justifyContent: "center", paddingVertical: 30 },
  emptyIcon: { width: 62, height: 62, borderRadius: 21, alignItems: "center", justifyContent: "center", marginBottom: 14 },
  emptyTitle: { fontSize: 17, fontWeight: "800", marginBottom: 5 },
  emptyText: { fontSize: 13, lineHeight: 19, textAlign: "center", marginBottom: 16 },
  emptyButton: { minHeight: 48, borderWidth: 1, borderRadius: 14, paddingHorizontal: 18, paddingVertical: 12, alignItems: "center", justifyContent: "center" },
  emptyButtonText: { fontSize: 14, fontWeight: "800" },
  taskCard: { minHeight: 92, borderRadius: 20, borderWidth: 1, marginBottom: 12, paddingVertical: 15, paddingHorizontal: 16, gap: 12, flexDirection: "row", alignItems: "center" },
  taskMain: { flex: 1, minWidth: 0 },
  taskActions: { flexDirection: "row", alignItems: "center", gap: 8 },
  checkButton: { width: 50, height: 50, borderRadius: 16, borderWidth: 1, borderColor: "#E4E6E5", alignItems: "center", justifyContent: "center" },
  checkbox: { width: 30, height: 30, borderRadius: 10, borderWidth: 2, alignItems: "center", justifyContent: "center" },
  taskTime: { fontSize: 13, fontWeight: "900", marginBottom: 4 },
  taskTitle: { fontSize: 16, lineHeight: 22, fontWeight: "800" },
  doneText: { textDecorationLine: "line-through", opacity: 0.5 },
  reminderLine: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 5 },
  reminderText: { fontSize: 11 },
  deleteButton: { width: 50, height: 50, borderRadius: 16, borderWidth: 1, borderColor: "#E4E6E5", alignItems: "center", justifyContent: "center" },
  tipCard: { marginTop: 19, borderRadius: 18, padding: 14, flexDirection: "row", alignItems: "center" },
  tipIcon: { width: 38, height: 38, borderRadius: 13, alignItems: "center", justifyContent: "center", marginRight: 11 },
  tipCopy: { flex: 1 },
  tipTitle: { fontSize: 13, fontWeight: "800", marginBottom: 3 },
  tipText: { fontSize: 12, lineHeight: 17 },
  pressed: { opacity: 0.72, transform: [{ scale: 0.98 }] },
  modalRoot: { flex: 1, justifyContent: "flex-end" },
  modalBackdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: "rgba(25, 25, 25, 0.42)" },
  sheet: { borderTopLeftRadius: 30, borderTopRightRadius: 30, paddingHorizontal: 21, paddingTop: 10, paddingBottom: 24, maxHeight: "82%" },
  sheetHandle: { alignSelf: "center", width: 42, height: 4, borderRadius: 3, backgroundColor: "#D4D6D6", marginBottom: 18 },
  sheetHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 22 },
  sheetEyebrow: { fontSize: 10, fontWeight: "800", letterSpacing: 1.4, marginBottom: 4 },
  sheetTitle: { fontSize: 24, lineHeight: 30, fontWeight: "800" },
  closeButton: { width: 44, height: 44, borderRadius: 15, backgroundColor: "#F1F2F2", alignItems: "center", justifyContent: "center" },
  inputLabel: { fontSize: 10, fontWeight: "800", letterSpacing: 1.1, marginBottom: 8 },
  textInput: { height: 52, borderWidth: 1, borderRadius: 15, paddingHorizontal: 15, fontSize: 15, marginBottom: 18 },
  formRow: { flexDirection: "row", gap: 12, marginBottom: 18 },
  timeField: { flex: 1 },
  dateField: { flex: 1 },
  timeInputWrap: { height: 52, borderWidth: 1, borderRadius: 15, paddingHorizontal: 13, flexDirection: "row", alignItems: "center" },
  timeInput: { flex: 1, fontSize: 15, fontWeight: "700", marginLeft: 8 },
  timeSheet: { borderTopLeftRadius: 30, borderTopRightRadius: 30, paddingHorizontal: 21, paddingTop: 10, paddingBottom: 24 },
  wheelsRow: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 12, marginTop: 2 },
  wheelColumn: { alignItems: "center", flex: 1 },
  wheelLabel: { fontSize: 10, fontWeight: "900", letterSpacing: 1.6, marginBottom: 8 },
  wheelFrame: { height: WHEEL_ROW_HEIGHT * WHEEL_VISIBLE_ROWS, width: "100%", overflow: "hidden", position: "relative" },
  wheelContent: { paddingVertical: WHEEL_ROW_HEIGHT * 2 },
  wheelItem: { height: WHEEL_ROW_HEIGHT, alignItems: "center", justifyContent: "center" },
  wheelNumber: { fontSize: 28, lineHeight: 36, fontWeight: "600", fontVariant: ["tabular-nums"] },
  wheelSelectionBand: { position: "absolute", top: WHEEL_ROW_HEIGHT * 2, left: 3, right: 3, height: WHEEL_ROW_HEIGHT, borderTopWidth: 1, borderBottomWidth: 1, borderRadius: 13, backgroundColor: "rgba(227,107,78,0.10)" },
  wheelColon: { fontSize: 34, fontWeight: "900", marginTop: 22 },
  wheelHint: { fontSize: 11, textAlign: "center", marginTop: 6, marginBottom: 14 },
  datePill: { height: 52, borderRadius: 15, paddingHorizontal: 13, flexDirection: "row", alignItems: "center", gap: 7 },
  datePillText: { fontSize: 13, fontWeight: "800" },
  reminderToggle: { borderWidth: 1, borderRadius: 17, padding: 12, flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 19 },
  reminderCopy: { flexDirection: "row", alignItems: "center", flex: 1 },
  reminderIcon: { width: 38, height: 38, borderRadius: 13, alignItems: "center", justifyContent: "center", marginRight: 10 },
  reminderTitle: { fontSize: 13, fontWeight: "800", marginBottom: 3 },
  reminderSubtext: { fontSize: 11 },
  saveButton: { height: 54, borderRadius: 17, alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 7, marginBottom: 12 },
  saveButtonText: { color: "#FFFFFF", fontSize: 15, fontWeight: "800" },
  webNote: { fontSize: 11, lineHeight: 16, textAlign: "center", paddingHorizontal: 14 },
  actionBackdrop: { flex: 1, backgroundColor: "rgba(25, 25, 25, 0.42)", justifyContent: "flex-end" },
  actionMenu: { borderTopLeftRadius: 28, borderTopRightRadius: 28, paddingHorizontal: 21, paddingTop: 18, paddingBottom: 25 },
  actionMenuTitleRow: { flexDirection: "row", alignItems: "center", marginBottom: 17 },
  actionMenuEyebrow: { fontSize: 10, fontWeight: "800", letterSpacing: 1.3, marginBottom: 4 },
  actionMenuTitle: { fontSize: 19, fontWeight: "800" },
  actionRow: { minHeight: 68, flexDirection: "row", alignItems: "center", paddingVertical: 12, gap: 14 },
  actionIcon: { width: 48, height: 48, borderRadius: 16, alignItems: "center", justifyContent: "center" },
  actionTitle: { fontSize: 15, fontWeight: "800", marginBottom: 4 },
  actionSubtitle: { fontSize: 12 },
});
