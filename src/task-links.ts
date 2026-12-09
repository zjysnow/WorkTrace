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
  return `- ${formatTaskLink(suggestion)} <!-- worktrace-task:${suggestion.id} -->`;
}

export function collectInProgressTasks(items: WorkItem[]): TaskLinkSuggestion[] {
  return items.flatMap((parent) => [
    ...(parent.status === "in-progress"
      ? [{
          id: parent.id,
          title: parent.title,
          status: "In progress",
          filePath: parent.filePath,
        }]
      : []),
    ...parent.subtasks.flatMap((subtask) =>
      subtask.status === "in-progress"
        ? [{
            id: subtask.id,
            title: subtask.title,
            status: "In progress",
            filePath: parent.filePath,
            parentTitle: parent.title,
            blockId: `worktrace-subtask-${subtask.id}`,
          }]
        : []
    ),
  ]);
}
