import { ItemView, Notice, WorkspaceLeaf } from "obsidian";
import { taskUrgencyLabel, type WorkItem } from "./model";

export const WORKTRACE_VIEW_TYPE = "worktrace-board";

export interface WorkTraceViewActions {
  refresh(): Promise<WorkItem[]>;
  create(): void;
  toggleCompleted(item: WorkItem): Promise<void>;
  edit(item: WorkItem): Promise<void>;
  addProgress(item: WorkItem): Promise<void>;
  recreateReminder(item: WorkItem): Promise<void>;
  addToToday(item: WorkItem): Promise<void>;
  manageSubtasks(item: WorkItem): void;
}

export class WorkTraceView extends ItemView {
  private items: WorkItem[] = [];

  constructor(
    leaf: WorkspaceLeaf,
    private readonly actions: WorkTraceViewActions,
  ) {
    super(leaf);
  }

  getViewType(): string {
    return WORKTRACE_VIEW_TYPE;
  }

  getDisplayText(): string {
    return "WorkTrace";
  }

  getIcon(): string {
    return "list-checks";
  }

  async onOpen(): Promise<void> {
    await this.refresh();
  }

  async refresh(): Promise<void> {
    try {
      this.items = await this.actions.refresh();
      this.render();
    } catch (error) {
      new Notice(`WorkTrace: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("worktrace-view");
    const header = contentEl.createDiv({ cls: "worktrace-header" });
    header.createEl("h2", { text: "WorkTrace" });
    const create = header.createEl("button", { text: "New item" });
    create.addEventListener("click", () => this.actions.create());
    const refresh = header.createEl("button", { text: "Refresh" });
    refresh.addEventListener("click", () => void this.refresh());

    const openItems = this.items.filter((item) => !item.completed);
    const completedItems = this.items.filter((item) => item.completed);
    contentEl.createEl("h3", { text: `Open (${openItems.length})` });
    if (openItems.length === 0) contentEl.createEl("p", { text: "No open work items.", cls: "worktrace-empty" });
    for (const item of openItems) this.renderItem(contentEl, item);

    contentEl.createEl("h3", { text: `Completed (${completedItems.length})` });
    for (const item of completedItems) this.renderItem(contentEl, item);
  }

  private renderItem(container: HTMLElement, item: WorkItem): void {
    const card = container.createDiv({ cls: "worktrace-item" });
    const title = card.createDiv({ cls: "worktrace-item-title" });
    const checkbox = title.createEl("input", { type: "checkbox" });
    checkbox.checked = item.completed;
    checkbox.setAttribute("aria-label", item.completed ? "Reopen item" : "Complete item");
    checkbox.addEventListener("change", () => this.run(this.actions.toggleCompleted(item)));
    title.createSpan({
      text: "●",
      cls: `worktrace-urgency-icon worktrace-urgency-${item.urgency}`,
      attr: { "aria-label": taskUrgencyLabel(item.urgency) },
      title: taskUrgencyLabel(item.urgency),
    });
    title.createEl("strong", { text: item.title });

    const metadata = card.createDiv({ cls: "worktrace-item-meta" });
    if (item.project) metadata.createSpan({ text: item.project });
    if (item.dueDate) metadata.createSpan({ text: `Due ${item.dueDate}` });
    metadata.createSpan({ text: this.statusLabel(item.status) });
    if (item.syncStatus === "missing") {
      metadata.createSpan({ text: "Reminder missing", cls: "worktrace-warning" });
    } else if (item.syncStatus === "error") {
      metadata.createSpan({ text: "Sync error", cls: "worktrace-warning" });
    } else if (!item.linkedToReminder) {
      metadata.createSpan({ text: "Not synced", cls: "worktrace-muted" });
    }

    const actions = card.createDiv({ cls: "worktrace-item-actions" });
    const edit = actions.createEl("button", { text: "Edit" });
    edit.addEventListener("click", () => this.run(this.actions.edit(item)));
    const progress = actions.createEl("button", { text: "Add progress" });
    progress.addEventListener("click", () => this.run(this.actions.addProgress(item)));
    const addToToday = actions.createEl("button", { text: "Add to today" });
    addToToday.addEventListener("click", () => this.run(this.actions.addToToday(item)));
    const subtasks = actions.createEl("button", { text: "Subtasks" });
    subtasks.addEventListener("click", () => this.actions.manageSubtasks(item));
    if (item.syncStatus === "missing") {
      const recreate = actions.createEl("button", { text: "Recreate reminder" });
      recreate.addEventListener("click", () => this.run(this.actions.recreateReminder(item)));
    }
    const open = actions.createEl("button", { text: "Open note" });
    open.addEventListener("click", () => {
      void this.app.workspace.openLinkText(item.filePath, "", true).catch((error: unknown) => {
        new Notice(`Could not open task note: ${String(error)}`);
      });
    });
  }

  private statusLabel(status: WorkItem["status"]): string {
    return {
      planned: "Planned",
      "in-progress": "In progress",
      waiting: "Waiting",
      completed: "Completed",
    }[status];
  }

  private run(action: Promise<void>): void {
    void action.catch((error: unknown) => {
      new Notice(`WorkTrace: ${error instanceof Error ? error.message : String(error)}`);
    });
  }
}
