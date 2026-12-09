import type { WorkItem } from "./model";

export interface TaskLinkSuggestion {
  id: string;
  title: string;
  status: string;
  filePath: string;
  parentTitle?: string;
  blockId?: string;
}

export interface TaskMention {
  start: number;
  query: string;
}

export interface TaskReference {
  path: string;
  blockId?: string;
  alias: string;
}

export function extractTaskReferences(text: string): TaskReference[] {
  const references: TaskReference[] = [];
  for (const match of text.matchAll(/\[\[([^\]\n]+)\]\]/g)) {
    const [target, alias] = (match[1] ?? "").split("|", 2);
    if (!target) continue;
    const separator = target.indexOf("#");
    const path = (separator < 0 ? target : target.slice(0, separator)).trim();
    const heading = separator < 0 ? "" : target.slice(separator + 1).trim();
    if (!path) continue;
    references.push({
      path,
      ...(heading.startsWith("^") ? { blockId: heading.slice(1) } : {}),
      alias: (alias ?? path.split("/").pop() ?? path).trim(),
    });
  }
  return references;
}

export function findTaskMention(line: string, cursor: number): TaskMention | null {
  const beforeCursor = line.slice(0, cursor);
  const match = beforeCursor.match(/(?:^|\s)@([^\n]*)$/);
  if (!match) return null;
  const query = match[1] ?? "";
  return { start: cursor - query.length - 1, query };
}

export function formatTaskLink(suggestion: TaskLinkSuggestion): string {
  const target = suggestion.blockId
    ? `${suggestion.filePath.replace(/\.md$/, "")}#^${suggestion.blockId}`
    : suggestion.filePath.replace(/\.md$/, "");
  const alias = (suggestion.parentTitle
    ? `${suggestion.parentTitle} / ${suggestion.title}`
    : suggestion.title).replace(/[|\r\n]/g, " ");
  return `[[${target}|${alias}]]`;
}

export function formatDailyTaskEntry(suggestion: TaskLinkSuggestion): string {
  return formatDailyTaskEntryInSection(suggestion, "focus");
}

export function formatDailyTaskEntryInSection(
  suggestion: TaskLinkSuggestion,
  section: "focus" | "follow-up",
): string {
  return `- ${formatTaskLink(suggestion)} <!-- worktrace-task:${suggestion.id}:${section} -->`;
}

export function collectTasksWithStatus(
  items: WorkItem[],
  status: "in-progress" | "waiting",
): TaskLinkSuggestion[] {
  return items.flatMap((parent) => [
    ...(parent.status === status
      ? [{
          id: parent.id,
          title: parent.title,
          status: status === "waiting" ? "Waiting" : "In progress",
          filePath: parent.filePath,
        }]
      : []),
    ...parent.subtasks.flatMap((subtask) =>
      subtask.status === status
        ? [{
            id: subtask.id,
            title: subtask.title,
            status: status === "waiting" ? "Waiting" : "In progress",
            filePath: parent.filePath,
            parentTitle: parent.title,
            blockId: `worktrace-subtask-${subtask.id}`,
          }]
        : []
    ),
  ]);
}
