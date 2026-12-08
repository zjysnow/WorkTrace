import {
  App,
  FileSystemAdapter,
  MarkdownView,
  Notice,
  Plugin,
  PluginSettingTab,
  Setting,
  TFile,
  normalizePath,
  parseYaml,
} from "obsidian";
import { existsSync } from "fs";
import { join } from "path";
import {
  appendProgressEntry,
  decideCompletionSync,
  DEFAULT_SETTINGS,
  formatLocalTimestamp,
  getTaskMarkdown,
  type BridgeRequest,
  type Reminder,
  type ReminderList,
  type WorkItem,
  type WorkTraceSettings,
} from "./model";
import { EventKitBridge } from "./bridge";
import { resolveBridgeExecutable } from "./bridge-path";
import { ProgressModal, TaskModal } from "./task-modal";
import { WORKTRACE_VIEW_TYPE, WorkTraceView } from "./work-view";
import type { WorkTraceViewActions } from "./work-view";

export default class WorkTracePlugin extends Plugin {
  settings: WorkTraceSettings = DEFAULT_SETTINGS;
  private syncInProgress = false;
  private syncInterval: number | undefined;

  async onload(): Promise<void> {
    this.settings = { ...DEFAULT_SETTINGS, ...await this.loadData() };
    this.registerView(WORKTRACE_VIEW_TYPE, (leaf) =>
      new WorkTraceView(leaf, this.getViewActions()),
    );
    this.addSettingTab(new WorkTraceSettingTab(this.app, this));
    this.addRibbonIcon("list-checks", "Open WorkTrace", () => void this.openBoard());
    this.addCommand({
      id: "create-work-item",
      name: "Create work item",
      callback: () => this.openCreateModal(),
    });
    this.addCommand({
      id: "open-board",
      name: "Open work board",
      callback: () => void this.openBoard(),
    });
    this.addCommand({
      id: "sync-reminders",
      name: "Synchronize Apple Reminders",
      callback: () => void this.syncReminders(true),
    });
    this.addCommand({
      id: "add-progress-update",
      name: "Add progress update to current work item",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveViewOfType(MarkdownView)?.file;
        if (!file || !this.isTaskFile(file)) return false;
        if (!checking) this.openProgressModal(file);
        return true;
      },
    });
    this.configureSyncTimer();
    this.app.workspace.onLayoutReady(() => {
      if (existsSync(this.bridgeExecutablePath)) void this.syncReminders(false);
    });
  }

  onunload(): void {
    if (this.syncInterval !== undefined) window.clearInterval(this.syncInterval);
    this.app.workspace.detachLeavesOfType(WORKTRACE_VIEW_TYPE);
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
    this.configureSyncTimer();
  }

  async syncNow(): Promise<void> {
    await this.syncReminders(true);
  }

  async fetchReminderLists(): Promise<ReminderList[]> {
    const response = await this.bridge.request({ action: "lists" });
    return response.lists ?? [];
  }

  private configureSyncTimer(): void {
    if (this.syncInterval !== undefined) window.clearInterval(this.syncInterval);
    const minutes = this.settings.syncIntervalMinutes;
    if (minutes > 0) {
      this.syncInterval = window.setInterval(() => {
        void this.syncReminders(false);
      }, minutes * 60_000);
    }
  }

  private get bridge(): EventKitBridge {
    return new EventKitBridge(this.bridgeExecutablePath);
  }

  get bridgeExecutablePath(): string {
    const pluginDirectory = this.manifest.dir ??
      join(this.app.vault.configDir, "plugins", this.manifest.id);
    const vaultBasePath = this.app.vault.adapter instanceof FileSystemAdapter
      ? this.app.vault.adapter.getBasePath()
      : process.cwd();
    return resolveBridgeExecutable(
      pluginDirectory,
      this.settings.bridgeExecutable,
      undefined,
      vaultBasePath,
    );
  }

  private getViewActions(): WorkTraceViewActions {
    return {
      refresh: async () => this.loadItems(),
      create: () => this.openCreateModal(),
      toggleCompleted: async (item) => {
        await this.updateFrontmatter(item.filePath, (frontmatter) => {
          frontmatter.completed = !item.completed;
          frontmatter.updatedAt = new Date().toISOString();
        });
        await this.syncReminders(true);
        await this.refreshBoard();
      },
      edit: async (item) => this.openEditModal(item),
      addProgress: async (item) => {
        const file = this.app.vault.getAbstractFileByPath(item.filePath);
        if (file instanceof TFile) this.openProgressModal(file);
      },
      recreateReminder: async (item) => {
        try {
          await this.upsertReminder({ ...item, linkedToReminder: false });
          await this.setSyncMetadata(item, item.completed);
          new Notice("Apple Reminder recreated.");
          await this.refreshBoard();
        } catch (error) {
          this.reportError("Could not recreate reminder", error);
        }
      },
    };
  }

  private async openBoard(): Promise<void> {
    const leaf = this.app.workspace.getRightLeaf(false);
    if (!leaf) {
      new Notice("Could not open WorkTrace board.");
      return;
    }
    await leaf.setViewState({ type: WORKTRACE_VIEW_TYPE, active: true });
    this.app.workspace.revealLeaf(leaf);
  }

  private async refreshBoard(): Promise<void> {
    const leaves = this.app.workspace.getLeavesOfType(WORKTRACE_VIEW_TYPE);
    for (const leaf of leaves) {
      if (leaf.view instanceof WorkTraceView) await leaf.view.refresh();
    }
  }

  private openCreateModal(): void {
    new TaskModal(this.app, undefined, (input) => {
      void this.createItem(input).catch((error: unknown) => this.reportError("Could not create work item", error));
    }).open();
  }

  private openEditModal(item: WorkItem): void {
    new TaskModal(this.app, item, (input) => {
      void this.updateItem(item, input).catch((error: unknown) => this.reportError("Could not update work item", error));
    }).open();
  }

  private openProgressModal(file: TFile): void {
    new ProgressModal(this.app, ({ text }) => {
      void this.addProgress(file, text).catch((error: unknown) => this.reportError("Could not add progress", error));
    }).open();
  }

  private async createItem(input: { title: string; project: string; dueDate: string }): Promise<void> {
    const folder = normalizePath(this.settings.tasksFolder.trim());
    if (!folder) throw new Error("Set a task folder in WorkTrace settings.");
    await this.ensureFolder(folder);
    const id = crypto.randomUUID();
    const filePath = normalizePath(`${folder}/task-${id}.md`);
    const timestamp = formatLocalTimestamp();
    const file = await this.app.vault.create(filePath, getTaskMarkdown(input.title, timestamp));
    await this.updateFrontmatter(file.path, (frontmatter) => {
      frontmatter.worktraceId = id;
      frontmatter.title = input.title;
      frontmatter.project = input.project;
      frontmatter.dueDate = input.dueDate;
      frontmatter.completed = false;
      frontmatter.reminderList = this.settings.selectedReminderListName;
      frontmatter.reminderSource = this.settings.selectedReminderSourceName;
      frontmatter.reminderCalendarIdentifier = this.settings.selectedReminderCalendarIdentifier;
      frontmatter.linkedToReminder = false;
      frontmatter.createdAt = new Date().toISOString();
      frontmatter.updatedAt = new Date().toISOString();
    });
    new Notice("Work item created in Obsidian.");
    await this.syncReminders(true);
    await this.refreshBoard();
  }

  private async updateItem(
    item: WorkItem,
    input: { title: string; project: string; dueDate: string },
  ): Promise<void> {
    await this.updateFrontmatter(item.filePath, (frontmatter) => {
      frontmatter.title = input.title;
      frontmatter.project = input.project;
      frontmatter.dueDate = input.dueDate;
      frontmatter.updatedAt = new Date().toISOString();
    });
    const file = this.app.vault.getAbstractFileByPath(item.filePath);
    if (file instanceof TFile) {
      await this.app.vault.process(file, (contents) =>
        contents.replace(/^# .*$/m, () => `# ${input.title}`),
      );
    }
    await this.syncReminders(true);
    await this.refreshBoard();
  }

  private async addProgress(file: TFile, text: string): Promise<void> {
    const entry = `${formatLocalTimestamp()} — ${text}`;
    await this.app.vault.process(file, (contents) => appendProgressEntry(contents, entry));
    await this.updateFrontmatter(file.path, (frontmatter) => {
      frontmatter.updatedAt = new Date().toISOString();
    });
    new Notice("Progress update added.");
    await this.refreshBoard();
  }

  private async ensureFolder(path: string): Promise<void> {
    const parts = path.split("/");
    let current = "";
    for (const part of parts) {
      current = current ? `${current}/${part}` : part;
      const existing = this.app.vault.getAbstractFileByPath(current);
      if (!existing) await this.app.vault.createFolder(current);
    }
  }

  private async updateFrontmatter(
    filePath: string,
    update: (frontmatter: Record<string, unknown>) => void,
  ): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(filePath);
    if (!(file instanceof TFile)) throw new Error(`Task note not found: ${filePath}`);
    await this.app.fileManager.processFrontMatter(file, (frontmatter) => update(frontmatter));
  }

  private async loadItems(): Promise<WorkItem[]> {
    const folder = normalizePath(this.settings.tasksFolder.trim());
    if (!folder) return [];
    const files = this.app.vault.getMarkdownFiles().filter((file) => file.path.startsWith(`${folder}/`));
    const items: WorkItem[] = [];
    for (const file of files) {
      const content = await this.app.vault.read(file);
      const frontmatter = this.readFrontmatter(content);
      if (typeof frontmatter.worktraceId !== "string" || typeof frontmatter.title !== "string") continue;
      items.push({
        id: frontmatter.worktraceId,
        title: frontmatter.title,
        project: this.stringValue(frontmatter.project),
        dueDate: this.stringValue(frontmatter.dueDate),
        completed: frontmatter.completed === true,
        reminderList: this.stringValue(frontmatter.reminderList) || this.settings.selectedReminderListName,
        reminderCalendarIdentifier: this.stringValue(frontmatter.reminderCalendarIdentifier),
        linkedToReminder: frontmatter.linkedToReminder === true,
        lastSyncedCompleted: typeof frontmatter.lastSyncedCompleted === "boolean"
          ? frontmatter.lastSyncedCompleted
          : undefined,
        lastSyncedTitle: this.stringValue(frontmatter.lastSyncedTitle) || undefined,
        lastSyncedDueDate: this.stringValue(frontmatter.lastSyncedDueDate),
        lastSyncedAt: this.stringValue(frontmatter.lastSyncedAt),
        syncStatus: this.syncStatusValue(frontmatter.syncStatus),
        filePath: file.path,
      });
    }
    return items.sort((left, right) => {
      if (left.completed !== right.completed) return left.completed ? 1 : -1;
      return left.dueDate.localeCompare(right.dueDate) || left.title.localeCompare(right.title);
    });
  }

  private readFrontmatter(markdown: string): Record<string, unknown> {
    const match = markdown.match(/^---\s*\n([\s\S]*?)\n---(?:\s*\n|$)/);
    if (!match) return {};
    const parsed: unknown = parseYaml(match[1]);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  }

  private stringValue(value: unknown): string {
    if (typeof value === "string") return value;
    if (value instanceof Date) {
      const year = value.getFullYear();
      const month = String(value.getMonth() + 1).padStart(2, "0");
      const day = String(value.getDate()).padStart(2, "0");
      return `${year}-${month}-${day}`;
    }
    return "";
  }

  private syncStatusValue(value: unknown): WorkItem["syncStatus"] {
    return value === "ok" || value === "missing" || value === "error" ? value : undefined;
  }

  private async syncReminders(showSuccess: boolean): Promise<void> {
    if (this.syncInProgress) return;

    this.syncInProgress = true;
    try {
      const response = await this.bridge.request({ action: "list" });
      const remoteById = new Map((response.reminders ?? []).map((reminder) => [reminder.worktraceId, reminder]));
      const items = await this.loadItems();
      for (const item of items) {
        const remote = remoteById.get(item.id);
        if (!remote) {
          if (item.linkedToReminder) {
            await this.updateFrontmatter(item.filePath, (frontmatter) => {
              frontmatter.syncStatus = "missing";
            });
          } else {
            const created = await this.upsertReminder(item);
            await this.setSyncMetadata(item, created.completed);
          }
          continue;
        }

        await this.syncExistingItem(item, remote);
      }

      if (showSuccess) new Notice("WorkTrace sync completed.");
      await this.refreshBoard();
    } catch (error) {
      await this.setAllSyncErrors();
      this.reportError("Apple Reminders sync failed", error);
      await this.refreshBoard();
    } finally {
      this.syncInProgress = false;
    }
  }

  private async syncExistingItem(item: WorkItem, remote: Reminder): Promise<void> {
    const decision = decideCompletionSync(item.completed, remote.completed, item.lastSyncedCompleted);
    if (decision.action === "conflict") {
      await this.updateFrontmatter(item.filePath, (frontmatter) => {
        frontmatter.syncStatus = "error";
      });
      new Notice(`Completion conflict for “${item.title}”. Resolve it in Obsidian, then sync again.`);
      return;
    }

    const completionForReminder = decision.action === "to-obsidian" ? remote.completed : item.completed;
    if (decision.action === "to-obsidian") {
      await this.updateFrontmatter(item.filePath, (frontmatter) => {
        frontmatter.completed = remote.completed;
      });
    }

    const titleChanged = item.title !== remote.title;
    const dueDateChanged = item.dueDate !== remote.dueDate;
    const completionChanged = decision.action === "to-reminders";
    if (titleChanged || dueDateChanged || completionChanged) {
      await this.upsertReminder({ ...item, completed: completionForReminder });
    }
    await this.setSyncMetadata(item, completionForReminder);
  }

  private async upsertReminder(item: WorkItem): Promise<Reminder> {
    const calendarIdentifier = item.reminderCalendarIdentifier ||
      this.settings.selectedReminderCalendarIdentifier;
    if (!calendarIdentifier && !item.linkedToReminder) {
      throw new Error("Choose an Apple Reminders list in WorkTrace settings before creating reminders.");
    }
    const request: BridgeRequest = {
      action: "upsert",
      worktraceId: item.id,
      title: item.title,
      calendarIdentifier: calendarIdentifier || undefined,
      dueDate: item.dueDate,
      completed: item.completed,
    };
    const response = await this.bridge.request(request);
    if (!response.reminder) throw new Error("WorkTrace Bridge did not return the saved reminder.");
    return response.reminder;
  }

  private async setSyncMetadata(item: WorkItem, completed: boolean): Promise<void> {
    await this.updateFrontmatter(item.filePath, (current) => {
      current.lastSyncedCompleted = completed;
      current.lastSyncedTitle = item.title;
      current.lastSyncedDueDate = item.dueDate;
      current.lastSyncedAt = new Date().toISOString();
      current.linkedToReminder = true;
      current.syncStatus = "ok";
    });
  }

  private async setAllSyncErrors(): Promise<void> {
    for (const item of await this.loadItems()) {
      await this.updateFrontmatter(item.filePath, (frontmatter) => {
        frontmatter.syncStatus = "error";
      });
    }
  }

  private isTaskFile(file: TFile): boolean {
    return file.path.startsWith(`${normalizePath(this.settings.tasksFolder.trim())}/`);
  }

  private reportError(prefix: string, error: unknown): void {
    new Notice(`${prefix}: ${error instanceof Error ? error.message : String(error)}`, 10_000);
  }
}

class WorkTraceSettingTab extends PluginSettingTab {
  private reminderLists: ReminderList[] = [];

  constructor(app: App, private readonly plugin: WorkTracePlugin) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl("h2", { text: "WorkTrace settings" });

    new Setting(containerEl)
      .setName("Task notes folder")
      .setDesc("Obsidian folder where WorkTrace stores one Markdown note per work item.")
      .addText((text) =>
        text.setPlaceholder("WorkTrace/Tasks").setValue(this.plugin.settings.tasksFolder).onChange(async (value) => {
          this.plugin.settings.tasksFolder = value.trim() || DEFAULT_SETTINGS.tasksFolder;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName("Apple Reminders destination")
      .setDesc("Only new reminders are created in this writable list. Account names distinguish lists with duplicate names.")
      .addDropdown((dropdown) => {
        dropdown.addOption("", "Select a list");
        if (
          this.plugin.settings.selectedReminderCalendarIdentifier &&
          !this.reminderLists.some((list) =>
            list.identifier === this.plugin.settings.selectedReminderCalendarIdentifier
          )
        ) {
          dropdown.addOption(
            this.plugin.settings.selectedReminderCalendarIdentifier,
            `${this.plugin.settings.selectedReminderSourceName || "Saved account"} — ${this.plugin.settings.selectedReminderListName}`,
          );
        }
        for (const list of this.reminderLists) {
          dropdown.addOption(list.identifier, `${list.sourceTitle} — ${list.title}`);
        }
        dropdown
          .setValue(this.plugin.settings.selectedReminderCalendarIdentifier)
          .onChange(async (identifier) => {
            const list = this.reminderLists.find((candidate) => candidate.identifier === identifier);
            this.plugin.settings.selectedReminderCalendarIdentifier = identifier;
            this.plugin.settings.selectedReminderListName = list?.title ?? "";
            this.plugin.settings.selectedReminderSourceName = list?.sourceTitle ?? "";
            await this.plugin.saveSettings();
          });
      })
      .addButton((button) =>
        button
          .setButtonText("Load lists")
          .onClick(async () => {
            try {
              this.reminderLists = await this.plugin.fetchReminderLists();
              if (this.reminderLists.length === 0) {
                new Notice("No writable Apple Reminders lists were found.");
              }
              this.display();
            } catch (error) {
              new Notice(`Could not load Apple Reminders lists: ${error instanceof Error ? error.message : String(error)}`, 10_000);
            }
          }),
      );

    new Setting(containerEl)
      .setName("WorkTrace Bridge executable (optional)")
      .setDesc(`Leave empty to auto-detect beside the plugin. Expected: ${this.plugin.bridgeExecutablePath}. You may also paste the .app bundle path; WorkTrace resolves its executable.`)
      .addText((text) =>
        text.setPlaceholder("Leave empty for automatic detection")
          .setValue(this.plugin.settings.bridgeExecutable)
          .onChange(async (value) => {
            this.plugin.settings.bridgeExecutable = value.trim();
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Sync interval (minutes)")
      .setDesc("Set to 0 to disable automatic polling. Manual sync remains available.")
      .addText((text) =>
        text.setPlaceholder("5").setValue(String(this.plugin.settings.syncIntervalMinutes)).onChange(async (value) => {
          const minutes = Number(value);
          if (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440) return;
          this.plugin.settings.syncIntervalMinutes = minutes;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl).addButton((button) =>
      button
        .setButtonText("Sync now")
        .setCta()
        .onClick(() => void this.plugin.syncNow()),
    );
  }
}
