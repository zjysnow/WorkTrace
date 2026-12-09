import { App, Modal, Notice, Setting } from "obsidian";
import {
  isTaskUrgency,
  isWorkItemStatus,
  type TaskUrgency,
  type WorkItemStatus,
} from "./model";
import { findTaskMention, formatTaskLink } from "./task-links";
import type { TaskLinkSuggestion } from "./task-links";

export interface TaskInput {
  title: string;
  project: string;
  dueDate: string;
  status: WorkItemStatus;
  urgency: TaskUrgency;
}

export class TaskModal extends Modal {
  private title = "";
  private project = "";
  private dueDate = "";
  private status: WorkItemStatus = "planned";
  private urgency: TaskUrgency = "medium";

  constructor(
    app: App,
    private readonly initial: TaskInput | undefined,
    private readonly onSubmit: (input: TaskInput) => void,
    defaultStatus: WorkItemStatus = "planned",
  ) {
    super(app);
    this.title = initial?.title ?? "";
    this.project = initial?.project ?? "";
    this.dueDate = initial?.dueDate ?? "";
    this.status = initial?.status ?? defaultStatus;
    this.urgency = initial?.urgency ?? "medium";
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.createEl("h2", { text: this.initial ? "Edit work item" : "New work item" });

    new Setting(contentEl)
      .setName("Title")
      .addText((text) => {
        text.setPlaceholder("What needs to be done?").setValue(this.title);
        text.inputEl.focus();
        text.onChange((value) => (this.title = value));
      });

    new Setting(contentEl)
      .setName("Project")
      .addText((text) =>
        text.setPlaceholder("Optional project or area").setValue(this.project).onChange((value) => (this.project = value)),
      );

    new Setting(contentEl)
      .setName("Due date")
      .setDesc("Optional. Uses your local date.")
      .addText((text) => {
        text.inputEl.type = "date";
        text.setValue(this.dueDate).onChange((value) => (this.dueDate = value));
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

    new Setting(contentEl).addButton((button) =>
      button
        .setButtonText(this.initial ? "Save changes" : "Create item")
        .setCta()
        .onClick(() => {
          const title = this.title.trim();
          if (!title) {
            this.contentEl.createEl("p", { text: "A title is required.", cls: "worktrace-error" });
            return;
          }
          this.onSubmit({
            title,
            project: this.project.trim(),
            dueDate: this.dueDate,
            status: this.status,
            urgency: this.urgency,
          });
          this.close();
        }),
    );
  }
}

export interface ProgressInput {
  text: string;
}

export class ProgressModal extends Modal {
  private text = "";

  constructor(app: App, private readonly onSubmit: (input: ProgressInput) => void) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.createEl("h2", { text: "Add progress update" });
    new Setting(contentEl)
      .setName("Progress")
      .addTextArea((textarea) => {
        textarea.setPlaceholder("What changed? What was the result or next step?");
        textarea.inputEl.rows = 5;
        textarea.onChange((value) => (this.text = value));
      });
    new Setting(contentEl).addButton((button) =>
      button
        .setButtonText("Add update")
        .setCta()
        .onClick(() => {
          const text = this.text.trim();
          if (!text) {
            this.contentEl.createEl("p", { text: "A progress update is required.", cls: "worktrace-error" });
            return;
          }
          this.onSubmit({ text });
          this.close();
        }),
    );
  }
}

export class TextEntryModal extends Modal {
  private textareaEl!: HTMLTextAreaElement;
  private suggestionsEl!: HTMLElement;
  private suggestionsRequest = 0;
  private urgency: TaskUrgency = "medium";

  constructor(
    app: App,
    private readonly title: string,
    private readonly placeholder: string,
    private readonly submitLabel: string,
    private readonly onSubmit: (text: string, urgency: TaskUrgency) => void,
    private readonly loadTaskSuggestions?: () => Promise<TaskLinkSuggestion[]>,
    private readonly includeUrgency = false,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.createEl("h2", { text: this.title });
    if (this.includeUrgency) {
      new Setting(contentEl)
        .setName("紧急度")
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
    }
    this.textareaEl = contentEl.createEl("textarea", {
      cls: "worktrace-entry-textarea",
      attr: {
        placeholder: `${this.placeholder}（输入 @ 可引用任务）`,
        rows: "7",
        "aria-label": this.title,
      },
    });
    this.textareaEl.addEventListener("input", () => {
      void this.refreshTaskSuggestions().catch((error: unknown) =>
        new Notice(`Could not load task references: ${error instanceof Error ? error.message : String(error)}`),
      );
    });
    this.suggestionsEl = contentEl.createDiv({ cls: "worktrace-entry-suggestions" });
    this.suggestionsEl.hide();

    const actions = contentEl.createDiv({ cls: "worktrace-modal-actions" });
    const submit = actions.createEl("button", { text: this.submitLabel, cls: "mod-cta" });
    submit.addEventListener("click", () => {
      const value = this.textareaEl.value.trim();
      if (!value) {
        new Notice("内容不能为空。");
        return;
      }
      this.onSubmit(value, this.urgency);
      this.close();
    });
    this.textareaEl.focus();
  }

  private async refreshTaskSuggestions(): Promise<void> {
    if (!this.loadTaskSuggestions) return;
    const requestId = ++this.suggestionsRequest;
    const cursor = this.textareaEl.selectionStart;
    const beforeCursor = this.textareaEl.value.slice(0, cursor);
    const lineStart = beforeCursor.lastIndexOf("\n") + 1;
    const mention = findTaskMention(beforeCursor.slice(lineStart), cursor - lineStart);
    if (!mention) {
      this.suggestionsEl.empty();
      this.suggestionsEl.hide();
      return;
    }

    const query = mention.query.trim().toLocaleLowerCase();
    const tasks = await this.loadTaskSuggestions();
    if (requestId !== this.suggestionsRequest) return;
    const suggestions = (query
      ? tasks.filter((task) =>
          `${task.parentTitle ?? ""} ${task.title}`.toLocaleLowerCase().includes(query)
        )
      : tasks).slice(0, 20);
    this.suggestionsEl.empty();
    if (suggestions.length === 0) {
      this.suggestionsEl.hide();
      return;
    }

    this.suggestionsEl.show();
    for (const suggestion of suggestions) {
      const label = suggestion.parentTitle
        ? `${suggestion.parentTitle} / ${suggestion.title}`
        : suggestion.title;
      const option = this.suggestionsEl.createEl("button", { cls: "worktrace-entry-suggestion" });
      option.createSpan({ text: label });
      option.createSpan({ text: suggestion.status, cls: "worktrace-item-meta" });
      option.addEventListener("mousedown", (event) => event.preventDefault());
      option.addEventListener("click", () => {
        const start = lineStart + mention.start;
        const value = this.textareaEl.value;
        const replacement = `${formatTaskLink(suggestion)} `;
        this.textareaEl.value = `${value.slice(0, start)}${replacement}${value.slice(cursor)}`;
        const nextCursor = start + replacement.length;
        this.textareaEl.setSelectionRange(nextCursor, nextCursor);
        this.textareaEl.focus();
        this.suggestionsEl.empty();
        this.suggestionsEl.hide();
      });
    }
  }
}

export interface ManagedDocumentEntry {
  id: string;
  section: string;
  label: string;
  urgency?: TaskUrgency;
}

export class DocumentEntryManagerModal extends Modal {
  private listEl!: HTMLElement;

  constructor(
    app: App,
    private readonly title: string,
    private readonly load: () => Promise<ManagedDocumentEntry[]>,
    private readonly remove: (entry: ManagedDocumentEntry) => Promise<void>,
    private readonly updateUrgency?: (entry: ManagedDocumentEntry, urgency: TaskUrgency) => Promise<void>,
  ) {
    super(app);
  }

  onOpen(): void {
    this.contentEl.createEl("h2", { text: this.title });
    this.listEl = this.contentEl.createDiv({ cls: "worktrace-entry-manager-list" });
    void this.refresh().catch((error: unknown) =>
      new Notice(`Could not load entries: ${error instanceof Error ? error.message : String(error)}`),
    );
  }

  private async refresh(): Promise<void> {
    const entries = await this.load();
    this.listEl.empty();
    if (entries.length === 0) {
      this.listEl.createEl("p", { text: "No WorkTrace-added entries.", cls: "worktrace-empty" });
      return;
    }

    for (const entry of entries) {
      const row = this.listEl.createDiv({
        cls: this.updateUrgency
          ? "worktrace-entry-manager-row worktrace-entry-manager-row-with-urgency"
          : "worktrace-entry-manager-row",
      });
      const content = row.createDiv({ cls: "worktrace-entry-manager-content" });
      content.createEl("strong", { text: entry.section });
      content.createEl("div", { text: entry.label });
      if (this.updateUrgency) {
        const hasUrgencyControl = entry.section === "临时工作与协作";
        const urgencyControls = row.createDiv({
          cls: hasUrgencyControl
            ? "worktrace-entry-manager-urgency"
            : "worktrace-entry-manager-urgency-placeholder",
        });
        if (hasUrgencyControl) {
          const urgencySelect = urgencyControls.createEl("select", {
            cls: "dropdown",
            attr: { "aria-label": "临时工作紧急度" },
          });
          for (const [value, label] of [
            ["high", "高"],
            ["medium", "中"],
            ["low", "低"],
          ]) {
            const option = urgencySelect.createEl("option", { text: label });
            option.value = value;
          }
          urgencySelect.value = entry.urgency ?? "medium";
          const saveUrgency = urgencyControls.createEl("button", { text: "保存紧急度" });
          saveUrgency.addEventListener("click", () => {
            const urgency = urgencySelect.value;
            if (!isTaskUrgency(urgency)) return;
            saveUrgency.disabled = true;
            void this.updateUrgency?.(entry, urgency)
              .then(() => this.refresh())
              .catch((error: unknown) => {
                saveUrgency.disabled = false;
                new Notice(`Could not update urgency: ${error instanceof Error ? error.message : String(error)}`);
              });
          });
        }
      }
      const remove = row.createEl("button", { text: "删除" });
      remove.addEventListener("click", () => {
        remove.disabled = true;
        void this.remove(entry)
          .then(() => this.refresh())
          .catch((error: unknown) => {
            remove.disabled = false;
            new Notice(`Could not delete entry: ${error instanceof Error ? error.message : String(error)}`);
          });
      });
    }
  }
}
