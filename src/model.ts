export interface WorkItem {
  id: string;
  title: string;
  project: string;
  dueDate: string;
  completed: boolean;
  reminderList: string;
  reminderCalendarIdentifier: string;
  linkedToReminder: boolean;
  lastSyncedCompleted?: boolean;
  lastSyncedTitle?: string;
  lastSyncedDueDate?: string;
  lastSyncedAt?: string;
  syncStatus?: "ok" | "missing" | "error";
  filePath: string;
}

export interface Reminder {
  worktraceId: string;
  title: string;
  completed: boolean;
  dueDate: string;
  listName: string;
  calendarIdentifier: string;
  lastModifiedAt: string;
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
  selectedReminderCalendarIdentifier: string;
  selectedReminderListName: string;
  selectedReminderSourceName: string;
  bridgeExecutable: string;
  syncIntervalMinutes: number;
}

export const DEFAULT_SETTINGS: WorkTraceSettings = {
  tasksFolder: "WorkTrace/Tasks",
  selectedReminderCalendarIdentifier: "",
  selectedReminderListName: "",
  selectedReminderSourceName: "",
  bridgeExecutable: "",
  syncIntervalMinutes: 5,
};

export interface CompletionSyncDecision {
  action: "none" | "to-obsidian" | "to-reminders" | "conflict";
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
  return `# ${title}\n\n## Progress log\n\n- ${createdAt} — Created\n\n## Outcome\n\n`;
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
  return `${markdown.slice(0, insertAt)}\n\n${listItem}\n${markdown.slice(insertAt).replace(/^\s*/, "")}`;
}

export function formatLocalTimestamp(date = new Date()): string {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}
