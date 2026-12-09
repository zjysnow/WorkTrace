import { App, Modal, Setting } from "obsidian";
import { isWorkItemStatus, type WorkItemStatus } from "./model";

export interface TaskInput {
  title: string;
  project: string;
  dueDate: string;
  status: WorkItemStatus;
}
export class TaskModal extends Modal {
  private title = "";
  private project = "";
  private dueDate = "";
  private status: WorkItemStatus = "planned";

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
          this.onSubmit({ title, project: this.project.trim(), dueDate: this.dueDate, status: this.status });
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
  private text = "";

  constructor(
    app: App,
    private readonly title: string,
    private readonly placeholder: string,
    private readonly submitLabel: string,
    private readonly onSubmit: (text: string) => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.createEl("h2", { text: this.title });
    new Setting(contentEl)
      .setName("内容")
      .addTextArea((textarea) => {
        textarea.setPlaceholder(this.placeholder);
        textarea.inputEl.rows = 5;
        textarea.onChange((value) => (this.text = value));
      });
    new Setting(contentEl).addButton((button) =>
      button
        .setButtonText(this.submitLabel)
        .setCta()
        .onClick(() => {
          const value = this.text.trim();
          if (!value) {
            contentEl.createEl("p", { text: "内容不能为空。", cls: "worktrace-error" });
            return;
          }
          this.onSubmit(value);
          this.close();
        }),
    );
  }
}
