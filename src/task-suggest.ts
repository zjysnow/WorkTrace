import {
  type App,
  EditorSuggest,
  type Editor,
  type EditorPosition,
  type EditorSuggestContext,
  type EditorSuggestTriggerInfo,
  type TFile,
} from "obsidian";
import { findTaskMention, formatTaskLink } from "./task-links";
import type { TaskLinkSuggestion } from "./task-links";

export class WorkTraceTaskSuggest extends EditorSuggest<TaskLinkSuggestion> {
  constructor(
    app: App,
    private readonly getWeeksFolder: () => string,
    private readonly loadTasks: () => Promise<TaskLinkSuggestion[]>,
  ) {
    super(app);
    this.limit = 30;
  }

  onTrigger(
    cursor: EditorPosition,
    editor: Editor,
    file: TFile | null,
  ): EditorSuggestTriggerInfo | null {
    if (!file) return null;
    const prefix = `${this.getWeeksFolder()}/`;
    if (!file.path.startsWith(prefix)) return null;
    const relativePath = file.path.slice(prefix.length);
    if (!/^\d{4}-W\d{2}\/\d{4}-\d{2}-\d{2}\.md$/.test(relativePath)) return null;

    const mention = findTaskMention(editor.getLine(cursor.line), cursor.ch);
    if (!mention) return null;
    return {
      start: { line: cursor.line, ch: mention.start },
      end: cursor,
      query: mention.query,
    };
  }

  async getSuggestions(context: EditorSuggestContext): Promise<TaskLinkSuggestion[]> {
    const query = context.query.trim().toLocaleLowerCase();
    const tasks = await this.loadTasks();
    if (!query) return tasks.slice(0, this.limit);
    return tasks.filter((task) =>
      `${task.parentTitle ?? ""} ${task.title}`.toLocaleLowerCase().includes(query)
    ).slice(0, this.limit);
  }

  renderSuggestion(value: TaskLinkSuggestion, element: HTMLElement): void {
    const label = value.parentTitle
      ? `${value.parentTitle} / ${value.title}`
      : value.title;
    element.createEl("div", { text: label });
    element.createEl("small", { text: value.status });
  }

  selectSuggestion(value: TaskLinkSuggestion): void {
    const context = this.context;
    if (!context) return;
    context.editor.replaceRange(formatTaskLink(value), context.start, context.end);
  }
}
