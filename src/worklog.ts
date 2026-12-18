import {
  appendProgressEntry,
  isWorkItemStatus,
  taskKindIcon,
  taskKindLabel,
  taskStatusIcon,
  taskUrgencyIcon,
  type StatusHistoryEntry,
  type TaskUrgency,
  type WorkItem,
  type WorkItemStatus,
} from "./model";

export interface IsoWeek {
  key: string;
  start: string;
  end: string;
}

export interface ManagedDocumentEntry {
  id: string;
  section: string;
  label: string;
  title?: string;
  content?: string;
  time?: string;
  urgency?: TaskUrgency;
  temporaryTaskId?: string;
  status?: WorkItemStatus;
}

export interface EditableManagedEntry extends ManagedDocumentEntry {
  title: string;
  content: string;
  text: string;
}

function urgencyForIcon(icon: string): TaskUrgency | undefined {
  if (icon === "🔴") return "high";
  if (icon === "🟠") return "medium";
  if (icon === "🔵") return "low";
  return undefined;
}

function stripManagedUrgency(label: string): string {
  return label
    .replace(/\s+(?:🔴|🟠|🔵)\s*$/u, "")
    .replace(/ — (?:🔴|🟠|🔵)\s+(?:高|中|低)紧急度\s+— /gu, " — ")
    .trimEnd();
}

function stripLegacyUrgencyLabel(label: string): string {
  return label
    .replace(/^(?:🔴|🟠|🔵)\s+(?:高|中|低)紧急度\s+—\s*/u, "")
    .replace(/ — (?:🔴|🟠|🔵)\s+(?:高|中|低)紧急度\s+— /gu, " — ");
}

function stripManagedStatus(label: string): string {
  return stripManagedIndicators(label);
}

function stripManagedIndicators(label: string): string {
  let cleaned = label.trimEnd();
  const indicator = /\s+(?:📌|🔄|⏳|✅|🔴|🟠|🔵|●)\s*$/u;
  while (indicator.test(cleaned)) cleaned = cleaned.replace(indicator, "").trimEnd();
  return cleaned;
}

function managedUrgencyIcon(label: string): string | undefined {
  const suffix = label.match(/(?:\s+(?:📌|🔄|⏳|✅|🔴|🟠|🔵|●))+$/u)?.[0] ?? "";
  return suffix.match(/(?:🔴|🟠|🔵)/gu)?.at(-1);
}

function managedStatusValue(line: string): WorkItemStatus | undefined {
  const value = line.match(/<!-- worktrace-temp-status:([^ >]+) -->/i)?.[1];
  return value && isWorkItemStatus(value) ? value : undefined;
}

function normalizeManagedTemporaryTaskLine(
  line: string,
  taskId: string,
  status: WorkItemStatus,
  urgency?: TaskUrgency,
): string {
  const markerIndex = line.indexOf("<!-- worktrace-entry:");
  if (markerIndex < 0) return line;
  const prefix = line.slice(0, markerIndex);
  const bullet = prefix.match(/^(\s*[-*]\s+)/)?.[1] ?? "- ";
  const remainder = prefix.slice(bullet.length);
  const timestamp = remainder.match(/^(\d{1,2}:\d{2}\s+—\s+)/)?.[1] ?? "";
  const title = stripManagedIndicators(
    stripLegacyUrgencyLabel(remainder.slice(timestamp.length)),
  );
  const comments = [...line.matchAll(/<!--.*?-->/g)].map((match) => match[0]);
  const entryMarker = comments.find((comment) => /worktrace-entry:/.test(comment));
  if (!entryMarker) return line;
  const statusMarker = `<!-- worktrace-temp-status:${status} -->`;
  const taskMarker = `<!-- worktrace-temp-task:${taskId} -->`;
  const carryMarker = comments.find((comment) => /worktrace-temp-carry:/.test(comment));
  const suffix = [
    entryMarker,
    taskMarker,
    statusMarker,
    ...(carryMarker ? [carryMarker] : []),
  ].join(" ");
  return `${bullet}${timestamp}${title} ${taskStatusIcon(status)}${urgency ? ` ${taskUrgencyIcon(urgency)}` : ""} ${suffix}`;
}

export function stripManagedEntryAnchors(markdown: string): string {
  return markdown.replace(
    /\s*<span class="worktrace-entry-anchor" id="worktrace-entry-anchor-[^"]+"><\/span>/g,
    "",
  );
}

export function listManagedEntries(markdown: string): ManagedDocumentEntry[] {
  const entries: ManagedDocumentEntry[] = [];
  let section = "Document";
  for (const line of markdown.split(/\r?\n/)) {
    const heading = line.match(/^#{1,6}\s+(.+?)\s*$/);
    if (heading) section = heading[1];
    const marker = line.match(/<!-- worktrace-entry:([a-f0-9-]+) -->/i);
    if (!marker) continue;
    const rawLabel = line
      .replace(/<!--.*?-->/g, "")
      .replace(/<span class="worktrace-entry-anchor" id="worktrace-entry-anchor-[^"]+"><\/span>/g, "")
      .replace(/^[-*]\s+/, "")
      .trim();
    const trailingIcon = managedUrgencyIcon(rawLabel);
    const legacyIcon = rawLabel.match(/(?:^| — )(🔴|🟠|🔵)\s+(?:高|中|低)紧急度\s+— /u)?.[1];
    const urgency = urgencyForIcon(trailingIcon ?? legacyIcon ?? "");
    const temporaryTaskId = line.match(/<!-- worktrace-temp-task:([a-f0-9-]+) -->/i)?.[1] ??
      (section === "临时工作与协作" ? marker[1] : undefined);
    const rawStatus = line.match(/<!-- worktrace-temp-status:([^ >]+) -->/i)?.[1];
    const status = rawStatus && isWorkItemStatus(rawStatus)
      ? rawStatus
      : temporaryTaskId
      ? "planned"
      : undefined;
    entries.push({
      id: marker[1],
      section,
      label: stripManagedStatus(stripManagedUrgency(rawLabel)),
      ...(urgency ? { urgency } : {}),
      ...(temporaryTaskId ? { temporaryTaskId, status } : {}),
    });
  }
  return entries;
}

export function getManagedEntry(markdown: string, entryId: string): EditableManagedEntry | undefined {
  const lines = markdown.split(/\r?\n/);
  const marker = `<!-- worktrace-entry:${entryId} -->`;
  let section = "Document";
  for (let index = 0; index < lines.length; index += 1) {
    const heading = lines[index].match(/^#{1,6}\s+(.+?)\s*$/);
    if (heading) section = heading[1];
    if (!lines[index].includes(marker)) continue;
    const entry = listManagedEntries(markdown).find((candidate) => candidate.id === entryId);
    if (!entry) return undefined;
    const prefix = lines[index].slice(0, lines[index].indexOf(marker));
    const bullet = prefix.replace(/^(\s*[-*]\s+)/, "");
    const title = stripManagedIndicators(
      stripLegacyUrgencyLabel(
        bullet.trimEnd().replace(/^\d{1,2}:\d{2}\s+—\s+/, ""),
      ),
    ).trim();
    const content = collectManagedContinuation(lines, index).join("\n").trim();
    return {
      ...entry,
      section,
      title,
      content,
      text: content ? `${title}\n${content}` : title,
    };
  }
  return undefined;
}

function collectManagedContinuation(lines: string[], start: number): string[] {
  const continuation: string[] = [];
  for (let index = start + 1; index < lines.length && /^ {2,}\S/.test(lines[index]); index += 1) {
    continuation.push(lines[index].replace(/^ {2}/, ""));
  }
  return continuation;
}

export function replaceManagedEntryContent(markdown: string, entryId: string, content: string): string {
  const lines = markdown.split(/\r?\n/);
  const marker = `<!-- worktrace-entry:${entryId} -->`;
  const start = lines.findIndex((line) => line.includes(marker));
  if (start < 0) return markdown;
  const end = start + 1 + collectManagedContinuation(lines, start).length;
  const replacement = content.trim()
    ? content.trim().split(/\r?\n/).map((line) => `  ${line}`)
    : [];
  lines.splice(start + 1, end - start - 1, ...replacement);
  return lines.join("\n");
}

export function normalizeTemporaryTaskEntry(
  markdown: string,
  entryId: string,
  title: string,
  status: WorkItemStatus,
  urgency?: TaskUrgency,
): string {
  const lines = markdown.split(/\r?\n/);
  const marker = `<!-- worktrace-entry:${entryId} -->`;
  const index = lines.findIndex((line) => line.includes(marker));
  if (index < 0) return markdown;
  const oldLine = lines[index];
  const markerIndex = oldLine.indexOf(marker);
  const prefix = oldLine.slice(0, markerIndex);
  const bullet = prefix.match(/^(\s*[-*]\s+)/)?.[1] ?? "- ";
  const timestamp = prefix.match(/^(\s*[-*]\s+)(\d{1,2}:\d{2}\s+—\s+)/)?.[2] ?? "";
  const comments = [...oldLine.matchAll(/<!--.*?-->/g)].map((match) => match[0]);
  const taskId = oldLine.match(/<!-- worktrace-temp-task:([a-f0-9-]+) -->/i)?.[1];
  const carryMarker = comments.find((comment) => /worktrace-temp-carry:/.test(comment));
  const metadata = [
    marker,
    taskId ? `<!-- worktrace-temp-task:${taskId} -->` : "",
    `<!-- worktrace-temp-status:${status} -->`,
    ...(carryMarker ? [carryMarker] : []),
  ].filter(Boolean);
  const normalizedTitle = stripManagedIndicators(
    title.replace(/ — (?:🔴|🟠|🔵)\s+(?:高|中|低)紧急度\s+— /gu, " — "),
  );
  const statusIcon = taskStatusIcon(status);
  const urgencyIcon = urgency ? ` ${taskUrgencyIcon(urgency)}` : "";
  lines[index] = `${bullet}${timestamp}${normalizedTitle} ${statusIcon}${urgencyIcon} ${metadata.join(" ")}`;
  return lines.join("\n");
}

export function formatDailyWorkEntry(
  title: string,
  content: string,
  timestamp: string,
  entryId: string,
  options: {
    temporary?: boolean;
    status?: WorkItemStatus;
    urgency?: TaskUrgency;
  } = {},
): string {
  const marker = `<!-- worktrace-entry:${entryId} -->`;
  const statusIcon = options.status ? ` ${taskStatusIcon(options.status)}` : "";
  const urgencyIcon = options.urgency ? ` ${taskUrgencyIcon(options.urgency)}` : "";
  const taskMetadata = options.temporary && options.status
    ? ` <!-- worktrace-temp-task:${entryId} --> <!-- worktrace-temp-status:${options.status} -->`
    : "";
  const contentLines = content.trim() ? content.trim().split(/\r?\n/) : [];
  return `- ${timestamp} — ${title}${statusIcon}${urgencyIcon} ${marker}${taskMetadata}${contentLines.map((line) => `\n  ${line}`).join("")}`;
}

export function ensureTemporaryTaskIndicators(markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  let section = "Document";
  for (let index = 0; index < lines.length; index += 1) {
    const heading = lines[index].match(/^#{1,6}\s+(.+?)\s*$/);
    if (heading) section = heading[1];
    const entryMarker = lines[index].match(/<!-- worktrace-entry:([a-f0-9-]+) -->/i);
    if (!entryMarker) continue;

    const existingTaskId = lines[index].match(/<!-- worktrace-temp-task:([a-f0-9-]+) -->/i)?.[1];
    const isTemporarySectionEntry = section === "临时工作与协作";
    if (!existingTaskId && !isTemporarySectionEntry) continue;

    const statusValue = lines[index].match(/<!-- worktrace-temp-status:([^ >]+) -->/i)?.[1];
    const status = statusValue && isWorkItemStatus(statusValue)
      ? statusValue
      : isTemporarySectionEntry
      ? "planned"
      : undefined;
    if (!status) continue;

    const taskId = existingTaskId ?? entryMarker[1];
    const urgency = managedUrgencyIcon(lines[index].slice(0, lines[index].indexOf(entryMarker[0])).trimEnd());
    lines[index] = normalizeManagedTemporaryTaskLine(
      lines[index],
      taskId,
      status,
      urgencyForIcon(urgency ?? ""),
    );
  }
  return lines.join("\n");
}

export function setManagedEntryUrgency(
  markdown: string,
  entryId: string,
  urgency: TaskUrgency,
): string {
  const lines = markdown.split(/\r?\n/);
  const marker = `<!-- worktrace-entry:${entryId} -->`;
  let section = "Document";
  let taskId: string | undefined;
  let targetIndex = -1;
  for (let index = 0; index < lines.length; index += 1) {
    const heading = lines[index].match(/^#{1,6}\s+(.+?)\s*$/);
    if (heading) section = heading[1];
    const markerIndex = lines[index].indexOf(marker);
    if (markerIndex < 0) continue;
    taskId = lines[index].match(/<!-- worktrace-temp-task:([a-f0-9-]+) -->/i)?.[1] ??
      (section === "临时工作与协作" ? entryId : undefined);
    targetIndex = index;
    break;
  }
  if (!taskId) return markdown;

  const taskMarker = `<!-- worktrace-temp-task:${taskId} -->`;
  for (let index = 0; index < lines.length; index += 1) {
    if (index !== targetIndex && !lines[index].includes(taskMarker)) continue;
    const status = managedStatusValue(lines[index]) ?? "planned";
    lines[index] = normalizeManagedTemporaryTaskLine(lines[index], taskId, status, urgency);
  }
  return lines.join("\n");
}

export function setManagedEntryStatus(
  markdown: string,
  entryId: string,
  status: WorkItemStatus,
): string {
  const lines = markdown.split(/\r?\n/);
  const entryMarker = `<!-- worktrace-entry:${entryId} -->`;
  let section = "Document";
  let taskId: string | undefined;
  let targetIndex = -1;
  for (let index = 0; index < lines.length; index += 1) {
    const heading = lines[index].match(/^#{1,6}\s+(.+?)\s*$/);
    if (heading) section = heading[1];
    if (!lines[index].includes(entryMarker)) continue;
    taskId = lines[index].match(/<!-- worktrace-temp-task:([a-f0-9-]+) -->/i)?.[1] ??
      (section === "临时工作与协作" ? entryId : undefined);
    targetIndex = index;
    break;
  }
  if (!taskId) return markdown;

  const taskMarker = `<!-- worktrace-temp-task:${taskId} -->`;
  for (let index = 0; index < lines.length; index += 1) {
    if (index !== targetIndex && !lines[index].includes(taskMarker)) continue;
    const prefix = lines[index].slice(0, lines[index].indexOf("<!-- worktrace-entry:")).trimEnd();
    const urgency = urgencyForIcon(managedUrgencyIcon(prefix) ?? "");
    lines[index] = normalizeManagedTemporaryTaskLine(lines[index], taskId, status, urgency);
  }
  return lines.join("\n");
}

export function removeManagedEntry(markdown: string, entryId: string): string {
  const lines = markdown.split(/\r?\n/);
  const marker = `<!-- worktrace-entry:${entryId} -->`;
  const start = lines.findIndex((line) => line.includes(marker));
  if (start < 0) return markdown;
  let section = "Document";
  for (let index = 0; index <= start; index += 1) {
    const heading = lines[index].match(/^#{1,6}\s+(.+?)\s*$/);
    if (heading) section = heading[1];
  }
  const temporaryTaskId = lines[start].match(/<!-- worktrace-temp-task:([a-f0-9-]+) -->/i)?.[1] ??
    (section === "临时工作与协作" ? entryId : undefined);
  if (temporaryTaskId) {
    const taskMarker = `<!-- worktrace-temp-task:${temporaryTaskId} -->`;
    const retained: string[] = [];
    for (let index = 0; index < lines.length;) {
      if (!lines[index].includes(marker) && !lines[index].includes(taskMarker)) {
        retained.push(lines[index]);
        index += 1;
        continue;
      }
      index += 1;
      while (index < lines.length && /^ {2,}\S/.test(lines[index])) index += 1;
    }
    const tombstone = `<!-- worktrace-temp-task-removed:${temporaryTaskId} -->`;
    if (!retained.some((line) => line.includes(tombstone))) retained.push(tombstone);
    const compact = retained.join("\n").replace(/\n{3,}/g, "\n\n");
    return markdown.endsWith("\n") && !compact.endsWith("\n") ? `${compact}\n` : compact;
  }
  let end = start + 1;
  while (end < lines.length && /^ {2,}\S/.test(lines[end])) end += 1;
  lines.splice(start, end - start);
  const compact = lines.join("\n").replace(/\n{3,}/g, "\n\n");
  return markdown.endsWith("\n") && !compact.endsWith("\n") ? `${compact}\n` : compact;
}

export function upsertDailyWorkProgress(markdown: string, entryId: string, text: string): string {
  const marker = `<!-- worktrace-daily-entry:${entryId} -->`;
  const entryLines = text.trim().split(/\r?\n/);
  const entry = `${entryLines[0]} ${marker}${entryLines.slice(1).map((line) => `\n  ${line}`).join("")}`;
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex((line) => line.includes(marker));
  if (start < 0) return appendProgressEntry(markdown, entry);
  const end = start + 1 + collectManagedContinuation(lines, start).length;
  lines.splice(start, end - start, `- ${entryLines[0]} ${marker}`, ...entryLines.slice(1).map((line) => `  ${line}`));
  return lines.join("\n");
}

export function removeDailyWorkProgress(markdown: string, entryId: string): string {
  const lines = markdown.split(/\r?\n/);
  const marker = `<!-- worktrace-daily-entry:${entryId} -->`;
  const start = lines.findIndex((line) => line.includes(marker));
  if (start < 0) return markdown;
  const end = start + 1 + collectManagedContinuation(lines, start).length;
  lines.splice(start, end - start);
  const compact = lines.join("\n").replace(/\n{3,}/g, "\n\n");
  return markdown.endsWith("\n") && !compact.endsWith("\n") ? `${compact}\n` : compact;
}

export function removedTemporaryTaskIds(markdown: string): Set<string> {
  return new Set(
    [...markdown.matchAll(/<!-- worktrace-temp-task-removed:([a-f0-9-]+) -->/gi)]
      .map((match) => match[1]),
  );
}

export function temporaryTaskSection(status: WorkItemStatus): string | undefined {
  return status === "in-progress" || status === "waiting"
    ? "## 临时工作与协作"
    : undefined;
}

export function temporaryWorkCarryForward(
  previousMarkdown: string,
  currentMarkdown: string,
): ManagedDocumentEntry[] {
  const currentTaskIds = new Set(
    listManagedEntries(currentMarkdown)
      .flatMap((entry) => entry.temporaryTaskId ? [entry.temporaryTaskId] : []),
  );
  const removedIds = new Set([
    ...removedTemporaryTaskIds(previousMarkdown),
    ...removedTemporaryTaskIds(currentMarkdown),
  ]);
  const candidates = new Map<string, ManagedDocumentEntry>();
  for (const entry of listManagedEntries(previousMarkdown)) {
    if (
      !entry.temporaryTaskId ||
      !entry.status ||
      !temporaryTaskSection(entry.status) ||
      currentTaskIds.has(entry.temporaryTaskId) ||
      removedIds.has(entry.temporaryTaskId)
    ) continue;
    const details = getManagedEntry(previousMarkdown, entry.id);
    candidates.set(entry.temporaryTaskId, {
      ...entry,
      title: details?.title,
      content: details?.content,
    });
  }
  return [...candidates.values()];
}

export function localDateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function taskFileName(title: string, id: string): string {
  const slug = title
    .normalize("NFKC")
    .trim()
    .replace(/[<>:"/\\|?*#^\[\]]/g, " ")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "")
    .slice(0, 80);
  return `${slug || "task"}-${id.slice(0, 8)}.md`;
}

export function subtaskBlockId(id: string): string {
  return `worktrace-subtask-${id}`;
}

export function replaceManagedBlock(
  markdown: string,
  heading: string,
  startMarker: string,
  endMarker: string,
  content: string,
): string {
  const start = markdown.indexOf(startMarker);
  const end = markdown.indexOf(endMarker, start + startMarker.length);
  const block = `${startMarker}\n${content}\n${endMarker}`;
  if (start >= 0 && end >= 0) {
    return `${markdown.slice(0, start)}${block}${markdown.slice(end + endMarker.length)}`;
  }
  return appendSectionEntry(markdown, heading, block);
}

export function addDays(dateKey: string, count: number): string {
  const [year, month, day] = dateKey.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + count));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

export function getIsoWeek(date: Date): IsoWeek {
  const dateKey = localDateKey(date);
  const weekday = new Date(`${dateKey}T12:00:00`).getDay() || 7;
  const start = addDays(dateKey, 1 - weekday);
  const thursday = addDays(start, 3);
  const isoYear = Number(thursday.slice(0, 4));
  const jan4 = `${isoYear}-01-04`;
  const jan4Weekday = new Date(`${jan4}T12:00:00`).getDay() || 7;
  const firstMonday = addDays(jan4, 1 - jan4Weekday);
  const weekNumber = Math.floor(
    (Date.parse(`${start}T00:00:00Z`) - Date.parse(`${firstMonday}T00:00:00Z`)) / 604_800_000,
  ) + 1;
  const end = addDays(start, 6);
  return { key: `${isoYear}-W${String(weekNumber).padStart(2, "0")}`, start, end };
}

export function shouldCreateCalendarNotes(now: Date, time: string): boolean {
  if (!/^\d{2}:\d{2}$/.test(time)) return false;
  const [hour, minute] = time.split(":").map(Number);
  if (hour > 23 || minute > 59) return false;
  return now.getHours() > hour || (now.getHours() === hour && now.getMinutes() >= minute);
}

export function shouldSendDailyLogReminder(now: Date, time: string, lastSentDate: string): boolean {
  const date = localDateKey(now);
  const weekday = now.getDay();
  if (weekday === 0 || weekday === 6 || date === lastSentDate || !/^\d{2}:\d{2}$/.test(time)) return false;
  const [hour, minute] = time.split(":").map(Number);
  if (hour > 23 || minute > 59) return false;
  return now.getHours() > hour || (now.getHours() === hour && now.getMinutes() >= minute);
}

export function shouldRefreshWeeklySummary(
  now: Date,
  weekday: number,
  time: string,
  lastRefreshWeek: string,
): boolean {
  if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6 || !/^\d{2}:\d{2}$/.test(time)) return false;
  const [hour, minute] = time.split(":").map(Number);
  if (hour > 23 || minute > 59) return false;
  const week = getIsoWeek(now);
  if (week.key === lastRefreshWeek) return false;
  const scheduledDate = new Date(`${addDays(week.start, (weekday + 6) % 7)}T${time}:00`);
  return now.getTime() >= scheduledDate.getTime();
}

export function buildDailyNote(date: Date): string {
  const dateKey = localDateKey(date);
  const week = getIsoWeek(date);
  const weekday = new Intl.DateTimeFormat(undefined, { weekday: "long" }).format(date);
  return `---\ntype: worktrace-daily\ndate: ${dateKey}\nweek: ${week.key}\n---\n\n# ${dateKey} ${weekday}\n\n\`\`\`worktrace-daily-actions\n\`\`\`\n\n## 工作记录\n\n## 待跟进\n\n`;
}

export function buildWeeklyReport(week: IsoWeek, weeklySummary: string): string {
  return `---\ntype: worktrace-weekly-report\nweek: ${week.key}\nweekStart: ${week.start}\nweekEnd: ${week.end}\n---\n\n# 周报｜${week.key}（${week.start} – ${week.end}）\n\n\`\`\`worktrace-weekly-actions\n\`\`\`\n\n## 本周计划\n\n### 优先目标\n\n1. \n2. \n3. \n\n### 计划任务\n\n<!-- worktrace-weekly-tasks:start -->\n<!-- worktrace-weekly-tasks:end -->\n\n### 其他计划 / 跟进\n\n<!-- worktrace-weekly-plan:start -->\n<!-- worktrace-weekly-plan:end -->\n\n### 需要支持 / 风险\n\n\n## 本周总结\n\n  <!-- worktrace-weekly-summary:start -->\n${weeklySummary || "本周暂无工作记录或任务进展。"}\n<!-- worktrace-weekly-summary:end -->\n\n`;
}

export function ensureActionCodeBlock(markdown: string, processor: string): string {
  const block = `\`\`\`${processor}\n\`\`\``;
  if (markdown.includes(`\`\`\`${processor}`)) return markdown;
  const title = /^# .+$/m.exec(markdown);
  if (!title || title.index === undefined) return `${block}\n\n${markdown}`;
  const insertAt = title.index + title[0].length;
  return `${markdown.slice(0, insertAt)}\n\n${block}${markdown.slice(insertAt)}`;
}

export function localizeDailyHeadings(markdown: string): string {
  return markdown
    .replace(/^## Today's focus\s*$/gm, "## 今日重点")
    .replace(/^## Work log\s*$/gm, "## 工作记录")
    .replace(/^## Unplanned work \/ collaboration\s*$/gm, "## 临时工作与协作")
    .replace(/^## Follow-up\s*$/gm, "## 待跟进");
}

export function normalizeDailySections(markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  const prefix: string[] = [];
  const sections: Array<{ heading: string; lines: string[] }> = [];
  let current: { heading: string; lines: string[] } | undefined;
  for (const line of lines) {
    const heading = line.match(/^##\s+(.+?)\s*$/);
    if (heading) {
      current = { heading: heading[1], lines: [] };
      sections.push(current);
    } else if (current) {
      current.lines.push(line);
    } else {
      prefix.push(line);
    }
  }

  const workHeadings = new Set(["今日重点", "工作记录", "临时工作与协作"]);
  const followUpHeadings = new Set(["待跟进"]);
  const workContent: string[] = [];
  const followUpContent: string[] = [];
  const otherSections: string[] = [];
  let insertedWork = false;
  let insertedFollowUp = false;

  for (const section of sections) {
    const content = section.lines.join("\n").trim();
    if (workHeadings.has(section.heading)) {
      if (!insertedWork) {
        otherSections.push("## 工作记录");
        insertedWork = true;
      }
      if (section.heading === "临时工作与协作") {
        const routed = splitLegacyTemporaryEntries(content);
        if (routed.work) workContent.push(routed.work);
        if (routed.waiting) {
          if (!insertedFollowUp) {
            otherSections.push("## 待跟进");
            insertedFollowUp = true;
          }
          followUpContent.push(routed.waiting);
        }
      } else if (content) {
        workContent.push(content);
      }
    } else if (followUpHeadings.has(section.heading)) {
      if (!insertedFollowUp) {
        otherSections.push("## 待跟进");
        insertedFollowUp = true;
      }
      if (content) followUpContent.push(content);
    } else {
      otherSections.push(`## ${section.heading}${content ? `\n\n${content}` : ""}`);
    }
  }

  if (!insertedWork) otherSections.unshift("## 工作记录");
  if (!insertedFollowUp) {
    const workIndex = otherSections.findIndex((section) => section === "## 工作记录");
    otherSections.splice(workIndex + 1, 0, "## 待跟进");
  }

  const normalized = otherSections.map((section) => {
    if (section === "## 工作记录") {
      const content = workContent.join("\n\n");
      return `## 工作记录${content ? `\n\n${content}` : ""}`;
    }
    if (section === "## 待跟进") {
      const content = followUpContent.join("\n\n");
      return `## 待跟进${content ? `\n\n${content}` : ""}`;
    }
    return section;
  });
  const leading = prefix.join("\n").replace(/\s+$/, "");
  return `${leading ? `${leading}\n\n` : ""}${normalized.join("\n\n")}\n`;
}

function splitLegacyTemporaryEntries(content: string): { work: string; waiting: string } {
  const lines = content.split(/\r?\n/);
  const work: string[] = [];
  const waiting: string[] = [];
  let entry: string[] = [];
  const flush = (): void => {
    if (entry.length === 0) return;
    const destination = entry.some((line) => /<!-- worktrace-temp-status:waiting -->/i.test(line))
      ? waiting
      : work;
    destination.push(...entry);
    entry = [];
  };
  for (const line of lines) {
    if (/^[-*]\s+/.test(line)) flush();
    if (!line.trim() && entry.length === 0) continue;
    entry.push(line);
  }
  flush();
  return {
    work: work.join("\n").trim(),
    waiting: waiting.join("\n").trim(),
  };
}

export function appendDailyWorkItem(markdown: string, item: WorkItem): string {
  const marker = `<!-- worktrace-daily-task:${item.id}:work -->`;
  if (markdown.includes(marker)) return markdown;
  const normalized = normalizeDailySections(markdown);
  return appendSectionEntry(normalized, "## 工作记录", formatDailyWorkItemEntry(item));
}

export function upgradeDailyWorkTable(markdown: string, items: WorkItem[]): string {
  const itemById = new Map(items.map((item) => [item.id, item]));
  const lines = markdown.split(/\r?\n/);
  const upgraded: string[] = [];
  let inWorkSection = false;
  let inWorkTable = false;
  let skipLegacyContinuation = false;
  let changed = false;
  for (const line of lines) {
    const heading = line.match(/^##\s+(.+?)\s*$/);
    if (heading) {
      inWorkSection = heading[1] === "工作记录";
      inWorkTable = false;
      skipLegacyContinuation = false;
    }
    if (inWorkSection && /^\|\s*ID\s*\|\s*任务名称\s*\|\s*类型\s*\|\s*记录进展\s*\|$/.test(line.trim())) {
      inWorkTable = true;
      changed = true;
      continue;
    }
    if (inWorkSection && skipLegacyContinuation) {
      if (!line.trim() || /^ {2,}\S/.test(line)) {
        changed = true;
        continue;
      }
      skipLegacyContinuation = false;
    }
    if (inWorkTable && /^\|\s*:?-{2,}/.test(line.trim())) continue;
    if (inWorkTable && line.trim().startsWith("|")) {
      const taskId = line.match(/<!-- worktrace-daily-task:([a-f0-9-]+):work -->/i)?.[1];
      const item = taskId ? itemById.get(taskId) : undefined;
      if (item) {
        upgraded.push(formatDailyWorkItemEntry(item));
      } else {
        const cells = splitMarkdownTableRow(line).map((cell) => cell.trim());
        const title = (cells[1] ?? cells[0] ?? "")
          .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
          .replace(/<!--.*?-->/g, "")
          .replace(/<[^>]*>/g, "")
          .trim();
        if (title) upgraded.push(`- ${title}`);
      }
      changed = true;
      continue;
    }
    const legacyTaskId =
      line.match(/<!-- worktrace-task:([a-f0-9-]+):focus -->/i)?.[1] ??
      line.match(/<!-- worktrace-temp-task:([a-f0-9-]+) -->/i)?.[1];
    if (inWorkSection && legacyTaskId) {
      const item = itemById.get(legacyTaskId);
      if (item) {
        const marker = `<!-- worktrace-daily-task:${item.id}:work -->`;
        if (!upgraded.some((existing) => existing.includes(marker))) {
          upgraded.push(formatDailyWorkItemEntry(item));
        }
        skipLegacyContinuation = true;
        changed = true;
        continue;
      }
    }
    if (inWorkTable && !line.trim()) continue;
    inWorkTable = false;
    upgraded.push(line);
  }
  return changed ? upgraded.join("\n").replace(/\n{3,}/g, "\n\n") : markdown;
}

function formatDailyWorkItemEntry(item: WorkItem): string {
  const target = item.parentTaskId
    ? `${item.filePath.replace(/\.md$/, "")}#^${subtaskBlockId(item.id)}`
    : item.filePath.replace(/\.md$/, "");
  const kind = item.taskKind;
  const kindLabel = taskKindLabel(kind);
  const kindIcon = taskKindIcon(kind);
  const marker = `<!-- worktrace-daily-task:${item.id}:work -->`;
  const subtasks = item.subtasks.map((subtask) => {
    const subtaskTarget = `${item.filePath.replace(/\.md$/, "")}#^${subtaskBlockId(subtask.id)}`;
    const subtaskMarker = `<!-- worktrace-daily-task:${subtask.id}:work -->`;
    const status = {
      planned: "待安排",
      "in-progress": "进行中",
      waiting: "等待中",
      completed: "已完成",
    }[subtask.status];
    return `> - [[${subtaskTarget}|${subtask.title}]]（${status}） ${subtaskMarker}`;
  });
  const addSubtaskButton = `<button class="worktrace-daily-add-subtask" data-task-id="${item.id}">添加子任务</button>`;
  const subtaskSection = `> #### 子任务 (${subtasks.length}) ${addSubtaskButton}${subtasks.length > 0 ? `\n${subtasks.join("\n")}\n>` : ""}`;
  const logSection = [
    `> #### 任务日志 <button class="worktrace-daily-progress" data-task-id="${item.id}">记录进展</button>`,
    `> ![[${item.filePath.replace(/\.md$/, "")}#Progress log]]`,
  ].join("\n");
  const content = [subtaskSection, logSection].filter(Boolean).join("\n");
  return `> [!worktrace-task]- [[${target}|${item.title}]] <span class="worktrace-task-kind-icon" data-task-kind="${kind}" title="${kindLabel}" aria-label="${kindLabel}">${kindIcon}</span> ${marker}\n${content}`;
}

export function rebuildDailyWorkEntries(
  markdown: string,
  items: WorkItem[],
  activeParentIds: Set<string>,
): string {
  const itemById = new Map(items.map((item) => [item.id, item]));
  const parentById = new Map(items.filter((item) => !item.parentTaskId).map((item) => [item.id, item]));
  const lines = markdown.split(/\r?\n/);
  const sectionStart = lines.findIndex((line) => line.trim() === "## 工作记录");
  if (sectionStart < 0) return markdown;

  const preserved: string[] = [];
  const retainedParentIds = new Set(activeParentIds);
  for (let index = sectionStart + 1; index < lines.length;) {
    const line = lines[index];
    if (/^##\s+/.test(line)) {
      preserved.push(...lines.slice(index));
      break;
    }

    const markerId =
      line.match(/<!-- worktrace-daily-task:([a-f0-9-]+):work -->/i)?.[1] ??
      line.match(/<!-- worktrace-task:([a-f0-9-]+):focus -->/i)?.[1] ??
      line.match(/<!-- worktrace-task:([a-f0-9-]+) -->/i)?.[1] ??
      line.match(/<!-- worktrace-temp-task:([a-f0-9-]+) -->/i)?.[1];
    const item = markerId ? itemById.get(markerId) : undefined;
    if (!item || !markerId) {
      preserved.push(line);
      index += 1;
      continue;
    }

    const parentId = item.parentTaskId ?? item.id;
    retainedParentIds.add(parentId);
    if (!item.parentTaskId && /^>\s*\[!(?:worktrace-task|info)\]-\s/.test(line)) {
      index += 1;
      while (
        index < lines.length &&
        !/^##\s+/.test(lines[index]) &&
        !/^>\s*\[!(?:worktrace-task|info)\]-\s/.test(lines[index])
      ) {
        index += 1;
      }
      continue;
    }
    if (/^###\s+/.test(line)) {
      index += 1;
      while (index < lines.length && !/^#{1,3}\s+/.test(lines[index])) index += 1;
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      index += 1;
      while (
        index < lines.length &&
        (!lines[index].trim() || /^ {2,}\S/.test(lines[index]))
      ) {
        index += 1;
      }
      continue;
    }
    preserved.push(line);
    index += 1;
  }

  let rebuilt = [
    ...lines.slice(0, sectionStart + 1),
    ...preserved,
  ].join("\n");
  for (const parentId of retainedParentIds) {
    const parent = parentById.get(parentId);
    if (parent) rebuilt = appendDailyWorkItem(rebuilt, parent);
  }
  return rebuilt;
}

export function appendDailyFollowUp(markdown: string, item: WorkItem, changedAt: string): string {
  const date = localDateKey(new Date(changedAt));
  const marker = `<!-- worktrace-daily-task:${item.id}:waiting:${date} -->`;
  const target = item.parentTaskId
    ? `${item.filePath.replace(/\.md$/, "")}#^${subtaskBlockId(item.id)}`
    : item.filePath.replace(/\.md$/, "");
  const row = `- ${formatLocalStatusDate(changedAt)} — [[${target}|${item.title}]]（${item.taskKind === "temporary" ? "短期" : "长期"}任务）${marker}`;
  return appendUniqueSectionEntry(normalizeDailySections(markdown), "## 待跟进", row, marker);
}

export function taskShouldAppearInDailyWork(item: WorkItem, dateKey: string): boolean {
  if (item.status !== "in-progress") return false;
  const firstStatus = item.statusHistory[0];
  if (!firstStatus) return true;
  const createdDate = statusDateKey(firstStatus.changedAt);
  if (createdDate < dateKey) return true;
  if (item.taskKind === "temporary" && createdDate === dateKey) return true;
  return item.statusHistory.some((event, index) =>
    index > 0 &&
    event.status === "in-progress" &&
    statusDateKey(event.changedAt) === dateKey
  );
}

export function taskWaitingTransitionsOnDate(item: WorkItem, dateKey: string): StatusHistoryEntry[] {
  return item.statusHistory.filter((event, index) =>
    index > 0 &&
    event.status === "waiting" &&
    statusDateKey(event.changedAt) === dateKey
  );
}

function statusDateKey(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : localDateKey(date);
}

export function replaceWeeklySummary(markdown: string, summary: string): string {
  const startMarker = "<!-- worktrace-weekly-summary:start -->";
  const endMarker = "<!-- worktrace-weekly-summary:end -->";
  const replacement = `${startMarker}\n${summary || "本周暂无工作记录或任务进展。"}\n${endMarker}`;
  const start = markdown.indexOf(startMarker);
  const end = markdown.indexOf(endMarker, start + startMarker.length);
  if (start >= 0 && end >= 0) {
    return `${markdown.slice(0, start)}${replacement}${markdown.slice(end + endMarker.length)}`
      .replace(/^## 上周工作内容总结\s*$/m, "## 本周总结");
  }

  const summaryHeading = /^## (?:上周工作内容总结|本周总结)\s*$/m.exec(markdown);
  const planHeading = /^## 本周计划\s*$/m.exec(markdown);
  if (!summaryHeading || summaryHeading.index === undefined) {
    return `${markdown.trimEnd()}\n\n## 本周总结\n\n${replacement}\n`;
  }
  const contentStart = summaryHeading.index + summaryHeading[0].length;
  const endIndex = planHeading && planHeading.index > contentStart ? planHeading.index : markdown.length;
  return `${markdown.slice(0, summaryHeading.index)}## 本周总结\n\n${replacement}\n\n${markdown.slice(endIndex).replace(/^\s*/, "")}`;
}

export function appendSectionEntry(markdown: string, heading: string, entry: string): string {
  const headingPattern = new RegExp(`^${escapeRegExp(heading)}\\s*$`, "m");
  const match = headingPattern.exec(markdown);
  if (!match || match.index === undefined) {
    return `${markdown.trimEnd()}\n\n${heading}\n\n${entry}\n`;
  }
  const contentStart = match.index + match[0].length;
  const nextHeading = /^#{1,6}\s+/m.exec(markdown.slice(contentStart));
  const insertAt = nextHeading?.index === undefined
    ? markdown.length
    : contentStart + nextHeading.index;
  const prefix = markdown.slice(0, insertAt).replace(/\s*$/, "");
  const suffix = markdown.slice(insertAt).replace(/^\s*/, "");
  return `${prefix}\n\n${entry}\n\n${suffix}`;
}

export function appendUniqueSectionEntry(
  markdown: string,
  heading: string,
  entry: string,
  marker: string,
): string {
  return markdown.includes(marker) ? markdown : appendSectionEntry(markdown, heading, entry);
}

export function summarizePreviousWeek(
  week: IsoWeek,
  dailyEntries: string[],
  items: WorkItem[],
  historyById: Map<string, StatusHistoryEntry[]>,
): string {
  const previousWeek = getIsoWeek(new Date(`${addDays(week.start, -7)}T12:00:00`));
  return summarizeWeek(previousWeek, dailyEntries, items, historyById, "上周");
}

export function summarizeWeek(
  week: IsoWeek,
  dailyEntries: string[],
  items: WorkItem[],
  historyById: Map<string, StatusHistoryEntry[]>,
  periodLabel = "本周",
): string {
  const completed = items.filter((item) =>
    (historyById.get(item.id) ?? []).some((event) =>
      event.status === "completed" &&
      event.changedAt.slice(0, 10) >= week.start &&
      event.changedAt.slice(0, 10) <= week.end
    )
  );
  const completedIds = new Set(completed.map((item) => item.id));
  const progressed = items.filter((item) =>
    !completedIds.has(item.id) &&
    (historyById.get(item.id) ?? []).some((event) =>
      (event.status === "in-progress" || event.status === "waiting") &&
      event.changedAt.slice(0, 10) >= week.start &&
      event.changedAt.slice(0, 10) <= week.end
    )
  );
  const lines: string[] = [];
  if (completed.length > 0) {
    lines.push(`### ${periodLabel}完成的任务`);
    lines.push(...completed.map((item) => `- ${summaryTaskLink(item)}`));
  }
  if (progressed.length > 0) {
    lines.push(`### ${periodLabel}推进中的任务`);
    lines.push(...progressed.map((item) =>
      `- ${summaryTaskLink(item)}（${item.status}）`
    ));
  }
  const notes = dailyEntries.flatMap((markdown) => [
    ...extractSectionEntries(markdown, "## 工作记录"),
    ...extractSectionEntries(markdown, "## 临时工作与协作"),
    ...extractSectionEntries(markdown, "## Work log"),
    ...extractSectionEntries(markdown, "## Unplanned work / collaboration"),
  ]);
  const uniqueNotes = [...new Set(notes.map((note) => note.trim()).filter(Boolean))];
  if (uniqueNotes.length > 0) {
    lines.push(`### ${periodLabel}工作记录`);
    lines.push(...uniqueNotes.map((line) => `- ${line}`));
  }
  return lines.join("\n");
}

function summaryTaskLink(item: WorkItem): string {
  const file = item.filePath.replace(/\.md$/, "");
  const target = item.parentTaskId
    ? `${file}#^${subtaskBlockId(item.id)}`
    : file;
  return `[[${target}|${item.title}]]`;
}

export function extractSectionEntries(markdown: string, heading: string): string[] {
  const headingMatch = new RegExp(`^${escapeRegExp(heading)}\\s*$`, "m").exec(markdown);
  if (!headingMatch || headingMatch.index === undefined) return [];
  const contentStart = headingMatch.index + headingMatch[0].length;
  const remainder = markdown.slice(contentStart);
  const nextHeading = /^##\s+/m.exec(remainder);
  const section = nextHeading ? remainder.slice(0, nextHeading.index) : remainder;
  return section.split(/\r?\n/).flatMap((line) => {
    const trimmed = line.trim();
    if (/^>\s*\[!worktrace-task\]-\s+\S/.test(trimmed) && /<!-- worktrace-daily-task:[a-f0-9-]+:work -->/i.test(trimmed)) {
      return [trimmed
        .replace(/^>\s*\[!worktrace-task\]-\s+/, "")
        .replace(/<button\b[^>]*>.*?<\/button>/gi, "")
        .replace(
          /\s*<span class="worktrace-task-kind-icon"[^>]*data-task-kind="(long-term|temporary)"[^>]*>.*?<\/span>/gi,
          (_match, kind: string) => `（${taskKindLabel(kind === "temporary" ? "temporary" : "long-term")}）`,
        )
        .replace(/<!--.*?-->/g, "")
        .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
        .trim()];
    }
    if (/^(?:>\s*)?[-*]\s+\S/.test(trimmed)) {
      return [trimmed
        .replace(/^>\s*/, "")
        .replace(/^[-*]\s+/, "")
        .replace(/<button\b[^>]*>.*?<\/button>/gi, "")
        .replace(/<!--.*?-->/g, "")
        .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
        .trim()];
    }
    if (!trimmed.startsWith("|") || /^\|\s*:?-{2,}/.test(trimmed)) return [];
    const cells = splitMarkdownTableRow(trimmed)
      .map((cell) => cell.trim());
    if (cells.length < 3 || cells[0] === "ID") return [];
    return [cells.slice(0, 3).join(" — ").replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")];
  });
}

function formatLocalStatusDate(value: string): string {
  const date = new Date(value);
  return `${localDateKey(date)} ${new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  }).format(date)}`;
}

function splitMarkdownTableRow(row: string): string[] {
  const cells: string[] = [];
  let start = 1;
  let inWikiLink = false;
  for (let index = 1; index < row.length - 1; index += 1) {
    if (row.startsWith("[[", index)) {
      inWikiLink = true;
      index += 1;
    } else if (row.startsWith("]]", index)) {
      inWikiLink = false;
      index += 1;
    } else if (row[index] === "|" && !inWikiLink) {
      cells.push(row.slice(start, index));
      start = index + 1;
    }
  }
  cells.push(row.slice(start, -1));
  return cells;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
