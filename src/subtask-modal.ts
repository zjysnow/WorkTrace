import { App, Modal, Notice, Setting } from "obsidian";
import {
  isTaskUrgency,
  isWorkItemStatus,
  taskUrgencyLabel,
  type TaskUrgency,
  type WorkItemStatus,
  type WorkSubtask,
} from "./model";

export interface SubtaskModalActions {
  load(): Promise<WorkSubtask[]>;
  create(): void;
  edit(item: WorkSubtask): void;
  toggle(item: WorkSubtask): Promise<void>;
  addToToday(item: WorkSubtask): Promise<void>;
  open(item: WorkSubtask): Promise<void>;
}

export interface SubtaskInput {
  title: string;
  status: WorkItemStatus;
  urgency: TaskUrgency;
  details: string;
}

export class SubtaskEditModal extends Modal {
  private title: string;
  private status: WorkItemStatus;
  private urgency: TaskUrgency;
  private details: string;

  constructor(
    app: App,
    private readonly initial: WorkSubtask | undefined,
    private readonly onSubmit: (input: SubtaskInput) => void,
  ) {
    super(app);
    this.title = initial?.title ?? "";
    this.status = initial?.status ?? "planned";
    this.urgency = initial?.urgency ?? "medium";
    this.details = initial?.details ?? "";
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.createEl("h2", { text: this.initial ? "Edit subtask" : "New subtask" });

    new Setting(contentEl)
      .setName("Title")
      .addText((text) => {
        text.setPlaceholder("Subtask title").setValue(this.title);
        text.inputEl.focus();
        text.onChange((value) => (this.title = value));
      });

    new Setting(contentEl)
      .setName("Status")
      .addDropdown((dropdown) => {
        dropdown
          .addOption("planned", "Planned")
          .addOption("in-progress", "In progress")
          .addOption("waiting", "Waiting")
          .addOption("completed", "Completed")
          .setValue(this.status)
          .onChange((value) => {
            if (isWorkItemStatus(value)) this.status = value;
          });
      });

    new Setting(contentEl)
      .setName("Urgency")
      .addDropdown((dropdown) => {
        dropdown
          .addOption("high", "高")
          .addOption("medium", "中")
          .addOption("low", "低")
          .setValue(this.urgency)
          .onChange((value) => {
            if (isTaskUrgency(value)) this.urgency = value;
          });
      });

    new Setting(contentEl)
      .setName("Progress / details")
      .addTextArea((textarea) => {
        textarea.setPlaceholder("Add context or progress details");
        textarea.inputEl.rows = 5;
        textarea.setValue(this.details).onChange((value) => (this.details = value));
      });

    new Setting(contentEl).addButton((button) =>
      button
        .setButtonText(this.initial ? "Save subtask" : "Create subtask")
        .setCta()
        .onClick(() => {
          const title = this.title.trim();
          if (!title) {
            contentEl.createEl("p", { text: "A title is required.", cls: "worktrace-error" });
            return;
          }
          this.onSubmit({
            title,
            status: this.status,
            urgency: this.urgency,
            details: this.details.trim(),
          });
          this.close();
        }),
    );
  }
}

export class SubtaskManagerModal extends Modal {
  private listEl!: HTMLElement;

  constructor(
    app: App,
    private readonly parentTitle: string,
    private readonly actions: SubtaskModalActions,
  ) {
    super(app);
  }

  onOpen(): void {
    this.contentEl.createEl("h2", { text: `Subtasks — ${this.parentTitle}` });
    const header = this.contentEl.createDiv({ cls: "worktrace-subtask-header" });
    const create = header.createEl("button", { text: "New subtask" });
    create.addEventListener("click", () => this.actions.create());
    const refresh = header.createEl("button", { text: "Refresh" });
    refresh.addEventListener("click", () => this.run(this.refresh()));
    this.listEl = this.contentEl.createDiv({ cls: "worktrace-subtask-list" });
    this.run(this.refresh());
  }

  async refresh(): Promise<void> {
    const items = await this.actions.load();
    this.listEl.empty();
    if (items.length === 0) {
      this.listEl.createEl("p", { text: "No subtasks yet.", cls: "worktrace-empty" });
      return;
    }

    for (const item of items) {
      const row = this.listEl.createDiv({ cls: "worktrace-subtask-row" });
      const checkbox = row.createEl("input", { type: "checkbox" });
      checkbox.checked = item.completed;
      checkbox.setAttribute("aria-label", item.completed ? "Reopen subtask" : "Complete subtask");
      checkbox.addEventListener("change", () => this.run(this.actions.toggle(item).then(() => this.refresh())));

      const open = row.createEl("button", { text: item.title, cls: "worktrace-dashboard-title" });
      open.addEventListener("click", () => this.run(this.actions.open(item)));
      row.createSpan({ text: this.statusLabel(item.status), cls: "worktrace-item-meta" });
      row.createSpan({
        text: "●",
        cls: `worktrace-urgency-icon worktrace-urgency-${item.urgency}`,
        attr: { "aria-label": taskUrgencyLabel(item.urgency) },
        title: taskUrgencyLabel(item.urgency),
      });
      if (item.details) row.createSpan({ text: item.details, cls: "worktrace-subtask-details" });

      const edit = row.createEl("button", { text: "Edit" });
      edit.addEventListener("click", () => this.actions.edit(item));
      const addToToday = row.createEl("button", { text: "Add to today" });
      addToToday.addEventListener("click", () => this.run(this.actions.addToToday(item)));
    }
  }

  private run(action: Promise<void>): void {
    void action.catch((error: unknown) => {
      new Notice(`WorkTrace: ${error instanceof Error ? error.message : String(error)}`);
    });
  }

  private statusLabel(status: WorkSubtask["status"]): string {
    return {
      planned: "Planned",
      "in-progress": "In progress",
      waiting: "Waiting",
      completed: "Completed",
    }[status];
  }

}
