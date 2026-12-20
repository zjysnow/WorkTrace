import { App, Component, MarkdownRenderer, Modal, Notice, Setting } from "obsidian";
import {
  isTaskUrgency,
  isWorkItemStatus,
  temporaryTaskDueDateMissing,
  type TaskKind,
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
  taskKind: TaskKind;
}

export class TaskModal extends Modal {
  private title = "";
  private project = "";
  private dueDate = "";
  private status: WorkItemStatus = "planned";
  private urgency: TaskUrgency = "medium";
  private taskKind: TaskKind = "long-term";

  constructor(
    app: App,
    private readonly initial: TaskInput | undefined,
    private readonly onSubmit: (input: TaskInput) => void,
    private readonly projectSuggestions: string[] = [],
    defaultStatus: WorkItemStatus = "planned",
    defaultTaskKind: TaskKind = "long-term",
  ) {
    super(app);
    this.title = initial?.title ?? "";
    this.project = initial?.project ?? "";
    this.dueDate = initial?.dueDate ?? "";
    this.status = initial?.status === "planned" && initial.taskKind === "temporary"
      ? "in-progress"
      : initial?.status ?? (defaultTaskKind === "temporary" ? "in-progress" : defaultStatus);
    this.urgency = initial?.urgency ?? "medium";
    this.taskKind = initial?.taskKind ?? defaultTaskKind;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.createEl("h2", { text: this.initial ? "Edit work item" : "New work item" });

    let dueDateSetting: Setting | undefined;
    let statusSelect: HTMLSelectElement | undefined;
    const updateStatusOptions = (): void => {
      if (!statusSelect) return;
      statusSelect.empty();
      if (this.taskKind !== "temporary") {
        statusSelect.createEl("option", { text: "Planned" }).value = "planned";
      }
      for (const [value, label] of [
        ["in-progress", "In progress"],
        ["waiting", "Waiting"],
        ["completed", "Completed"],
      ]) {
        statusSelect.createEl("option", { text: label }).value = value;
      }
      statusSelect.value = this.status;
    };
    const updateDueDateVisibility = (): void => {
      if (!dueDateSetting) return;
      dueDateSetting.settingEl.style.display =
        !this.initial && this.taskKind === "long-term" ? "none" : "";
    };
    const taskTypeSetting = new Setting(contentEl).setName("Task type");
    if (this.initial) {
      taskTypeSetting.setDesc(this.taskKind === "temporary" ? "限期任务" : "长期任务");
    } else {
      taskTypeSetting.addDropdown((dropdown) => {
        dropdown
          .addOption("long-term", "长期任务")
          .addOption("temporary", "限期任务")
          .setValue(this.taskKind)
          .onChange((value) => {
            if (value !== "long-term" && value !== "temporary") return;
            this.taskKind = value;
            if (value === "temporary") this.status = "in-progress";
            if (dueDateSetting) {
              dueDateSetting
                .setName(value === "temporary" ? "计划截止日期" : "Due date")
                .setDesc(value === "temporary"
                  ? "限期任务必填；作为计划截止日期并同步到 Apple 提醒事项。"
                  : "Optional. Uses your local date.");
              updateDueDateVisibility();
            }
            updateStatusOptions();
          });
      });
    }

    new Setting(contentEl)
      .setName("Title")
      .addText((text) => {
        text.setPlaceholder("What needs to be done?").setValue(this.title);
        text.inputEl.focus();
        text.onChange((value) => (this.title = value));
      });

    new Setting(contentEl)
      .setName("Project")
      .addText((text) => {
        const optionsId = `worktrace-project-options-${crypto.randomUUID()}`;
        text.setPlaceholder("Optional project or area").setValue(this.project);
        text.inputEl.setAttribute("list", optionsId);
        text.onChange((value) => (this.project = value));
        const options = contentEl.createEl("datalist", { attr: { id: optionsId } });
        for (const project of this.projectSuggestions) {
          options.createEl("option", { attr: { value: project } });
        }
      });

    dueDateSetting = new Setting(contentEl)
      .setName(this.taskKind === "temporary" ? "计划截止日期" : "Due date")
      .setDesc(
        this.taskKind === "temporary"
          ? "限期任务必填；作为计划截止日期并同步到 Apple 提醒事项。"
          : "Optional. Uses your local date.",
      )
      .addText((text) => {
        text.inputEl.type = "date";
        text.setValue(this.dueDate).onChange((value) => (this.dueDate = value));
      });
    updateDueDateVisibility();

    new Setting(contentEl)
      .setName("Status")
      .addDropdown((dropdown) => {
        statusSelect = dropdown.selectEl;
        updateStatusOptions();
        dropdown.onChange((value) => {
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
          if (temporaryTaskDueDateMissing(this.taskKind, this.dueDate)) {
            this.contentEl.createEl("p", { text: "限期任务需要设置计划截止日期。", cls: "worktrace-error" });
            return;
          }
          this.onSubmit({
            title,
            project: this.project.trim(),
            dueDate: this.dueDate,
            status: this.status,
            urgency: this.urgency,
            taskKind: this.taskKind,
          });
          this.close();
        }),
    );
  }
}

export interface ProgressInput {
  text: string;
}

export interface ProgressTarget {
  id: string;
  label: string;
  entries: string[];
}

export class ProgressModal extends Modal {
  private text = "";
  private readonly renderedComponents = new Component();
  private historyEl!: HTMLElement;
  private selectedTargetId: string;

  constructor(
    app: App,
    private readonly targets: ProgressTarget[],
    initialTargetId: string,
    private readonly sourcePath: string,
    private readonly onSubmit: (targetId: string, input: ProgressInput) => void,
  ) {
    super(app);
    this.selectedTargetId = initialTargetId;
  }

  onOpen(): void {
    const { contentEl } = this;
    this.renderedComponents.load();
    contentEl.createEl("h2", { text: "记录进展" });
    if (this.targets.length > 1) {
      new Setting(contentEl)
        .setName("记录对象")
        .addDropdown((dropdown) => {
          for (const target of this.targets) dropdown.addOption(target.id, target.label);
          dropdown.setValue(this.selectedTargetId).onChange((value) => {
            if (!this.targets.some((target) => target.id === value)) return;
            this.selectedTargetId = value;
            this.renderHistory();
          });
        });
    }
    this.historyEl = contentEl.createDiv({ cls: "worktrace-progress-history" });
    this.renderHistory();
    contentEl.createEl("label", {
      text: "新增进展",
      cls: "worktrace-progress-input-label",
      attr: { for: "worktrace-progress-input" },
    });
    const textarea = contentEl.createEl("textarea", {
      cls: "worktrace-progress-input",
      attr: {
        id: "worktrace-progress-input",
        rows: "5",
        placeholder: "What changed? What was the result or next step?",
        "aria-label": "新增进展",
      },
    });
    textarea.addEventListener("input", () => (this.text = textarea.value));
    const actions = contentEl.createDiv({ cls: "worktrace-modal-actions" });
    actions.createEl("button", { text: "添加进展", cls: "mod-cta" })
      .addEventListener("click", () => {
        const text = this.text.trim();
        if (!text) {
          new Notice("Progress update cannot be empty.");
          return;
        }
        this.onSubmit(this.selectedTargetId, { text });
        this.close();
      });
  }

  private renderHistory(): void {
    this.renderedComponents.unload();
    this.renderedComponents.load();
    this.historyEl.empty();
    this.historyEl.createEl("h3", { text: "已有进展" });
    const target = this.targets.find((item) => item.id === this.selectedTargetId);
    if (!target || target.entries.length === 0) {
      this.historyEl.createEl("p", { text: "暂无进展记录。", cls: "worktrace-empty" });
      return;
    }

    const list = this.historyEl.createDiv({ cls: "worktrace-progress-history-list markdown-rendered" });
    for (const entry of target.entries) {
      const renderedEntry = list.createDiv({ cls: "worktrace-progress-history-entry" });
      void MarkdownRenderer.render(
        this.app,
        entry,
        renderedEntry,
        this.sourcePath,
        this.renderedComponents,
      ).catch((error: unknown) =>
        new Notice(`Could not render progress entry: ${error instanceof Error ? error.message : String(error)}`),
      );
    }
  }

  onClose(): void {
    this.renderedComponents.unload();
    this.contentEl.empty();
  }
}

export class TextEntryModal extends Modal {
  private textareaEl!: HTMLTextAreaElement;
  private activeTextEl!: HTMLInputElement | HTMLTextAreaElement;
  private suggestionsInputEl!: HTMLInputElement | HTMLTextAreaElement;
  private suggestionsEl!: HTMLElement;
  private suggestionsRequest = 0;
  private urgency: TaskUrgency = "medium";
  private status: WorkItemStatus = "in-progress";
  private entryTitle = "";
  private dueDate = "";

  constructor(
    app: App,
    private readonly title: string,
    private readonly placeholder: string,
    private readonly submitLabel: string,
    private readonly onSubmit: (
      text: string,
      urgency: TaskUrgency,
      status: WorkItemStatus,
      title?: string,
      dueDate?: string,
    ) => void,
    private readonly loadTaskSuggestions?: () => Promise<TaskLinkSuggestion[]>,
    private readonly includeUrgency = false,
    private readonly initialText = "",
    initialUrgency: TaskUrgency = "medium",
    initialStatus: WorkItemStatus = "in-progress",
    private readonly includeTitleField = false,
    initialTitle = "",
    private readonly allowEmptyText = false,
    private readonly includeDueDate = false,
    initialDueDate = "",
  ) {
    super(app);
    this.urgency = initialUrgency;
    this.status = initialStatus;
    this.entryTitle = initialTitle;
    this.dueDate = initialDueDate;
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
      new Setting(contentEl)
        .setName("任务状态")
        .addDropdown((dropdown) => {
          dropdown
            .addOption("planned", "待安排")
            .addOption("in-progress", "进行中")
            .addOption("waiting", "等待")
            .addOption("completed", "已完成")
            .setValue(this.status)
            .onChange((value) => {
              if (isWorkItemStatus(value)) this.status = value;
            });
        });
    }
    if (this.includeTitleField) {
      new Setting(contentEl)
        .setName("标题")
        .addText((text) => {
          text
            .setPlaceholder("填写工作标题")
            .setValue(this.entryTitle)
            .onChange((value) => (this.entryTitle = value));
          text.inputEl.addEventListener("input", () => {
            this.activeTextEl = text.inputEl;
            void this.refreshTaskSuggestions().catch((error: unknown) =>
              new Notice(`Could not load task references: ${error instanceof Error ? error.message : String(error)}`),
            );
          });
        });
    }
    if (this.includeTitleField || this.allowEmptyText) {
      contentEl.createEl("label", { text: "内容", cls: "worktrace-entry-content-label" });
    }
    if (this.includeDueDate) {
      new Setting(contentEl)
        .setName("计划截止日期")
        .addText((text) => {
          text.inputEl.type = "date";
          text.setValue(this.dueDate).onChange((value) => (this.dueDate = value));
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
    this.textareaEl.value = this.initialText;
    this.activeTextEl = this.textareaEl;
    this.textareaEl.addEventListener("input", () => {
      this.activeTextEl = this.textareaEl;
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
      const title = this.entryTitle.trim();
      if (!value && !this.allowEmptyText && !this.includeTitleField) {
        new Notice("内容不能为空。");
        return;
      }
      if (this.includeTitleField && !title) {
        new Notice("标题不能为空。");
        return;
      }
      if (this.includeDueDate && !this.dueDate) {
        new Notice("限期任务需要设置计划截止日期。");
        return;
      }
      this.onSubmit(
        value,
        this.urgency,
        this.status,
        this.includeTitleField ? title : undefined,
        this.includeDueDate ? this.dueDate : undefined,
      );
      this.close();
    });
    this.textareaEl.focus();
  }

  private async refreshTaskSuggestions(): Promise<void> {
    if (!this.loadTaskSuggestions) return;
    const requestId = ++this.suggestionsRequest;
    const inputEl = this.activeTextEl;
    const cursor = inputEl.selectionStart ?? inputEl.value.length;
    const beforeCursor = inputEl.value.slice(0, cursor);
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
    this.suggestionsInputEl = inputEl;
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
        const input = this.suggestionsInputEl;
        const value = input.value;
        const replacement = `${formatTaskLink(suggestion)} `;
        input.value = `${value.slice(0, start)}${replacement}${value.slice(cursor)}`;
        if (input !== this.textareaEl) this.entryTitle = input.value;
        if (input === this.textareaEl) this.textareaEl.focus();
        else input.focus();
        const nextCursor = start + replacement.length;
        input.setSelectionRange(nextCursor, nextCursor);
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
  title?: string;
  content?: string;
  time?: string;
  urgency?: TaskUrgency;
  temporaryTaskId?: string;
  status?: WorkItemStatus;
}

export class DocumentEntryManagerModal extends Modal {
  private listEl!: HTMLElement;
  private readonly renderedComponents = new Component();

  constructor(
    app: App,
    private readonly title: string,
    private readonly load: () => Promise<ManagedDocumentEntry[]>,
    private readonly remove: (entry: ManagedDocumentEntry) => Promise<void>,
    private readonly updateUrgency?: (entry: ManagedDocumentEntry, urgency: TaskUrgency) => Promise<void>,
    private readonly updateStatus?: (entry: ManagedDocumentEntry, status: WorkItemStatus) => Promise<void>,
    private readonly editContent?: (entry: ManagedDocumentEntry) => void,
    private readonly sourcePath = "",
  ) {
    super(app);
  }

  onOpen(): void {
    this.contentEl.createEl("h2", { text: this.title });
    this.listEl = this.contentEl.createDiv({ cls: "worktrace-entry-manager-list" });
    this.renderedComponents.load();
    void this.refresh().catch((error: unknown) =>
      new Notice(`Could not load entries: ${error instanceof Error ? error.message : String(error)}`),
    );
  }

  onClose(): void {
    this.renderedComponents.unload();
    this.contentEl.empty();
  }

  async refresh(): Promise<void> {
    this.renderedComponents.unload();
    this.renderedComponents.load();
    const entries = await this.load();
    this.listEl.empty();
    if (entries.length === 0) {
      this.listEl.createEl("p", { text: "No WorkTrace-added entries.", cls: "worktrace-empty" });
      return;
    }

    for (const entry of entries) {
      const row = this.listEl.createDiv({ cls: "worktrace-entry-manager-row" });
      const heading = row.createDiv({ cls: "worktrace-entry-manager-heading" });
      const titleGroup = heading.createDiv({ cls: "worktrace-entry-manager-title-group" });
      if (entry.time) titleGroup.createSpan({ text: `${entry.time} —`, cls: "worktrace-item-meta" });
      const title = titleGroup.createDiv({ cls: "worktrace-entry-manager-title markdown-rendered" });
      void MarkdownRenderer.render(
        this.app,
        entry.title ?? entry.label,
        title,
        this.sourcePath,
        this.renderedComponents,
      ).catch((error: unknown) =>
        new Notice(`Could not render entry title: ${error instanceof Error ? error.message : String(error)}`),
      );
      const actions = heading.createDiv({ cls: "worktrace-entry-manager-actions" });
      if (this.editContent) {
        const editContent = actions.createEl("button", { text: "编辑内容" });
        editContent.addEventListener("click", () => this.editContent?.(entry));
      }
      if (entry.temporaryTaskId && this.updateStatus) {
        const statusSelect = actions.createEl("select", {
          cls: "dropdown worktrace-entry-manager-status",
          attr: { "aria-label": "限期任务状态" },
        });
        for (const [value, label] of [
          ["planned", "待安排"],
          ["in-progress", "进行中"],
          ["waiting", "等待"],
          ["completed", "已完成"],
        ]) {
          const option = statusSelect.createEl("option", { text: label });
          option.value = value;
        }
        statusSelect.value = entry.status ?? "planned";
        statusSelect.addEventListener("change", () => {
          const status = statusSelect.value;
          if (!isWorkItemStatus(status)) return;
          statusSelect.disabled = true;
          void this.updateStatus?.(entry, status)
            .then(() => this.refresh())
            .catch((error: unknown) => {
              statusSelect.disabled = false;
              statusSelect.value = entry.status ?? "planned";
              new Notice(`Could not update status: ${error instanceof Error ? error.message : String(error)}`);
            });
        });
      }
      if (entry.temporaryTaskId && this.updateUrgency) {
        const urgencySelect = actions.createEl("select", {
          cls: "dropdown worktrace-entry-manager-urgency",
          attr: { "aria-label": "限期任务紧急度" },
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
        urgencySelect.addEventListener("change", () => {
          const urgency = urgencySelect.value;
          if (!isTaskUrgency(urgency)) return;
          urgencySelect.disabled = true;
          void this.updateUrgency?.(entry, urgency)
            .then(() => this.refresh())
            .catch((error: unknown) => {
              urgencySelect.disabled = false;
              urgencySelect.value = entry.urgency ?? "medium";
              new Notice(`Could not update urgency: ${error instanceof Error ? error.message : String(error)}`);
            });
        });
      }
      const content = row.createDiv({ cls: "worktrace-entry-manager-body markdown-rendered" });
      if (entry.content) {
        void MarkdownRenderer.render(
          this.app,
          entry.content,
          content,
          this.sourcePath,
          this.renderedComponents,
        ).catch((error: unknown) =>
          new Notice(`Could not render entry content: ${error instanceof Error ? error.message : String(error)}`),
        );
      } else {
        content.addClass("worktrace-entry-manager-body-empty");
        content.createSpan({ text: "无内容" });
      }
      const remove = actions.createEl("button", { text: "删除" });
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
