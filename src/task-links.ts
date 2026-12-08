export interface TaskLinkSuggestion {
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
