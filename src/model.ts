export interface WorkItem {
  id: string;
  taskKind: TaskKind;
  parentTaskId?: string;
  subtasks: WorkSubtask[];
  title: string;
  project: string;
  dueDate: string;
  completedAt?: string;
  urgency: TaskUrgency;
  completed: boolean;
  status: WorkItemStatus;
  statusHistory: StatusHistoryEntry[];
  reminderList: string;
  reminderCalendarIdentifier: string;
  linkedToReminder: boolean;
  lastSyncedCompleted?: boolean;
  lastSyncedTitle?: string;
  lastSyncedDueDate?: string;
  lastSyncedAt?: string;
  syncStatus?: "ok" | "missing" | "error";
  archived?: boolean;
  filePath: string;
}

export interface WorkSubtask {
  id: string;
  title: string;
  urgency: TaskUrgency;
  status: WorkItemStatus;
  completed: boolean;
  details: string;
  statusHistory: StatusHistoryEntry[];
}

export type WorkItemStatus = "planned" | "in-progress" | "waiting" | "completed";
export type TaskKind = "long-term" | "temporary";
export type TaskUrgency = "high" | "medium" | "low";

export function normalizeTaskStatus(kind: TaskKind, status: WorkItemStatus): WorkItemStatus {
  return kind === "temporary" && status === "planned" ? "in-progress" : status;
}

export function taskKindFolderName(kind: TaskKind): string {
  return kind === "temporary" ? "限期任务" : "长期任务";
}

export function taskArchiveFolderPath(tasksFolder: string, kind: TaskKind): string {
  const root = tasksFolder.replace(/\/+$/, "");
  return `${root ? `${root}/` : ""}已完成/${taskKindFolderName(kind)}`;
}

export function legacyTaskArchiveFolderPath(tasksFolder: string, kind: TaskKind): string {
  const root = tasksFolder.replace(/\/+$/, "");
  return `${root ? `${root}/` : ""}.archive/tasks/${taskKindFolderName(kind)}`;
}

export function isArchivedTaskPath(filePath: string, tasksFolder: string): boolean {
  return (["long-term", "temporary"] as const).some((kind) => [
    taskArchiveFolderPath(tasksFolder, kind),
    legacyTaskArchiveFolderPath(tasksFolder, kind),
  ].some((folder) => filePath.startsWith(`${folder}/`)));
}

export function temporaryTaskDueDateMissing(kind: TaskKind, dueDate: string): boolean {
  return kind === "temporary" && dueDate.trim().length === 0;
}

export function taskCanCreateReminder(kind: TaskKind, dueDate: string): boolean {
  return !temporaryTaskDueDateMissing(kind, dueDate);
}

export function isTaskUrgency(value: string): value is TaskUrgency {
  return value === "high" || value === "medium" || value === "low";
}

export function taskUrgencyValue(value: unknown): TaskUrgency {
  return typeof value === "string" && isTaskUrgency(value) ? value : "medium";
}

export function taskUrgencyLabel(urgency: TaskUrgency): string {
  return {
    high: "高紧急度",
    medium: "中紧急度",
    low: "低紧急度",
  }[urgency];
}

export function taskUrgencyIcon(urgency: TaskUrgency): string {
  return {
    high: "🔴",
    medium: "🟠",
    low: "🔵",
  }[urgency];
}

export interface StatusHistoryEntry {
  status: WorkItemStatus;
  changedAt: string;
}

export function latestCompletionTimestamp(statusHistory: readonly StatusHistoryEntry[]): string {
  let latestTimestamp = "";
  let latestTime = Number.NEGATIVE_INFINITY;
  for (const entry of statusHistory) {
    if (entry.status !== "completed") continue;
    const time = Date.parse(entry.changedAt);
    if (Number.isNaN(time) || time < latestTime) continue;
    latestTimestamp = entry.changedAt;
    latestTime = time;
  }
  return latestTimestamp;
}

export function isWorkItemStatus(value: string): value is WorkItemStatus {
  return value === "planned" || value === "in-progress" || value === "waiting" || value === "completed";
}

export function taskStatusIcon(status: WorkItemStatus): string {
  return {
    planned: "📌",
    "in-progress": "🔄",
    waiting: "⏳",
    completed: "✅",
  }[status];
}

export interface Reminder {
  worktraceId: string;
  title: string;
  completed: boolean;
  dueDate: string;
  listName: string;
  calendarIdentifier: string;
  lastModifiedAt: string;
  completionDate?: string | null;
}

export interface ReminderList {
  identifier: string;
  title: string;
  sourceTitle: string;
}

export interface BridgeRequest {
  action: "list" | "lists" | "upsert";
  worktraceId?: string;
  title?: string;
  calendarIdentifier?: string;
  dueDate?: string;
  completed?: boolean;
}

export interface BridgeResponse {
  reminders?: Reminder[];
  lists?: ReminderList[];
  reminder?: Reminder;
  error?: string;
}

export interface WorkTraceSettings {
  tasksFolder: string;
  weeksFolder: string;
  projectNames: string[];
  selectedReminderCalendarIdentifier: string;
  selectedReminderListName: string;
  selectedReminderSourceName: string;
  bridgeExecutable: string;
  syncIntervalMinutes: number;
  calendarNoteCreationTime: string;
  dailyLogReminderEnabled: boolean;
  dailyLogReminderTime: string;
  useSystemNotifications: boolean;
  lastDailyReminderDate: string;
  weeklySummaryRefreshDay: number;
  weeklySummaryRefreshTime: string;
  lastWeeklySummaryRefreshWeek: string;
}

export const DEFAULT_SETTINGS: WorkTraceSettings = {
  tasksFolder: "Tasks",
  weeksFolder: "Weeks",
  projectNames: [],
  selectedReminderCalendarIdentifier: "",
  selectedReminderListName: "",
  selectedReminderSourceName: "",
  bridgeExecutable: "",
  syncIntervalMinutes: 5,
  calendarNoteCreationTime: "09:00",
  dailyLogReminderEnabled: true,
  dailyLogReminderTime: "17:00",
  useSystemNotifications: false,
  lastDailyReminderDate: "",
  weeklySummaryRefreshDay: 5,
  weeklySummaryRefreshTime: "17:00",
  lastWeeklySummaryRefreshWeek: "",
};

export interface CompletionSyncDecision {
  action: "none" | "to-obsidian" | "to-reminders" | "conflict";
}

export function normalizeProjectNames(names: string[]): string[] {
  const seen = new Set<string>();
  return names.flatMap((name) => {
    const trimmed = name.trim();
    const key = trimmed.toLocaleLowerCase();
    if (!trimmed || seen.has(key)) return [];
    seen.add(key);
    return [trimmed];
  });
}

export function decideCompletionSync(
  localCompleted: boolean,
  remoteCompleted: boolean,
  lastSyncedCompleted: boolean | undefined,
): CompletionSyncDecision {
  if (lastSyncedCompleted === undefined) {
    return { action: "to-obsidian" };
  }

  const localChanged = localCompleted !== lastSyncedCompleted;
  const remoteChanged = remoteCompleted !== lastSyncedCompleted;

  if (localChanged && remoteChanged && localCompleted !== remoteCompleted) {
    return { action: "conflict" };
  }
  if (localChanged && !remoteChanged) {
    return { action: "to-reminders" };
  }
  if (remoteChanged && !localChanged) {
    return { action: "to-obsidian" };
  }
  return { action: "none" };
}

export function getTaskMarkdown(title: string, createdAt: string): string {
  return `# ${title}\n\n\`\`\`worktrace-task-actions\n\`\`\`\n\n## Subtasks\n\n<!-- worktrace-subtasks:start -->\n<!-- worktrace-subtasks:end -->\n\n## Progress log\n\n- ${createdAt} — Created\n\n## Outcome\n\n`;
}

export function appendProgressEntry(markdown: string, entry: string): string {
  const heading = "## Progress log";
  const listItem = entry
    .split(/\r?\n/)
    .map((line, index) => (index === 0 ? `- ${line}` : `  ${line}`))
    .join("\n");
  const headingIndex = markdown.indexOf(heading);
  if (headingIndex < 0) {
    return `${markdown.trimEnd()}\n\n${heading}\n\n${listItem}\n`;
  }

  const insertAt = headingIndex + heading.length;
  const remainder = markdown.slice(insertAt);
  const nextHeading = /^#{1,6}\s+/m.exec(remainder);
  const existingSection = nextHeading ? remainder.slice(0, nextHeading.index) : remainder;
  const followingSection = nextHeading ? remainder.slice(nextHeading.index) : "";
  const normalizedEntries = normalizeProgressLogEntries(existingSection);
  const entries = [listItem, normalizedEntries].filter(Boolean).join("\n");
  return `${markdown.slice(0, insertAt)}\n\n${entries}${followingSection ? `\n\n${followingSection.replace(/^\s*/, "")}` : "\n"}`;
}

export function listProgressEntries(markdown: string): string[] {
  const heading = /^## Progress log\s*$/m.exec(markdown);
  if (!heading || heading.index === undefined) return [];
  const start = heading.index + heading[0].length;
  const remainder = markdown.slice(start);
  const nextHeading = /^#{1,6}\s+/m.exec(remainder);
  const section = normalizeProgressLogEntries(nextHeading ? remainder.slice(0, nextHeading.index) : remainder);
  const entries: string[] = [];
  let current: string[] | undefined;
  const appendCurrent = (): void => {
    if (!current) return;
    const entry = current.join("\n")
      .replace(/<!--\s*worktrace-daily-entry:[\s\S]*?-->/g, "")
      .replace(/[ \t]+$/gm, "")
      .trim();
    if (entry) entries.push(entry);
    current = undefined;
  };
  for (const line of section.split(/\r?\n/)) {
    const entry = line.match(/^-\s+(.*)$/);
    if (entry) {
      appendCurrent();
      current = [entry[1]];
    } else if (current && /^ {2,}\S/.test(line)) {
      current.push(line.replace(/^ {2}/, ""));
    }
  }
  appendCurrent();
  return entries;
}

export function subtaskProgressEntries(entries: string[], subtaskTitle: string): string[] {
  const sourcePrefix = `子任务「${subtaskTitle}」：`;
  const legacyPrefix = `${subtaskTitle}: `;
  return entries.filter((entry) => {
    const delimiter = entry.indexOf(" — ");
    if (delimiter < 0) return false;
    const update = entry.slice(delimiter + 3);
    return update.startsWith(sourcePrefix) || update.startsWith(legacyPrefix);
  });
}

function normalizeProgressLogEntries(section: string): string {
  const normalized: string[] = [];
  let paragraph: string[] = [];
  let hasEntry = false;
  const flushParagraph = (): void => {
    if (paragraph.length === 0) return;
    normalized.push(`- ${paragraph[0]}`);
    normalized.push(...paragraph.slice(1).map((line) => `  ${line}`));
    paragraph = [];
    hasEntry = true;
  };

  for (const rawLine of section.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    const listItem = line.match(/^[-*+]\s+(.*)$/);
    if (listItem) {
      flushParagraph();
      normalized.push(`- ${listItem[1]}`);
      hasEntry = true;
    } else if (!line.trim()) {
      flushParagraph();
    } else if (hasEntry && /^ {2,}\S/.test(line)) {
      flushParagraph();
      normalized.push(`  ${line.replace(/^ {2}/, "")}`);
    } else {
      paragraph.push(line.trim());
      hasEntry = false;
    }
  }
  flushParagraph();
  return normalized.join("\n").trim();
}

export function formatLocalDate(date = new Date()): string {
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(date);
}
