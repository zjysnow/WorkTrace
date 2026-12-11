import { App, Modal, Notice } from "obsidian";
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
    this.modalEl.addClass("worktrace-subtask-modal");
    contentEl.createEl("h2", { text: this.initial ? "Edit subtask" : "New subtask" });

    const form = contentEl.createDiv({ cls: "worktrace-subtask-form" });
    const titleField = form.createDiv({ cls: "worktrace-subtask-field" });
    titleField.createEl("label", { text: "Title", attr: { for: "worktrace-subtask-title" } });
    const titleInput = titleField.createEl("input", {
      type: "text",
      cls: "worktrace-subtask-title-input",
      attr: { id: "worktrace-subtask-title", placeholder: "Subtask title" },
    });
    titleInput.value = this.title;
    titleInput.addEventListener("input", () => (this.title = titleInput.value));
    titleInput.focus();

    const options = form.createDiv({ cls: "worktrace-subtask-options" });
    const statusField = options.createDiv({ cls: "worktrace-subtask-field" });
    statusField.createEl("label", { text: "Status", attr: { for: "worktrace-subtask-status" } });
    const statusSelect = statusField.createEl("select", {
      cls: "dropdown",
      attr: { id: "worktrace-subtask-status" },
    });
    for (const [value, label] of [
      ["planned", "Planned"],
      ["in-progress", "In progress"],
      ["waiting", "Waiting"],
      ["completed", "Completed"],
    ]) {
      const option = statusSelect.createEl("option", { text: label });
      option.value = value;
    }
    statusSelect.value = this.status;
    statusSelect.addEventListener("change", () => {
      if (isWorkItemStatus(statusSelect.value)) this.status = statusSelect.value;
    });

    const urgencyField = options.createDiv({ cls: "worktrace-subtask-field" });
    urgencyField.createEl("label", { text: "紧急度", attr: { for: "worktrace-subtask-urgency" } });
    const urgencySelect = urgencyField.createEl("select", {
      cls: "dropdown",
      attr: { id: "worktrace-subtask-urgency" },
    });
    for (const [value, label] of [
      ["high", "高"],
      ["medium", "中"],
      ["low", "低"],
    ]) {
      const option = urgencySelect.createEl("option", { text: label });
      option.value = value;
    }
    urgencySelect.value = this.urgency;
    urgencySelect.addEventListener("change", () => {
      if (isTaskUrgency(urgencySelect.value)) this.urgency = urgencySelect.value;
    });

    if (this.initial) {
      const detailsField = form.createDiv({ cls: "worktrace-subtask-field" });
      detailsField.createEl("label", { text: "Progress / details", attr: { for: "worktrace-subtask-details" } });
      const detailsInput = detailsField.createEl("textarea", {
        cls: "worktrace-subtask-details-input",
        attr: {
          id: "worktrace-subtask-details",
          rows: "3",
          placeholder: "Optional context or details",
        },
      });
      detailsInput.value = this.details;
      detailsInput.addEventListener("input", () => (this.details = detailsInput.value));
    }

    const errorEl = form.createDiv({ cls: "worktrace-error" });
    errorEl.hide();
    const actions = form.createDiv({ cls: "worktrace-modal-actions" });
    actions.createEl("button", { text: "Cancel" }).addEventListener("click", () => this.close());
    actions.createEl("button", {
      text: this.initial ? "Save subtask" : "Create subtask",
      cls: "mod-cta",
    }).addEventListener("click", () => {
      const title = this.title.trim();
      if (!title) {
        errorEl.setText("A title is required.");
        errorEl.show();
        return;
      }
      this.onSubmit({
        title,
        status: this.status,
        urgency: this.urgency,
        details: this.initial ? this.details.trim() : "",
      });
      this.close();
    });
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
