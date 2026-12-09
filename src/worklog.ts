import { taskUrgencyIcon, type StatusHistoryEntry, type TaskUrgency, type WorkItem } from "./model";

export interface IsoWeek {
  key: string;
  start: string;
  end: string;
}

export interface ManagedDocumentEntry {
  id: string;
  section: string;
  label: string;
  urgency?: TaskUrgency;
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

export function listManagedEntries(markdown: string): ManagedDocumentEntry[] {
  const entries: ManagedDocumentEntry[] = [];
  let section = "Document";
  for (const line of markdown.split(/\r?\n/)) {
    const heading = line.match(/^#{1,6}\s+(.+?)\s*$/);
    if (heading) section = heading[1];
    const marker = line.match(/<!-- worktrace-entry:([a-f0-9-]+) -->/i);
    if (!marker) continue;
    const rawLabel = line
      .replace(marker[0], "")
      .replace(/^[-*]\s+/, "")
      .trim();
    const trailingIcon = rawLabel.match(/(🔴|🟠|🔵)\s*$/u)?.[1];
    const legacyIcon = rawLabel.match(/(?:^| — )(🔴|🟠|🔵)\s+(?:高|中|低)紧急度\s+— /u)?.[1];
    const urgency = urgencyForIcon(trailingIcon ?? legacyIcon ?? "");
    entries.push({
      id: marker[1],
      section,
      label: stripManagedUrgency(rawLabel),
      ...(urgency ? { urgency } : {}),
    });
  }
  return entries;
}

export function setManagedEntryUrgency(
  markdown: string,
  entryId: string,
  urgency: TaskUrgency,
): string {
  const lines = markdown.split(/\r?\n/);
  const marker = `<!-- worktrace-entry:${entryId} -->`;
  let section = "Document";
  for (let index = 0; index < lines.length; index += 1) {
    const heading = lines[index].match(/^#{1,6}\s+(.+?)\s*$/);
    if (heading) section = heading[1];
    const markerIndex = lines[index].indexOf(marker);
    if (markerIndex < 0) continue;
    if (section !== "临时工作与协作") return markdown;
    const entryLine = lines[index].slice(0, markerIndex);
    const bullet = entryLine.match(/^(\s*[-*]\s+)/)?.[1];
    if (!bullet) return markdown;
    const label = entryLine.replace(/^(\s*[-*]\s+)/, "");
    lines[index] = `${bullet}${stripManagedUrgency(label)} ${taskUrgencyIcon(urgency)} ${marker}${lines[index].slice(markerIndex + marker.length)}`;
    return lines.join("\n");
  }
  return markdown;
}

export function removeManagedEntry(markdown: string, entryId: string): string {
  const lines = markdown.split(/\r?\n/);
  const marker = `<!-- worktrace-entry:${entryId} -->`;
  const start = lines.findIndex((line) => line.includes(marker));
  if (start < 0) return markdown;
  let end = start + 1;
  while (end < lines.length && /^ {2,}\S/.test(lines[end])) end += 1;
  lines.splice(start, end - start);
  const compact = lines.join("\n").replace(/\n{3,}/g, "\n\n");
  return markdown.endsWith("\n") && !compact.endsWith("\n") ? `${compact}\n` : compact;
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

export function isAfterNineLocal(date: Date): boolean {
  return date.getHours() >= 9;
}

export function shouldSendDailyLogReminder(now: Date, time: string, lastSentDate: string): boolean {
  const date = localDateKey(now);
  const weekday = now.getDay();
  if (weekday === 0 || weekday === 6 || date === lastSentDate || !/^\d{2}:\d{2}$/.test(time)) return false;
  const [hour, minute] = time.split(":").map(Number);
  if (hour > 23 || minute > 59) return false;
  return now.getHours() > hour || (now.getHours() === hour && now.getMinutes() >= minute);
}

export function buildDailyNote(date: Date): string {
  const dateKey = localDateKey(date);
  const week = getIsoWeek(date);
  const weekday = new Intl.DateTimeFormat(undefined, { weekday: "long" }).format(date);
  return `---\ntype: worktrace-daily\ndate: ${dateKey}\nweek: ${week.key}\n---\n\n# ${dateKey} ${weekday}\n\n\`\`\`worktrace-daily-actions\n\`\`\`\n\n## 今日重点\n\n## 工作记录\n\n## 临时工作与协作\n\n## 待跟进\n\n`;
}

export function buildWeeklyReport(week: IsoWeek, previousWeekSummary: string): string {
  return `---\ntype: worktrace-weekly-report\nweek: ${week.key}\nweekStart: ${week.start}\nweekEnd: ${week.end}\n---\n\n# 周报｜${week.key}（${week.start} – ${week.end}）\n\n\`\`\`worktrace-weekly-actions\n\`\`\`\n\n## 上周工作内容总结\n\n<!-- worktrace-weekly-summary:start -->\n${previousWeekSummary || "上周没有可汇总的日记或任务记录。"}\n<!-- worktrace-weekly-summary:end -->\n\n## 本周计划\n\n### 优先目标\n\n1. \n2. \n3. \n\n### 计划任务\n\n<!-- worktrace-weekly-tasks:start -->\n<!-- worktrace-weekly-tasks:end -->\n\n### 其他计划 / 跟进\n\n<!-- worktrace-weekly-plan:start -->\n<!-- worktrace-weekly-plan:end -->\n\n### 需要支持 / 风险\n\n\n`;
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

export function replaceWeeklySummary(markdown: string, summary: string): string {
  const startMarker = "<!-- worktrace-weekly-summary:start -->";
  const endMarker = "<!-- worktrace-weekly-summary:end -->";
  const replacement = `${startMarker}\n${summary || "上周没有可汇总的日记或任务记录。"}\n${endMarker}`;
  const start = markdown.indexOf(startMarker);
  const end = markdown.indexOf(endMarker, start + startMarker.length);
  if (start >= 0 && end >= 0) {
    return `${markdown.slice(0, start)}${replacement}${markdown.slice(end + endMarker.length)}`;
  }

  const summaryHeading = /^## 上周工作内容总结\s*$/m.exec(markdown);
  const planHeading = /^## 本周计划\s*$/m.exec(markdown);
  if (!summaryHeading || summaryHeading.index === undefined) {
    return `${markdown.trimEnd()}\n\n## 上周工作内容总结\n\n${replacement}\n`;
  }
  const contentStart = summaryHeading.index + summaryHeading[0].length;
  const endIndex = planHeading && planHeading.index > contentStart ? planHeading.index : markdown.length;
  return `${markdown.slice(0, contentStart)}\n\n${replacement}\n\n${markdown.slice(endIndex).replace(/^\s*/, "")}`;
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
  const previousStart = addDays(week.start, -7);
  const previousEnd = addDays(week.start, -1);
  const completed = items.filter((item) =>
    (historyById.get(item.id) ?? []).some((event) =>
      event.status === "completed" &&
      event.changedAt.slice(0, 10) >= previousStart &&
      event.changedAt.slice(0, 10) <= previousEnd
    )
  );
  const progressed = items.filter((item) =>
    (historyById.get(item.id) ?? []).some((event) =>
      (event.status === "in-progress" || event.status === "waiting") &&
      event.changedAt.slice(0, 10) >= previousStart &&
      event.changedAt.slice(0, 10) <= previousEnd
    )
  );
  const lines: string[] = [];
  if (completed.length > 0) {
    lines.push("### 上周完成的任务");
    lines.push(...completed.map((item) => `- ${summaryTaskLink(item)}`));
  }
  if (progressed.length > 0) {
    lines.push("### 上周推进中的任务");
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
  if (notes.length > 0) {
    lines.push("### 每日工作记录");
    lines.push(...notes.map((line) => `- ${line}`));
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
  const nextHeading = /^#{1,6}\s+/m.exec(remainder);
  const section = nextHeading ? remainder.slice(0, nextHeading.index) : remainder;
  return section
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^[-*]\s+\S/.test(line))
    .map((line) => line.replace(/^[-*]\s+/, ""));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
