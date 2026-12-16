import { App, Modal, Notice, Setting } from "obsidian";
import { normalizeProjectNames } from "./model";

export interface ProjectChanges {
  projects: string[];
  renamed: Array<[string, string]>;
  removed: string[];
}

interface ProjectRow {
  originalName: string | null;
  name: string;
}

export class ProjectManagerModal extends Modal {
  private readonly initialProjects: string[];
  private readonly rows: ProjectRow[];
  private listEl!: HTMLElement;
  private newProjectInput!: HTMLInputElement;
  private newProjectName = "";

  constructor(
    app: App,
    projects: string[],
    private readonly onSave: (changes: ProjectChanges) => Promise<void>,
  ) {
    super(app);
    this.initialProjects = normalizeProjectNames(projects);
    this.rows = this.initialProjects.map((name) => ({
      originalName: name,
      name,
    }));
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.createEl("h2", { text: "Manage projects" });
    contentEl.createEl("p", {
      text: "Add projects, rename them, or remove them. Removing a project clears it from its tasks.",
    });
    this.listEl = contentEl.createDiv();
    this.renderProjects();

    new Setting(contentEl)
      .setName("New project")
      .addText((text) => {
        text.setPlaceholder("Project name").onChange((value) => {
          this.newProjectName = value;
        });
        this.newProjectInput = text.inputEl;
        text.inputEl.addEventListener("keydown", (event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            this.addProject();
          }
        });
      })
      .addButton((button) => button.setButtonText("Add").onClick(() => this.addProject()));

    new Setting(contentEl)
      .addButton((button) =>
        button
          .setButtonText("Save projects")
          .setCta()
          .onClick(() => void this.saveProjects()),
      )
      .addButton((button) => button.setButtonText("Cancel").onClick(() => this.close()));
  }

  private renderProjects(): void {
    this.listEl.empty();
    if (this.rows.length === 0) {
      this.listEl.createEl("p", { text: "No projects yet." });
      return;
    }
    for (const [index, row] of this.rows.entries()) {
      new Setting(this.listEl)
        .setName(row.originalName ?? "New project")
        .addText((text) => text.setValue(row.name).onChange((value) => {
          row.name = value;
        }))
        .addButton((button) =>
          button
            .setButtonText("Remove")
            .setWarning()
            .onClick(() => {
              this.rows.splice(index, 1);
              this.renderProjects();
            }),
        );
    }
  }

  private addProject(): void {
    const name = this.newProjectName.trim();
    if (!name) return;
    if (this.rows.some((row) => row.name.trim().toLocaleLowerCase() === name.toLocaleLowerCase())) {
      new Notice("That project already exists.");
      return;
    }
    this.rows.push({ originalName: null, name });
    this.newProjectName = "";
    this.newProjectInput.value = "";
    this.renderProjects();
  }

  private async saveProjects(): Promise<void> {
    const names = this.rows.map((row) => row.name.trim()).filter(Boolean);
    const normalized = normalizeProjectNames(names);
    if (normalized.length !== names.length) {
      new Notice("Project names must be unique.");
      return;
    }
    const nameByOriginal = new Map(
      this.rows
        .filter((row): row is ProjectRow & { originalName: string } => row.originalName !== null)
        .map((row) => [row.originalName, row.name.trim()]),
    );
    const renamed: Array<[string, string]> = [];
    const removed: string[] = [];
    for (const originalName of this.initialProjects) {
      const name = nameByOriginal.get(originalName) ?? "";
      if (!name) removed.push(originalName);
      else if (name !== originalName) renamed.push([originalName, name]);
    }
    try {
      await this.onSave({ projects: normalized, renamed, removed });
      this.close();
    } catch (error) {
      new Notice(`Could not save projects: ${error instanceof Error ? error.message : String(error)}`, 10_000);
    }
  }
}
