import {
  App,
  FileSystemAdapter,
  MarkdownView,
  Modal,
  Notice,
  Plugin,
  PluginSettingTab,
  Setting,
  TFile,
  TFolder,
  normalizePath,
  parseYaml,
} from "obsidian";
import { existsSync } from "fs";
import { join, resolve } from "path";
import {
  appendProgressEntry,
  decideCompletionSync,
  DEFAULT_SETTINGS,
  formatLocalDate,
  getTaskMarkdown,
  isArchivedTaskPath,
  isWorkItemStatus,
  latestCompletionTimestamp,
  legacyTaskArchiveFolderPath,
  listProgressEntries,
  normalizeProjectNames,
  normalizeTaskStatus,
  subtaskProgressEntries,
  taskArchiveFolderPath,
  taskKindFolderName,
  taskCanCreateReminder,
  taskUrgencyIcon,
  taskUrgencyLabel,
  taskUrgencyValue,
  temporaryTaskDueDateMissing,
  type BridgeRequest,
  type Reminder,
  type ReminderList,
  type StatusHistoryEntry,
  type WorkItem,
  type TaskKind,
  type WorkItemStatus,
  type WorkSubtask,
  type TaskUrgency,
  type WorkTraceSettings,
} from "./model";
import { ProjectManagerModal } from "./project-modal";
import type { ProjectChanges } from "./project-modal";
import { EventKitBridge } from "./bridge";
import {
  extractTaskReferences,
} from "./task-links";
import type { TaskLinkSuggestion } from "./task-links";
import {
  fetchLatestHelperRelease,
  installHelperRelease,
  readInstalledHelperVersion,
} from "./helper-updater";
import { helperUpdateAvailable } from "./helper-release";
import { resolveBridgeExecutable } from "./bridge-path";
import {
  DocumentEntryManagerModal,
  ProgressModal,
  TaskModal,
  TextEntryModal,
} from "./task-modal";
import type { ProgressTarget, TaskInput } from "./task-modal";
import { SubtaskEditModal, SubtaskManagerModal } from "./subtask-modal";
import type { SubtaskInput } from "./subtask-modal";
import { WorkTraceTaskSuggest } from "./task-suggest";
import { WORKTRACE_VIEW_TYPE, WorkTraceView } from "./work-view";
import type { WorkTraceViewActions } from "./work-view";
import {
  addDays,
  buildDailyNote,
  buildWeeklyReport,
  appendUniqueSectionEntry,
  appendSectionEntry,
  appendDailyFollowUp,
  rebuildDailyWorkEntries,
  upgradeDailyWorkTable,
  getManagedEntry,
  ensureActionCodeBlock,
  ensureTemporaryTaskIndicators,
  formatDailyWorkEntry,
  getIsoWeek,
  localDateKey,
  listManagedEntries,
  localizeDailyHeadings,
  normalizeDailySections,
  removeManagedEntry,
  removeDailyWorkProgress,
  replaceManagedBlock,
  replaceManagedEntryContent,
  replaceWeeklySummary,
  setManagedEntryStatus,
  stripManagedEntryAnchors,
  shouldCreateCalendarNotes,
  shouldRefreshWeeklySummary,
  shouldSendDailyLogReminder,
  setManagedEntryUrgency,
  taskShouldAppearInDailyWork,
  taskWaitingTransitionsOnDate,
  subtaskBlockId,
  taskFileName,
  summarizeWeek,
  upsertDailyWorkProgress,
} from "./worklog";

export default class WorkTracePlugin extends Plugin {
  settings: WorkTraceSettings = DEFAULT_SETTINGS;
  private syncInProgress = false;
  private helperUpdateInProgress = false;
  private weeklySummaryRefreshInProgress = false;
  private readonly observedDailyPreviews = new WeakSet<HTMLElement>();
  private syncInterval: number | undefined;

  async onload(): Promise<void> {
    const savedSettings = await this.loadData() as (Partial<WorkTraceSettings> & { activeTimer?: unknown }) | null;
    if (savedSettings) delete savedSettings.activeTimer;
    this.settings = { ...DEFAULT_SETTINGS, ...savedSettings };
    let migratedFolders = false;
    if (!savedSettings?.tasksFolder || savedSettings.tasksFolder === "WorkTrace/Tasks") {
      await this.migrateLegacyFolder("WorkTrace/Tasks", "Tasks");
      this.settings.tasksFolder = "Tasks";
      migratedFolders = true;
    }
    if (!savedSettings?.weeksFolder || savedSettings.weeksFolder === "WorkTrace/Weeks") {
      await this.migrateLegacyFolder("WorkTrace/Weeks", "Weeks");
      this.settings.weeksFolder = "Weeks";
      migratedFolders = true;
    }
    if (migratedFolders) await this.saveData(this.settings);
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
        if (!checking) {
          void this.app.vault.read(file)
            .then((contents) => this.openProgressForTask(
              this.stringValue(this.readFrontmatter(contents).worktraceId),
            ))
            .catch((error: unknown) => this.reportError("Could not open progress log", error));
        }
        return true;
      },
    });
    this.addCommand({
      id: "open-todays-work-log",
      name: "Open today's work log",
      callback: () => void this.openDailyNote(new Date()),
    });
    this.addCommand({
      id: "open-weekly-report",
      name: "Open this week's report",
      callback: () => void this.openWeeklyReport(new Date()),
    });
    this.registerMarkdownCodeBlockProcessor("worktrace-tasks", (_source, element) => {
      void this.renderTaskDashboard(element).catch((error: unknown) =>
        this.reportError("Could not render task overview", error),
      );
    });
    this.registerMarkdownCodeBlockProcessor("worktrace-task-actions", (_source, element, context) => {
      void this.renderTaskPageActions(element, context.sourcePath).catch((error: unknown) =>
        this.reportError("Could not render task actions", error),
      );
    });
    this.registerMarkdownCodeBlockProcessor("worktrace-daily-actions", (_source, element, context) => {
      this.renderDailyActions(element, context.sourcePath);
    });
    this.registerMarkdownPostProcessor((element, context) => {
      if (typeof context.frontmatter?.worktraceId === "string") {
        element.addClass("worktrace-task-note-preview");
      }
    });
    this.registerMarkdownPostProcessor((element, context) => {
      if (context.frontmatter?.type !== "worktrace-daily") return;
      if (this.observedDailyPreviews.has(element)) return;
      this.observedDailyPreviews.add(element);
      element.dataset.worktraceDailyPath = context.sourcePath;
      const hideEmbeddedProgressHeadings = (): void => {
        for (const heading of Array.from(
          element.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6"),
        )) {
          if (heading.textContent?.trim() !== "Progress log") continue;
          const textWalker = document.createTreeWalker(heading, NodeFilter.SHOW_TEXT);
          let textNode: Node | null;
          while ((textNode = textWalker.nextNode())) {
            if (textNode.textContent?.trim() === "Progress log") {
              textNode.textContent = "";
            }
          }
          heading.querySelector(".heading-collapse-indicator")?.remove();
          heading.style.display = "contents";
        }
        for (const button of Array.from(
          element.querySelectorAll<HTMLButtonElement>("button.worktrace-daily-progress"),
        )) {
          if (button.dataset.worktraceBound) continue;
          const taskId = button.dataset.taskId;
          if (!taskId) continue;
          button.dataset.worktraceBound = "true";
          button.addEventListener("click", () => {
            void this.openProgressForTask(taskId).catch((error: unknown) =>
              this.reportError("Could not open task progress", error),
            );
          });
        }
        for (const button of Array.from(
          element.querySelectorAll<HTMLButtonElement>("button.worktrace-daily-add-subtask"),
        )) {
          if (button.dataset.worktraceBound) continue;
          const taskId = button.dataset.taskId;
          if (!taskId) continue;
          button.dataset.worktraceBound = "true";
          button.addEventListener("click", () => {
            void this.findTask(taskId)
              .then((parent) => {
                if (!parent) throw new Error(`Task not found: ${taskId}`);
                this.openCreateSubtaskModal(parent, () => {
                  const path = element.dataset.worktraceDailyPath;
                  if (path) {
                    void this.refreshDailyNote(path).catch((error: unknown) =>
                      this.reportError("Could not refresh today's work log", error),
                    );
                  }
                });
              })
              .catch((error: unknown) => this.reportError("Could not create subtask", error));
          });
        }
      };
      hideEmbeddedProgressHeadings();

      const observer = new MutationObserver(() => {
        hideEmbeddedProgressHeadings();
      });
      observer.observe(element, { childList: true, subtree: true });
      const cleanupInterval = window.setInterval(() => {
        if (element.isConnected) return;
        observer.disconnect();
        window.clearInterval(cleanupInterval);
      }, 1_000);
      this.register(() => {
        observer.disconnect();
        window.clearInterval(cleanupInterval);
      });
    });
    this.registerMarkdownCodeBlockProcessor("worktrace-weekly-actions", (_source, element, context) => {
      this.renderWeeklyActions(element, context.sourcePath);
    });
    this.registerEditorSuggest(new WorkTraceTaskSuggest(
      this.app,
      () => normalizePath(this.settings.weeksFolder.trim()),
      () => this.loadTaskLinkSuggestions(),
    ));
    this.registerDomEvent(window, "focus", () => {
      void this.syncReminders(false);
    });
    this.configureSyncTimer();
    this.app.workspace.onLayoutReady(() => {
      void this.ensureTaskOverview()
        .then(() => this.migrateTaskFolders())
        .then(() => this.migrateTemporaryWorkTasks())
        .then(() => this.migrateTaskFileNames())
        .then(() => this.migrateLegacySubtasks())
        .then(() => this.migrateLegacySubtaskArchive())
        .then(() => this.reconcileTaskArchive())
        .then(() => this.ensureCalendarNotes())
        .then(() => this.checkWeeklySummaryRefresh())
        .then(() => {
          if (existsSync(this.bridgeExecutablePath)) return this.syncReminders(false);
        })
        .catch((error: unknown) => this.reportError("Could not prepare WorkTrace notes", error));
      void this.checkDailyLogReminder().catch((error: unknown) =>
        this.reportError("Could not check the daily log reminder", error),
      );
    });
    this.registerInterval(window.setInterval(() => {
      void this.ensureCalendarNotes()
        .then(() => this.checkWeeklySummaryRefresh())
        .catch((error: unknown) =>
          this.reportError("Could not prepare scheduled work notes and summary", error),
      );
      void this.checkDailyLogReminder().catch((error: unknown) =>
        this.reportError("Could not check the daily log reminder", error),
      );
    }, 60_000));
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
    if (this.helperUpdateInProgress) throw new Error("Wait for the WorkTrace Bridge update to finish.");
    const response = await this.bridge.request({ action: "lists" });
    return response.lists ?? [];
  }

  async toggleDailySystemNotifications(): Promise<void> {
    if (this.settings.useSystemNotifications) {
      this.settings.useSystemNotifications = false;
      await this.saveSettings();
      new Notice("WorkTrace will use in-app notices. macOS notification permission remains unchanged.");
      return;
    }

    if (!("Notification" in window)) {
      new Notice("System notifications are unavailable in this Obsidian environment.");
      return;
    }
    try {
      const permission = await window.Notification.requestPermission();
      if (permission === "granted") {
        this.settings.useSystemNotifications = true;
        await this.saveSettings();
        new Notice("WorkTrace system notifications enabled.");
      } else {
        new Notice("System notification permission was not granted; WorkTrace will use an in-app notice.");
      }
    } catch (error) {
      this.reportError("Could not request system notification permission", error);
    }
  }

  private async checkDailyLogReminder(now = new Date()): Promise<void> {
    if (!this.settings.dailyLogReminderEnabled) return;
    if (!shouldSendDailyLogReminder(
      now,
      this.settings.dailyLogReminderTime,
      this.settings.lastDailyReminderDate,
    )) return;

    const date = localDateKey(now);
    const nextSettings = { ...this.settings, lastDailyReminderDate: date };
    await this.saveData(nextSettings);
    this.settings = nextSettings;

    const message = "Workday wrap-up: fill in today's WorkTrace work log.";
    if (
      this.settings.useSystemNotifications &&
      "Notification" in window &&
      window.Notification.permission === "granted"
    ) {
      try {
        const notification = new window.Notification("WorkTrace", { body: message });
        notification.onclick = () => {
          window.focus();
          void this.openDailyNote(now).catch((error: unknown) =>
            this.reportError("Could not open today's work log", error),
          );
          notification.close();
        };
        return;
      } catch (error) {
        this.reportError("System notification failed; falling back to an in-app notice", error);
      }
    }
    new Notice(message, 15_000);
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

  get pluginDirectoryPath(): string {
    const pluginDirectory = this.manifest.dir ??
      join(this.app.vault.configDir, "plugins", this.manifest.id);
    const vaultBasePath = this.app.vault.adapter instanceof FileSystemAdapter
      ? this.app.vault.adapter.getBasePath()
      : process.cwd();
    return resolve(vaultBasePath, pluginDirectory);
  }

  get bundledBridgeAppPath(): string {
    return join(this.pluginDirectoryPath, "WorkTraceBridge.app");
  }

  async checkForHelperUpdate(): Promise<void> {
    if (this.settings.bridgeExecutable.trim()) {
      throw new Error("Clear the custom bridge path first to update the bundled helper.");
    }
    if (this.syncInProgress || this.helperUpdateInProgress) {
      throw new Error("Wait for the current Reminders operation to finish before checking for updates.");
    }

    const release = await fetchLatestHelperRelease();
    const installedVersion = await readInstalledHelperVersion(this.bundledBridgeAppPath);
    if (!helperUpdateAvailable(installedVersion, release.version)) {
      new Notice(`WorkTrace Bridge is up to date (${installedVersion}).`);
      return;
    }
    new HelperUpdateConfirmModal(this.app, installedVersion, release.version, async () => {
      if (this.syncInProgress || this.helperUpdateInProgress) {
        new Notice("Wait for the current Reminders operation to finish before updating the helper.");
        return;
      }
      this.helperUpdateInProgress = true;
      try {
        await installHelperRelease(
          this.pluginDirectoryPath,
          this.bundledBridgeAppPath,
          release,
        );
        new Notice(`WorkTrace Bridge updated to ${release.version}.`);
      } catch (error) {
        this.reportError("Could not update WorkTrace Bridge", error);
      } finally {
        this.helperUpdateInProgress = false;
      }
    }).open();
  }

  private getViewActions(): WorkTraceViewActions {
    return {
      refresh: async () => this.loadItems(),
      create: () => this.openCreateModal(),
      toggleCompleted: async (item) => {
        await this.setTaskStatus(
          item,
          item.completed && item.taskKind === "temporary" ? "in-progress" : item.completed ? "planned" : "completed",
        );
        await this.syncReminders(true);
        await this.refreshBoard();
      },
      edit: async (item) => this.openEditModal(item),
      addProgress: async (item) => {
        await this.openProgressForTask(item.id);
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
      manageSubtasks: (item) => this.openSubtaskManager(item),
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

  private openCreateModal(
    onFinished?: () => void,
    defaultStatus: WorkItemStatus = "planned",
    defaultTaskKind: TaskKind = "long-term",
  ): void {
    new TaskModal(this.app, undefined, (input) => {
      void this.createItem(input)
        .then(() => onFinished?.())
        .catch((error: unknown) => this.reportError("Could not create work item", error));
    }, this.settings.projectNames, defaultStatus, defaultTaskKind).open();
  }

  private openEditModal(item: WorkItem, onFinished?: () => void): void {
    new TaskModal(this.app, item, (input) => {
      void this.updateItem(item, input)
        .then(() => onFinished?.())
        .catch((error: unknown) => this.reportError("Could not update work item", error));
    }, this.settings.projectNames).open();
  }

  async openProjectManager(): Promise<void> {
    const items = await this.loadItems();
    const projects = normalizeProjectNames([
      ...this.settings.projectNames,
      ...items.map((item) => item.project),
    ]);
    new ProjectManagerModal(this.app, projects, (changes) => this.saveProjectChanges(changes)).open();
  }

  private async saveProjectChanges(changes: ProjectChanges): Promise<void> {
    const renamed = new Map(changes.renamed);
    const removed = new Set(changes.removed);
    for (const item of await this.loadItems()) {
      const renamedProject = renamed.get(item.project);
      const nextProject = renamedProject ?? (removed.has(item.project) ? "" : item.project);
      if (nextProject === item.project) continue;
      await this.updateFrontmatter(item.filePath, (frontmatter) => {
        frontmatter.project = nextProject;
      });
    }
    this.settings.projectNames = changes.projects;
    await this.saveSettings();
    await this.refreshBoard();
  }

  private async rememberProject(project: string): Promise<void> {
    const projects = normalizeProjectNames([...this.settings.projectNames, project]);
    if (projects.length === this.settings.projectNames.length) return;
    this.settings.projectNames = projects;
    await this.saveSettings();
  }

  private openSubtaskManager(parent: WorkItem): void {
    let manager: SubtaskManagerModal;
    const refresh = (): void => {
      void manager.refresh().catch((error: unknown) =>
        this.reportError("Could not refresh subtasks", error),
      );
    };
    manager = new SubtaskManagerModal(this.app, parent.title, {
      load: async () => (await this.findTask(parent.id))?.subtasks ?? [],
      create: () => this.openCreateSubtaskModal(parent, refresh),
      edit: (subtask) => this.openEditSubtaskModal(parent, subtask, refresh),
      toggle: (subtask) => this.setSubtaskStatus(
        parent.id,
        subtask,
        subtask.completed ? "planned" : "completed",
      ),
      open: (subtask) => this.openSubtaskReference(parent, subtask),
    });
    manager.open();
  }

  private openCreateSubtaskModal(parent: WorkItem, onFinished: () => void): void {
    new SubtaskEditModal(this.app, undefined, (input) => {
      void this.createSubtask(parent, input)
        .then(onFinished)
        .catch((error: unknown) => this.reportError("Could not create subtask", error));
    }).open();
  }

  private openEditSubtaskModal(parent: WorkItem, subtask: WorkSubtask, onFinished: () => void): void {
    new SubtaskEditModal(this.app, subtask, (input) => {
      void this.updateSubtask(parent.id, subtask, input)
        .then(onFinished)
        .catch((error: unknown) => this.reportError("Could not update subtask", error));
    }).open();
  }

  private async createSubtask(parent: WorkItem, input: SubtaskInput): Promise<void> {
    const now = new Date().toISOString();
    const subtask: WorkSubtask = {
      id: crypto.randomUUID(),
      title: input.title,
      urgency: input.urgency,
      status: input.status,
      completed: input.status === "completed",
      details: input.details,
      statusHistory: [{ status: input.status, changedAt: now }],
    };
    await this.updateFrontmatter(parent.filePath, (frontmatter) => {
      frontmatter.subtasks = [...this.subtasksValue(frontmatter.subtasks), subtask];
      frontmatter.updatedAt = now;
    });
    await this.updateParentSubtaskLinks(parent.id);
  }

  private async updateSubtask(
    parentTaskId: string,
    subtask: WorkSubtask,
    input: SubtaskInput,
  ): Promise<void> {
    const parent = await this.findTask(parentTaskId);
    if (!parent) throw new Error(`Parent task not found: ${parentTaskId}`);
    const now = new Date().toISOString();
    const statusChanged = subtask.status !== input.status;
    await this.updateFrontmatter(parent.filePath, (frontmatter) => {
      frontmatter.subtasks = this.subtasksValue(frontmatter.subtasks).map((current) => {
        if (current.id !== subtask.id) return current;
        return {
          ...current,
          title: input.title,
          urgency: input.urgency,
          status: input.status,
          completed: input.status === "completed",
          details: input.details,
          statusHistory: current.status === input.status
            ? current.statusHistory
            : [...current.statusHistory, { status: input.status, changedAt: now }],
        };
      });
      frontmatter.updatedAt = now;
    });
    await this.updateParentSubtaskLinks(parentTaskId);
    if (statusChanged && (input.status === "in-progress" || input.status === "waiting")) {
      await this.ensureCalendarNotes(new Date(), true);
    }
  }

  private async setSubtaskStatus(
    parentTaskId: string,
    subtask: WorkSubtask,
    status: WorkItemStatus,
  ): Promise<void> {
    const parent = await this.findTask(parentTaskId);
    if (!parent) throw new Error(`Parent task not found: ${parentTaskId}`);
    const now = new Date().toISOString();
    const statusChanged = subtask.status !== status;
    await this.updateFrontmatter(parent.filePath, (frontmatter) => {
      frontmatter.subtasks = this.subtasksValue(frontmatter.subtasks).map((current) => {
        if (current.id !== subtask.id) return current;
        return {
          ...current,
          status,
          completed: status === "completed",
          statusHistory: current.status === status
            ? current.statusHistory
            : [...current.statusHistory, { status, changedAt: now }],
        };
      });
      frontmatter.updatedAt = now;
    });
    await this.updateParentSubtaskLinks(parentTaskId);
    if (statusChanged && (status === "in-progress" || status === "waiting")) {
      await this.ensureCalendarNotes(new Date(), true);
    }
  }

  private async findTask(id: string): Promise<WorkItem | undefined> {
    return (await this.loadItems()).find((item) => item.id === id);
  }

  private async updateTemporaryTaskDailyMetadata(
    taskId: string,
    status?: WorkItemStatus,
    urgency?: TaskUrgency,
  ): Promise<void> {
    const weeksFolder = normalizePath(this.settings.weeksFolder.trim());
    for (const file of this.app.vault.getMarkdownFiles()) {
      if (!file.path.startsWith(`${weeksFolder}/`)) continue;
      const contents = await this.app.vault.read(file);
      if (this.readFrontmatter(contents).type !== "worktrace-daily") continue;
      const entries = listManagedEntries(contents)
        .filter((entry) => entry.temporaryTaskId === taskId);
      if (entries.length === 0) continue;
      await this.app.vault.process(file, (markdown) =>
        entries.reduce((updated, entry) => {
          let next = updated;
          if (status) next = setManagedEntryStatus(next, entry.id, status);
          if (urgency) next = setManagedEntryUrgency(next, entry.id, urgency);
          return next;
        }, markdown),
      );
    }
  }

  private async openSubtaskReference(parent: WorkItem, subtask: WorkSubtask): Promise<void> {
    const target = `${parent.filePath.replace(/\.md$/, "")}#^${subtaskBlockId(subtask.id)}`;
    await this.app.workspace.openLinkText(target, "", true);
  }

  private async updateParentSubtaskLinks(parentTaskId: string): Promise<void> {
    const parent = await this.findTask(parentTaskId);
    if (!parent) return;
    const lines = parent.subtasks.map((subtask) => {
      const checkbox = subtask.completed ? "x" : " ";
      const status = this.statusLabel(subtask.status);
      const block = subtaskBlockId(subtask.id);
      const line = `- [${checkbox}] ${subtask.title} — ${status} ^${block}`;
      const details = subtask.details.trim();
      return details
        ? `${line}\n${details.split(/\r?\n/).map((detail) => `  > ${detail}`).join("\n")}`
        : line;
    });
    const file = this.app.vault.getAbstractFileByPath(parent.filePath);
    if (!(file instanceof TFile)) return;
    await this.app.vault.process(file, (contents) =>
      replaceManagedBlock(
        contents,
        "## Subtasks",
        "<!-- worktrace-subtasks:start -->",
        "<!-- worktrace-subtasks:end -->",
        lines.join("\n"),
      ),
    );
  }

  private async openProgressForTask(taskId: string): Promise<void> {
    const parents = await this.loadItems();
    const parent = parents.find((item) => item.id === taskId || item.subtasks.some((subtask) => subtask.id === taskId));
    if (!parent) throw new Error(`Task not found: ${taskId}`);
    const subtask = parent.subtasks.find((item) => item.id === taskId);
    const file = this.app.vault.getAbstractFileByPath(parent.filePath);
    if (!(file instanceof TFile)) throw new Error(`Task note not found: ${parent.filePath}`);
    const allEntries = listProgressEntries(await this.app.vault.read(file));
    const targets: ProgressTarget[] = [
      {
        id: parent.id,
        label: `整体任务：${parent.title}`,
        entries: allEntries.filter((entry) => !entry.includes(" — 子任务「")),
      },
      ...parent.subtasks.map((item) => ({
        id: item.id,
        label: `子任务：${item.title}`,
        entries: subtaskProgressEntries(allEntries, item.title),
      })),
    ];
    new ProgressModal(this.app, targets, subtask?.id ?? parent.id, file.path, (targetId, { text }) => {
      const selectedSubtask = parent.subtasks.find((item) => item.id === targetId);
      const progress = selectedSubtask ? `子任务「${selectedSubtask.title}」：${text}` : text;
      void this.addProgress(file, progress).catch((error: unknown) =>
        this.reportError("Could not add progress", error),
      );
    }).open();
  }

  private async createItem(
    input: {
      title: string;
      project: string;
      dueDate: string;
      status: WorkItemStatus;
      urgency: TaskUrgency;
      taskKind: TaskKind;
    },
  ): Promise<string> {
    if (temporaryTaskDueDateMissing(input.taskKind, input.dueDate)) {
      throw new Error("限期任务需要设置计划截止日期。");
    }
    const status = normalizeTaskStatus(input.taskKind, input.status);
    const folder = this.taskFolder(input.taskKind);
    await this.ensureFolder(folder);
    const id = crypto.randomUUID();
    const filePath = normalizePath(`${folder}/${taskFileName(input.title, id)}`);
    const timestamp = formatLocalDate();
    const now = new Date().toISOString();
    const file = await this.app.vault.create(filePath, getTaskMarkdown(input.title, timestamp));
    await this.updateFrontmatter(file.path, (frontmatter) => {
      frontmatter.worktraceId = id;
      frontmatter.title = input.title;
      frontmatter.project = input.project;
      frontmatter.dueDate = input.dueDate;
      frontmatter.taskKind = input.taskKind;
      frontmatter.urgency = input.urgency;
      frontmatter.status = status;
      frontmatter.completed = status === "completed";
      if (status === "completed") frontmatter.completedAt = now;
      frontmatter.statusHistory = [{
        status,
        changedAt: now,
      }];
      frontmatter.reminderList = this.settings.selectedReminderListName;
      frontmatter.reminderSource = this.settings.selectedReminderSourceName;
      frontmatter.reminderCalendarIdentifier = this.settings.selectedReminderCalendarIdentifier;
      frontmatter.linkedToReminder = false;
      frontmatter.createdAt = now;
      frontmatter.updatedAt = now;
    });
    if (status === "completed") {
      await this.setTaskArchiveState(
        { filePath: file.path, title: input.title, id, taskKind: input.taskKind },
        true,
      );
    }
    await this.rememberProject(input.project);
    new Notice("Work item created in Obsidian.");
    if (input.taskKind === "temporary") {
      await this.ensureCalendarNotes(new Date(), true);
    }
    await this.syncReminders(true);
    await this.refreshBoard();
    return id;
  }

  private async updateItem(
    item: WorkItem,
    input: {
      title: string;
      project: string;
      dueDate: string;
      status: WorkItemStatus;
      urgency: TaskUrgency;
      taskKind: TaskKind;
    },
  ): Promise<void> {
    if (temporaryTaskDueDateMissing(input.taskKind, input.dueDate)) {
      throw new Error("限期任务需要设置计划截止日期。");
    }
    const status = normalizeTaskStatus(input.taskKind, input.status);
    const statusChanged = item.status !== status;
    const now = new Date().toISOString();
    await this.updateFrontmatter(item.filePath, (frontmatter) => {
      const wasCompleted = frontmatter.completed === true || frontmatter.status === "completed";
      frontmatter.title = input.title;
      frontmatter.project = input.project;
      frontmatter.dueDate = input.dueDate;
      frontmatter.urgency = input.urgency;
      frontmatter.taskKind = input.taskKind;
      if (frontmatter.status !== status) {
        frontmatter.statusHistory = [
          ...this.statusHistoryValue(frontmatter.statusHistory),
          { status, changedAt: now },
        ];
      }
      frontmatter.status = status;
      frontmatter.completed = status === "completed";
      if (status === "completed" && !wasCompleted) frontmatter.completedAt = now;
      frontmatter.updatedAt = now;
    });
    await this.rememberProject(input.project);
    const file = this.app.vault.getAbstractFileByPath(item.filePath);
    if (file instanceof TFile) {
      await this.app.vault.process(file, (contents) =>
        contents.replace(/^# .*$/m, () => `# ${input.title}`),
      );
    }
    await this.renameTaskFile(item.filePath, input.title, item.id, input.taskKind, status === "completed");
    if (input.taskKind === "temporary") {
      await this.updateTemporaryTaskDailyMetadata(item.id, undefined, input.urgency);
    }
    if (statusChanged && (status === "in-progress" || status === "waiting")) {
      await this.ensureCalendarNotes(new Date(), true);
    }
    await this.syncReminders(true);
    await this.refreshBoard();
  }

  private async addProgress(file: TFile, text: string): Promise<void> {
    const time = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(new Date());
    const entry = `${formatLocalDate()} ${time} — ${text}`;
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

  private async migrateLegacyFolder(oldPath: string, newPath: string): Promise<void> {
    const source = this.app.vault.getAbstractFileByPath(oldPath);
    if (!(source instanceof TFolder)) return;
    const destination = this.app.vault.getAbstractFileByPath(newPath);
    if (!destination) {
      await this.app.fileManager.renameFile(source, newPath);
      return;
    }
    if (!(destination instanceof TFolder)) {
      new Notice(`Could not migrate ${oldPath}: ${newPath} already exists and is not a folder.`);
      return;
    }

    const conflicts: string[] = [];
    const moveChildren = async (folder: TFolder, relativePath: string): Promise<void> => {
      for (const child of [...folder.children]) {
        const relative = relativePath ? `${relativePath}/${child.name}` : child.name;
        const target = normalizePath(`${newPath}/${relative}`);
        const existing = this.app.vault.getAbstractFileByPath(target);
        if (existing) {
          if (child instanceof TFolder && existing instanceof TFolder) {
            await moveChildren(child, relative);
          } else {
            conflicts.push(target);
          }
          continue;
        }
        await this.app.fileManager.renameFile(child, target);
      }
    };
    await moveChildren(source, "");
    if (conflicts.length > 0) {
      new Notice(`Some old WorkTrace files were not moved because the destination already exists: ${conflicts.join(", ")}`, 10_000);
    }
  }

  private taskFolder(kind: TaskKind): string {
    const root = normalizePath(this.settings.tasksFolder.trim());
    if (!root) throw new Error("Set a task folder in WorkTrace settings.");
    return normalizePath(`${root}/${taskKindFolderName(kind)}`);
  }

  private taskArchiveFolder(kind: TaskKind): string {
    const root = normalizePath(this.settings.tasksFolder.trim());
    if (!root) throw new Error("Set a task folder in WorkTrace settings.");
    return normalizePath(taskArchiveFolderPath(root, kind));
  }

  private async migrateTaskFolders(): Promise<void> {
    const root = normalizePath(this.settings.tasksFolder.trim());
    if (!root) throw new Error("Set a task folder in WorkTrace settings.");
    await this.ensureFolder(this.taskFolder("long-term"));
    const legacyTemporaryFolder = normalizePath(`${root}/临时任务`);
    const legacyTemporary = this.app.vault.getAbstractFileByPath(legacyTemporaryFolder);
    if (legacyTemporary instanceof TFolder) {
      await this.migrateLegacyFolder(legacyTemporaryFolder, this.taskFolder("temporary"));
      const remainingLegacyFolder = this.app.vault.getAbstractFileByPath(legacyTemporaryFolder);
      if (remainingLegacyFolder instanceof TFolder) {
        await this.removeEmptyFolders(remainingLegacyFolder);
      }
    }
    await this.ensureFolder(this.taskFolder("temporary"));

    const overviewPath = normalizePath(`${root}/任务总览.md`);
    const legacyFiles = this.app.vault.getMarkdownFiles().filter((file) =>
      file.path.startsWith(`${root}/`) &&
      !file.path.startsWith(`${root}/长期任务/`) &&
      !file.path.startsWith(`${root}/限期任务/`) &&
      !file.path.startsWith(`${root}/临时任务/`) &&
      !file.path.startsWith(`${root}/.archive/`) &&
      !file.path.startsWith(`${root}/已完成/`) &&
      file.path !== overviewPath
    );
    for (const file of legacyFiles) {
      const contents = await this.app.vault.read(file);
      const frontmatter = this.readFrontmatter(contents);
      const id = this.stringValue(frontmatter.worktraceId);
      const title = this.stringValue(frontmatter.title);
      if (!id || !title || this.stringValue(frontmatter.parentTaskId)) continue;
      const kind = frontmatter.taskKind === "temporary" ? "temporary" : "long-term";
      await this.moveTaskFileToKind(file.path, title, id, kind);
    }

    for (const file of this.app.vault.getMarkdownFiles()) {
      if (
        !file.path.startsWith(`${root}/长期任务/`) &&
        !file.path.startsWith(`${root}/限期任务/`) &&
        !file.path.startsWith(`${root}/临时任务/`)
      ) continue;
      if (file.path.startsWith(`${root}/.archive/`)) continue;
      const frontmatter = this.readFrontmatter(await this.app.vault.read(file));
      const id = this.stringValue(frontmatter.worktraceId);
      const title = this.stringValue(frontmatter.title);
      if (!id || !title || this.stringValue(frontmatter.parentTaskId)) continue;
      const kind = file.path.startsWith(`${root}/长期任务/`) ? "long-term" : "temporary";
      if (frontmatter.taskKind !== kind) {
        await this.updateFrontmatter(file.path, (properties) => {
          properties.taskKind = kind;
        });
      }
      await this.moveTaskFileToKind(file.path, title, id, kind);
    }
  }

  private async migrateTemporaryWorkTasks(): Promise<void> {
    const root = normalizePath(this.settings.weeksFolder.trim());
    if (!root) return;
    const existingIds = new Set((await this.loadItems()).map((item) => item.id));
    const entriesByTaskId = new Map<string, {
      date: string;
      entry: NonNullable<ReturnType<typeof getManagedEntry>>;
      carried: boolean;
    }>();

    for (const file of this.app.vault.getMarkdownFiles()) {
      if (!file.path.startsWith(`${root}/`)) continue;
      const contents = await this.app.vault.read(file);
      const frontmatter = this.readFrontmatter(contents);
      if (frontmatter.type !== "worktrace-daily") continue;
      const date = this.stringValue(frontmatter.date) || file.basename;
      for (const entry of listManagedEntries(contents)) {
        if (!entry.temporaryTaskId) continue;
        const details = getManagedEntry(contents, entry.id);
        if (!details) continue;
        const current = entriesByTaskId.get(entry.temporaryTaskId);
        const sourceLine = contents.split(/\r?\n/).find((line) =>
          line.includes(`<!-- worktrace-entry:${entry.id} -->`)
        ) ?? "";
        const carried = /<!-- worktrace-temp-carry:[a-f0-9-]+ -->/i.test(sourceLine);
        if (
          !current ||
          (current.carried && !carried) ||
          (current.carried === carried && date >= current.date)
        ) {
          entriesByTaskId.set(entry.temporaryTaskId, { date, entry: details, carried });
        }
      }
    }

    const folder = this.taskFolder("temporary");
    await this.ensureFolder(folder);
    for (const [id, { date, entry }] of entriesByTaskId) {
      if (existingIds.has(id)) continue;
      const title = entry.title.trim();
      if (!title) continue;
      const filePath = normalizePath(`${folder}/${taskFileName(title, id)}`);
      if (this.app.vault.getAbstractFileByPath(filePath)) {
        new Notice(`Could not import deadline-bound work “${title}”: ${filePath} already exists.`, 10_000);
        continue;
      }
      const importedStatus = entry.status ?? "in-progress";
      const status = importedStatus === "planned" ? "in-progress" : importedStatus;
      const file = await this.app.vault.create(
        filePath,
        getTaskMarkdown(title, formatLocalDate(new Date(`${date}T12:00:00`))),
      );
      await this.updateFrontmatter(file.path, (frontmatter) => {
        frontmatter.worktraceId = id;
        frontmatter.taskKind = "temporary";
        frontmatter.title = title;
        frontmatter.project = "";
        frontmatter.dueDate = "";
        frontmatter.urgency = entry.urgency ?? "medium";
        frontmatter.status = status;
        frontmatter.completed = status === "completed";
        frontmatter.statusHistory = [{
          status,
          changedAt: new Date(`${date}T12:00:00`).toISOString(),
        }];
        frontmatter.reminderList = this.settings.selectedReminderListName;
        frontmatter.reminderSource = this.settings.selectedReminderSourceName;
        frontmatter.reminderCalendarIdentifier = this.settings.selectedReminderCalendarIdentifier;
        frontmatter.linkedToReminder = false;
        frontmatter.createdAt = new Date(`${date}T12:00:00`).toISOString();
        frontmatter.updatedAt = new Date().toISOString();
      });
      if (entry.content || entry.id) {
        await this.app.vault.process(file, (contents) =>
          upsertDailyWorkProgress(
            contents,
            entry.id,
            `${date} — ${title}${entry.content ? `\n${entry.content}` : ""}`,
          ),
        );
      }
    }
  }

  private async moveTaskFileToKind(
    filePath: string,
    title: string,
    id: string,
    kind: TaskKind,
  ): Promise<void> {
    const target = normalizePath(`${this.taskFolder(kind)}/${taskFileName(title, id)}`);
    if (target === filePath) return;
    const existing = this.app.vault.getAbstractFileByPath(target);
    if (existing) {
      new Notice(`Could not move task to ${target}: a file with that name already exists.`, 10_000);
      return;
    }
    const file = this.app.vault.getAbstractFileByPath(filePath);
    if (!(file instanceof TFile)) return;
    await this.app.fileManager.renameFile(file, target);
    await this.updateFrontmatter(target, (frontmatter) => {
      frontmatter.taskKind = kind;
    });
  }

  private async ensureTaskOverview(): Promise<TFile> {
    const folder = normalizePath(this.settings.tasksFolder.trim());
    if (!folder) throw new Error("Set a task folder in WorkTrace settings.");
    await this.ensureFolder(folder);
    const path = normalizePath(`${folder}/任务总览.md`);
    const existing = this.app.vault.getAbstractFileByPath(path);
    if (existing instanceof TFile) {
      await this.app.vault.process(existing, (contents) => contents
        .replaceAll("长期任务与临时任务；临时任务", "长期任务与限期任务；限期任务")
        .replaceAll("长期任务与短期任务；短期任务", "长期任务与限期任务；限期任务")
        .replaceAll(
          "已完成任务会归档到 `.archive/tasks/`，可在下方归档列表中重新打开或删除。",
          "已完成任务会移动到 `已完成/` 下对应分类，可在下方“已完成”列表中重新打开或删除。",
        ));
      return existing;
    }
    return this.app.vault.create(
      path,
      `# WorkTrace 任务总览\n\n通过下方两个任务表格分别管理长期任务与限期任务；限期任务记录计划截止日期，并同步到 Apple 提醒事项；完成后记录实际完成日期。已完成任务会移动到 \`已完成/\` 下对应分类，可在下方“已完成”列表中重新打开或删除。\n\n\`\`\`worktrace-tasks\n\`\`\`\n`,
    );
  }

  private async migrateTaskFileNames(): Promise<void> {
    const parents = (await this.loadItems()).filter((parent) => !parent.archived);
    for (const parent of parents) {
      await this.renameTaskFile(parent.filePath, parent.title, parent.id, parent.taskKind);
      const current = await this.findTask(parent.id);
      if (!current) continue;
      const file = this.app.vault.getAbstractFileByPath(current.filePath);
      if (file instanceof TFile) {
        await this.app.vault.process(file, (contents) =>
          ensureActionCodeBlock(contents, "worktrace-task-actions"),
        );
      }
    }
  }

  private async reconcileTaskArchive(): Promise<void> {
    for (const item of await this.loadItems()) {
      if (item.completed) {
        await this.updateFrontmatter(item.filePath, (frontmatter) => {
          if (this.timestampValue(frontmatter.completedAt)) return;
          frontmatter.completedAt =
            item.completedAt ||
            latestCompletionTimestamp(this.statusHistoryValue(frontmatter.statusHistory)) ||
            this.timestampValue(frontmatter.updatedAt) ||
            this.timestampValue(frontmatter.createdAt) ||
            new Date().toISOString();
        });
      }
      await this.setTaskArchiveState(item, item.completed);
    }
    const root = normalizePath(this.settings.tasksFolder.trim());
    const legacyArchive = this.app.vault.getAbstractFileByPath(`${root}/.archive`);
    if (legacyArchive instanceof TFolder) await this.removeEmptyFolders(legacyArchive);
  }

  private async migrateLegacySubtasks(): Promise<void> {
    const folder = normalizePath(this.settings.tasksFolder.trim());
    const parents = await this.loadItems();
    const parentsById = new Map(parents.map((parent) => [parent.id, parent]));
    const archiveFolder = normalizePath(`${folder}/已完成/子任务`);

    for (const file of this.app.vault.getMarkdownFiles()) {
      if (
        !file.path.startsWith(`${folder}/`) ||
        file.path.startsWith(`${folder}/.archive/`) ||
        file.path.startsWith(`${folder}/已完成/`)
      ) continue;
      const contents = await this.app.vault.read(file);
      const frontmatter = this.readFrontmatter(contents);
      const parentId = this.stringValue(frontmatter.parentTaskId);
      const id = this.stringValue(frontmatter.worktraceId);
      const title = this.stringValue(frontmatter.title);
      if (!parentId || !id || !title) continue;

      const parent = parentsById.get(parentId);
      if (!parent) {
        new Notice(`Could not migrate subtask “${title}”: parent task ${parentId} was not found.`, 10_000);
        continue;
      }

      const status = this.workItemStatusValue(frontmatter.status, frontmatter.completed === true);
      const subtask: WorkSubtask = {
        id,
        title,
        urgency: taskUrgencyValue(frontmatter.urgency),
        status,
        completed: status === "completed",
        details: this.legacySubtaskDetails(contents),
        statusHistory: this.statusHistoryValue(frontmatter.statusHistory),
      };
      await this.updateFrontmatter(parent.filePath, (parentFrontmatter) => {
        const existing = this.subtasksValue(parentFrontmatter.subtasks);
        if (!existing.some((item) => item.id === id)) {
          parentFrontmatter.subtasks = [...existing, subtask];
        }
      });

      await this.updateParentSubtaskLinks(parentId);
      await this.replaceLegacySubtaskLinks(file.path, parent.filePath, subtask);
      await this.ensureFolder(archiveFolder);
      const archivePath = normalizePath(`${archiveFolder}/${taskFileName(title, id)}`);
      if (this.app.vault.getAbstractFileByPath(archivePath)) {
        new Notice(`Imported subtask “${title}”, but its legacy note remains at ${file.path} because the archive name already exists.`);
      } else {
        await this.app.fileManager.renameFile(file, archivePath);
      }
    }

    const legacyFolder = this.app.vault.getAbstractFileByPath(`${folder}/子任务`);
    if (legacyFolder instanceof TFolder) await this.removeEmptyFolders(legacyFolder);
  }

  private async migrateLegacySubtaskArchive(): Promise<void> {
    const root = normalizePath(this.settings.tasksFolder.trim());
    const oldArchive = normalizePath(`${root}/.archive/subtasks`);
    const visibleArchive = normalizePath(`${root}/已完成/子任务`);
    const source = this.app.vault.getAbstractFileByPath(oldArchive);
    if (!(source instanceof TFolder)) return;
    await this.ensureFolder(normalizePath(`${root}/已完成`));
    await this.migrateLegacyFolder(oldArchive, visibleArchive);
    const remaining = this.app.vault.getAbstractFileByPath(oldArchive);
    if (remaining instanceof TFolder) await this.removeEmptyFolders(remaining);
  }

  private async removeEmptyFolders(folder: TFolder): Promise<void> {
    for (const child of [...folder.children]) {
      if (child instanceof TFolder) await this.removeEmptyFolders(child);
    }
    if (folder.children.length > 0) return;
    try {
      await this.app.vault.adapter.rmdir(folder.path, false);
      if (folder.parent) {
        const index = folder.parent.children.indexOf(folder);
        if (index >= 0) folder.parent.children.splice(index, 1);
      }
    } catch (error) {
      this.reportError(`Could not remove empty legacy folder ${folder.path}`, error);
    }
  }

  private legacySubtaskDetails(markdown: string): string {
    const frontmatterEnd = markdown.match(/^---\s*\n[\s\S]*?\n---\s*\n/);
    let body = frontmatterEnd ? markdown.slice(frontmatterEnd[0].length) : markdown;
    body = body.replace(/^# .*$(?:\r?\n)?/m, "");
    body = body.replace(
      /## Subtasks\s*<!-- worktrace-subtasks:start -->\s*<!-- worktrace-subtasks:end -->\s*/m,
      "",
    );
    return body.trim();
  }

  private async replaceLegacySubtaskLinks(
    oldFilePath: string,
    parentFilePath: string,
    subtask: WorkSubtask,
  ): Promise<void> {
    const oldTarget = oldFilePath.replace(/\.md$/, "");
    const parentTarget = parentFilePath.replace(/\.md$/, "");
    const newTarget = `${parentTarget}#^${subtaskBlockId(subtask.id)}`;
    for (const file of this.app.vault.getMarkdownFiles()) {
      if (file.path === oldFilePath) continue;
      await this.app.vault.process(file, (contents) => {
        const aliasedTarget = `[[${oldTarget}|`;
        const plainTarget = `[[${oldTarget}]]`;
        if (!contents.includes(aliasedTarget) && !contents.includes(plainTarget)) return contents;
        return contents
          .split(aliasedTarget).join(`[[${newTarget}|`)
          .split(plainTarget).join(`[[${newTarget}|${subtask.title}]]`);
      });
    }
  }

  private async renameTaskFile(
    filePath: string,
    title: string,
    id: string,
    taskKind: TaskKind,
    archived = false,
  ): Promise<void> {
    const targetFolder = archived ? this.taskArchiveFolder(taskKind) : this.taskFolder(taskKind);
    const target = normalizePath(`${targetFolder}/${taskFileName(title, id)}`);
    if (target === filePath) return;
    const existing = this.app.vault.getAbstractFileByPath(target);
    if (existing) {
      new Notice(`Could not rename task note to ${target}: a file with that name already exists.`);
      return;
    }
    const file = this.app.vault.getAbstractFileByPath(filePath);
    if (!(file instanceof TFile)) return;
    if (archived) await this.ensureFolder(targetFolder);
    await this.app.fileManager.renameFile(file, target);
  }

  private async setTaskArchiveState(
    item: Pick<WorkItem, "filePath" | "title" | "id" | "taskKind">,
    archived: boolean,
  ): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(item.filePath);
    if (!(file instanceof TFile)) throw new Error(`Task note not found: ${item.filePath}`);
    const targetFolder = archived ? this.taskArchiveFolder(item.taskKind) : this.taskFolder(item.taskKind);
    const target = normalizePath(`${targetFolder}/${taskFileName(item.title, item.id)}`);
    if (target === file.path) return;
    if (this.app.vault.getAbstractFileByPath(target)) {
      throw new Error(`Could not ${archived ? "archive" : "restore"} task “${item.title}”: ${target} already exists.`);
    }
    if (archived) await this.ensureFolder(targetFolder);
    await this.app.fileManager.renameFile(file, target);
  }

  private async renderTaskDashboard(element: HTMLElement): Promise<void> {
    const previousSectionStates = new Map<string, boolean>();
    for (const section of Array.from(
      element.querySelectorAll<HTMLDetailsElement>("details[data-worktrace-section]"),
    )) {
      const id = section.dataset.worktraceSection;
      if (id) previousSectionStates.set(id, section.open);
    }
    element.empty();
    element.addClass("worktrace-task-dashboard");
    const header = element.createDiv({ cls: "worktrace-dashboard-header" });
    header.createEl("strong", { text: "WorkTrace tasks" });
    const headerActions = header.createDiv({ cls: "worktrace-dashboard-header-actions" });
    const refreshDashboard = (): void => {
      void this.renderTaskDashboard(element).catch((error: unknown) =>
        this.reportError("Could not refresh task overview", error),
      );
    };
    const createLongTerm = headerActions.createEl("button", { text: "新增长期任务" });
    createLongTerm.addEventListener("click", () =>
      this.openCreateModal(refreshDashboard, "planned", "long-term"),
    );
    const createTemporary = headerActions.createEl("button", { text: "新增限期任务" });
    createTemporary.addEventListener("click", () =>
      this.openCreateModal(refreshDashboard, "in-progress", "temporary"),
    );
    const refresh = headerActions.createEl("button", { text: "Refresh" });
    refresh.addEventListener("click", refreshDashboard);

    const items = await this.loadItems();
    const longTermItems = items.filter((item) => !item.archived && item.taskKind === "long-term");
    this.renderTaskDashboardSection(
      element,
      "long-term",
      "长期任务",
      longTermItems,
      refreshDashboard,
      "暂无任务。",
      previousSectionStates.get("long-term") ?? true,
      "long-term",
    );
    const temporaryItems = items.filter((item) => !item.archived && item.taskKind === "temporary");
    this.renderTaskDashboardSection(
      element,
      "temporary",
      "限期任务",
      temporaryItems,
      refreshDashboard,
      "暂无任务。",
      previousSectionStates.get("temporary") ?? true,
      "temporary",
    );
    const archivedItems = items.filter((item) => item.archived);
    const completedSection = element.createEl("details", { cls: "worktrace-dashboard-section" });
    completedSection.dataset.worktraceSection = "completed";
    completedSection.open = previousSectionStates.get("completed") ?? false;
    completedSection.createEl("summary", { text: `已完成 (${archivedItems.length})` });
    const completedContent = completedSection.createDiv({ cls: "worktrace-dashboard-section-content" });
    if (archivedItems.length === 0) {
      completedContent.createEl("p", { text: "暂无已完成任务。", cls: "worktrace-empty" });
    } else {
      for (const taskKind of ["long-term", "temporary"] as const) {
        const groupItems = archivedItems.filter((item) => item.taskKind === taskKind);
        if (groupItems.length === 0) continue;
        const group = completedContent.createDiv({ cls: "worktrace-dashboard-completed-group" });
        group.createEl("h4", {
          text: `${taskKind === "temporary" ? "限期任务" : "长期任务"} (${groupItems.length})`,
        });
        this.renderTaskDashboardItems(
          group,
          groupItems,
          element,
          refreshDashboard,
          "暂无已完成任务。",
          taskKind,
        );
      }
    }
  }

  private renderTaskDashboardSection(
    container: HTMLElement,
    id: string,
    title: string,
    items: WorkItem[],
    refreshDashboard: () => void,
    emptyMessage: string,
    open: boolean,
    taskKind: TaskKind,
  ): void {
    const section = container.createEl("details", { cls: "worktrace-dashboard-section" });
    section.dataset.worktraceSection = id;
    section.open = open;
    section.createEl("summary", { text: `${title} (${items.length})` });
    const sectionContent = section.createDiv({ cls: "worktrace-dashboard-section-content" });
    this.renderTaskDashboardItems(
      sectionContent,
      items,
      container,
      refreshDashboard,
      emptyMessage,
      taskKind,
    );
  }

  private renderTaskDashboardItems(
    container: HTMLElement,
    items: WorkItem[],
    dashboard: HTMLElement,
    refreshDashboard: () => void,
    emptyMessage: string,
    taskKind: TaskKind,
  ): void {
    if (items.length === 0) {
      container.createEl("p", { text: emptyMessage, cls: "worktrace-empty" });
      return;
    }
    const columns = container.createDiv({
      cls: `worktrace-dashboard-columns worktrace-dashboard-columns-${taskKind}`,
    });
    columns.createSpan({ text: "任务" });
    columns.createSpan({ text: "状态" });
    if (taskKind === "temporary") {
      columns.createSpan({ text: "计划截止日期" });
      columns.createSpan({ text: "实际完成" });
    }
    columns.createSpan({ text: "紧急度" });
    columns.createSpan({ text: "操作" });
    for (const item of items) {
      const row = container.createDiv({
        cls: `worktrace-dashboard-item worktrace-dashboard-item-${taskKind}`,
      });
      const taskCell = row.createDiv({ cls: "worktrace-dashboard-task-cell" });
      const checkbox = taskCell.createEl("input", { type: "checkbox" });
      checkbox.checked = item.completed;
      checkbox.setAttribute(
        "aria-label",
        item.archived ? "Reopen archived task" : item.completed ? "Reopen task" : "Complete task",
      );
      checkbox.addEventListener("change", () => {
        void (async () => {
          await this.setTaskStatus(
            item,
            item.completed && item.taskKind === "temporary" ? "in-progress" : item.completed ? "planned" : "completed",
          );
          await this.syncReminders(true);
          await this.renderTaskDashboard(dashboard);
        })().catch((error: unknown) =>
          this.reportError("Could not update task", error),
        );
      });
      const title = taskCell.createEl("button", { text: item.title, cls: "worktrace-dashboard-title" });
      title.addEventListener("click", () => {
        void this.app.workspace.openLinkText(item.filePath, "", true).catch((error: unknown) =>
          this.reportError("Could not open task note", error),
        );
      });
      row.createSpan({
        text: this.statusLabel(item.status),
        cls: "worktrace-dashboard-status worktrace-dashboard-status-cell",
        attr: { "data-label": "状态" },
      });
      if (taskKind === "temporary") {
        row.createSpan({
          text: item.dueDate || (item.archived ? "—" : "需设置期限"),
          cls: `worktrace-dashboard-due-date worktrace-dashboard-date-cell${item.dueDate ? "" : " worktrace-warning"}`,
          attr: { "data-label": "计划截止日期" },
        });
        row.createSpan({
          text: item.completed ? this.dashboardDateLabel(item.completedAt) : "—",
          cls: "worktrace-dashboard-completion-date worktrace-dashboard-date-cell",
          attr: { "data-label": "实际完成" },
        });
      }
      row.createSpan({
        text: this.urgencyIcon(item.urgency),
        cls: `worktrace-urgency-icon worktrace-urgency-${item.urgency} worktrace-dashboard-urgency-cell`,
        attr: { "aria-label": this.urgencyLabel(item.urgency) },
        title: this.urgencyLabel(item.urgency),
      });
      const actions = row.createDiv({ cls: "worktrace-item-actions" });
      const edit = actions.createEl("button", { text: "Edit" });
      edit.addEventListener("click", () => this.openEditModal(item, refreshDashboard));
      const subtasks = actions.createEl("button", { text: "Subtasks" });
      subtasks.addEventListener("click", () => this.openSubtaskManager(item));
      const remove = actions.createEl("button", { text: "删除" });
      remove.setAttribute("aria-label", `删除任务：${item.title}`);
      remove.addEventListener("click", () => {
        new DeleteTaskConfirmModal(this.app, item.title, async () => {
          await this.deleteTask(item.id);
          new Notice("Task moved to Obsidian trash. Its Apple Reminder was not deleted.");
          await this.refreshBoard();
          try {
            await this.renderTaskDashboard(dashboard);
          } catch (error) {
            this.reportError("Could not refresh task overview", error);
          }
        }).open();
      });
    }
  }

  private dashboardDateLabel(value: string | undefined): string {
    if (!value) return "—";
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "—" : localDateKey(date);
  }

  private async renderTaskPageActions(element: HTMLElement, filePath: string): Promise<void> {
    const item = (await this.loadItems()).find((task) => task.filePath === filePath);
    if (!item) return;
    const actions = element.createDiv({ cls: "worktrace-document-actions" });
    const addSubtask = actions.createEl("button", { text: "添加子任务" });
    addSubtask.addEventListener("click", () => this.openSubtaskManager(item));

    const addProgress = actions.createEl("button", { text: "记录进展" });
    addProgress.addEventListener("click", () => {
      void this.openProgressForTask(item.id).catch((error: unknown) =>
        this.reportError("Could not open progress log", error),
      );
    });

    const addOutcome = actions.createEl("button", { text: "填写结果" });
    addOutcome.addEventListener("click", () =>
      this.openDocumentEntryModal(item.filePath, "## Outcome", "填写任务结果", "填写最终结果、影响或结论"),
    );

    const openToday = actions.createEl("button", { text: "打开今日记录" });
    openToday.addEventListener("click", () => {
      void this.openDailyNote(new Date()).catch((error: unknown) =>
        this.reportError("Could not open today's work log", error),
      );
    });

    const urgencyRow = element.createDiv({ cls: "worktrace-task-urgency-row" });
    const urgency = urgencyRow.createSpan({
      cls: `worktrace-urgency-label worktrace-urgency-${item.urgency}`,
      attr: { "aria-label": this.urgencyLabel(item.urgency) },
      title: this.urgencyLabel(item.urgency),
    });
    urgency.createSpan({ text: "●", cls: "worktrace-urgency-icon" });
    urgency.createSpan({ text: this.urgencyLabel(item.urgency) });
  }

  private renderDailyActions(element: HTMLElement, sourcePath: string): void {
    element.addClass("worktrace-document-actions");
    const newLongTermTask = element.createEl("button", { text: "新增长期任务" });
    newLongTermTask.addEventListener("click", () =>
      this.openCreateModal(undefined, "planned", "long-term"),
    );
    const newShortTermTask = element.createEl("button", { text: "新增限期任务" });
    newShortTermTask.addEventListener("click", () =>
      this.openCreateModal(undefined, "in-progress", "temporary"),
    );
    element.dataset.worktraceDailySource = sourcePath;
  }

  private openDailyEntryManager(filePath: string, heading: string): void {
    let manager: DocumentEntryManagerModal;
    manager = new DocumentEntryManagerModal(
      this.app,
      `管理${heading.replace(/^##\s*/, "")}`,
      async () => {
        const file = this.app.vault.getAbstractFileByPath(filePath);
        if (!(file instanceof TFile)) throw new Error(`Note not found: ${filePath}`);
        const markdown = await this.app.vault.read(file);
        return listManagedEntries(markdown)
          .filter((entry) => entry.section === heading.replace(/^##\s*/, ""))
          .map((entry) => {
            const details = getManagedEntry(markdown, entry.id);
            return {
              ...entry,
              title: details?.title ?? entry.label,
              content: details?.content ?? "",
              time: entry.label.match(/^\d{1,2}:\d{2}/)?.[0],
            };
          });
      },
      async (entry) => this.deleteDailyEntry(filePath, entry.id),
      async (entry, urgency) => this.updateManagedEntryUrgency(filePath, entry.id, urgency),
      async (entry, status) => this.updateManagedEntryStatus(filePath, entry.id, status),
      (entry) => {
        void this.openEditDailyEntryContentModal(filePath, entry.id, () => void manager.refresh())
          .catch((error: unknown) => this.reportError("Could not edit daily entry content", error));
      },
      filePath,
    );
    manager.open();
  }

  private async updateManagedEntryUrgency(
    filePath: string,
    entryId: string,
    urgency: TaskUrgency,
  ): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(filePath);
    if (!(file instanceof TFile)) throw new Error(`Note not found: ${filePath}`);
    await this.app.vault.process(file, (contents) => setManagedEntryUrgency(contents, entryId, urgency));
    const entry = getManagedEntry(await this.app.vault.read(file), entryId);
    if (entry?.temporaryTaskId) {
      const task = await this.findTask(entry.temporaryTaskId);
      if (task?.taskKind === "temporary") {
        await this.updateFrontmatter(task.filePath, (frontmatter) => {
          frontmatter.urgency = urgency;
          frontmatter.updatedAt = new Date().toISOString();
        });
        await this.updateTemporaryTaskDailyMetadata(task.id, undefined, urgency);
        await this.syncReminders(true);
      }
    }
  }

  private async updateManagedEntryStatus(
    filePath: string,
    entryId: string,
    status: WorkItemStatus,
  ): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(filePath);
    if (!(file instanceof TFile)) throw new Error(`Note not found: ${filePath}`);
    await this.app.vault.process(file, (contents) => setManagedEntryStatus(contents, entryId, status));
    const entry = getManagedEntry(await this.app.vault.read(file), entryId);
    if (entry?.temporaryTaskId) {
      const task = await this.findTask(entry.temporaryTaskId);
      if (task?.taskKind === "temporary") {
        await this.setTaskStatus(task, status);
        await this.syncReminders(true);
      }
    }
  }

  private async openEditDailyEntryContentModal(
    filePath: string,
    entryId: string,
    onSaved?: () => void,
  ): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(filePath);
    if (!(file instanceof TFile)) throw new Error(`Note not found: ${filePath}`);
    const entry = getManagedEntry(await this.app.vault.read(file), entryId);
    if (!entry || (entry.section !== "工作记录" && entry.section !== "临时工作与协作")) {
      throw new Error("This is not a WorkTrace-managed daily work entry.");
    }
    new TextEntryModal(
      this.app,
      "编辑记录内容",
      "填写记录内容",
      "保存",
      (text) => {
        void this.saveDailyEntryContent(filePath, entryId, text)
          .then(() => onSaved?.())
          .catch((error: unknown) => this.reportError("Could not save daily entry content", error));
      },
      () => this.loadTaskLinkSuggestions(),
      false,
      entry.content ?? "",
      "medium",
      "in-progress",
      false,
      "",
      true,
    ).open();
  }

  private async saveDailyEntryContent(filePath: string, entryId: string, content: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(filePath);
    if (!(file instanceof TFile)) throw new Error(`Note not found: ${filePath}`);
    await this.app.vault.process(file, (contents) =>
      replaceManagedEntryContent(contents, entryId, content),
    );
    const entry = getManagedEntry(await this.app.vault.read(file), entryId);
    if (!entry) throw new Error("Daily entry no longer exists.");
    if (entry.section === "工作记录") {
      await this.syncDailyWorkEntryToTaskPages(file, entryId, entry.text);
    } else if (entry.temporaryTaskId) {
      await this.syncTemporaryTaskProgress(file, entry.temporaryTaskId, entryId, entry.title, content);
    }
    new Notice("Daily entry content updated.");
  }

  private async syncTemporaryTaskProgress(
    dailyFile: TFile,
    taskId: string,
    entryId: string,
    title: string,
    content: string,
    remove = false,
  ): Promise<void> {
    const task = await this.findTask(taskId);
    if (!task || task.taskKind !== "temporary") return;
    const dateProperties = this.readFrontmatter(await this.app.vault.read(dailyFile));
    const date = this.stringValue(dateProperties.date) || dailyFile.basename;
    const progress = `${date} — ${title}${content.trim() ? `\n${content.trim()}` : ""}`;
    const taskFile = this.app.vault.getAbstractFileByPath(task.filePath);
    if (!(taskFile instanceof TFile)) throw new Error(`Deadline-bound task note not found: ${task.filePath}`);
    let changed = false;
    await this.app.vault.process(taskFile, (contents) => {
      const updated = remove
        ? removeDailyWorkProgress(contents, entryId)
        : upsertDailyWorkProgress(contents, entryId, progress);
      changed = updated !== contents;
      return updated;
    });
    if (changed) {
      await this.updateFrontmatter(task.filePath, (frontmatter) => {
        frontmatter.updatedAt = new Date().toISOString();
      });
    }
  }

  private renderWeeklyActions(element: HTMLElement, sourcePath: string): void {
    element.addClass("worktrace-document-actions");
    const refreshSummary = element.createEl("button", { text: "刷新本周总结" });
    refreshSummary.addEventListener("click", () => {
      void this.refreshWeeklySummary(sourcePath).catch((error: unknown) =>
        this.reportError("Could not refresh the weekly summary", error),
      );
    });
    const addPlan = element.createEl("button", { text: "添加本周计划" });
    addPlan.addEventListener("click", () =>
      this.openDocumentEntryModal(
        sourcePath,
        "### 其他计划 / 跟进",
        "添加本周计划",
        "填写计划事项或需要跟进的内容",
      ),
    );
    const managePlan = element.createEl("button", { text: "管理/删除新增计划" });
    managePlan.addEventListener("click", () =>
      this.openManagedEntryManager(sourcePath, "本周计划条目"),
    );
  }

  private openDocumentEntryModal(
    filePath: string,
    heading: string,
    title: string,
    placeholder: string,
    includeUrgency = false,
  ): void {
    const includeTitleField = heading === "## 工作记录" || heading === "## 临时工作与协作";
    const includeDueDate = heading === "## 临时工作与协作";
    new TextEntryModal(this.app, title, placeholder, "添加", (text, urgency, status, entryTitle, dueDate) => {
      void this.appendDocumentEntry(
        filePath,
        heading,
        text,
        includeUrgency ? urgency : undefined,
        includeUrgency ? status : undefined,
        entryTitle,
        dueDate,
      ).catch((error: unknown) =>
        this.reportError("Could not add document content", error),
      );
    }, () => this.loadTaskLinkSuggestions(), includeUrgency, "", "medium", "in-progress", includeTitleField, "", includeTitleField, includeDueDate).open();
  }

  private async appendDocumentEntry(
    filePath: string,
    heading: string,
    text: string,
    urgency?: TaskUrgency,
    status?: WorkItemStatus,
    title?: string,
    dueDate?: string,
  ): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(filePath);
    if (!(file instanceof TFile)) throw new Error(`Note not found: ${filePath}`);
    const entryId = crypto.randomUUID();
    const marker = `<!-- worktrace-entry:${entryId} -->`;
    const isDailyWorkEntry = heading === "## 工作记录" || heading === "## 临时工作与协作";
    let taskId: string = entryId;
    if (heading === "## 临时工作与协作") {
      if (!title || !status || !urgency || !dueDate) {
        throw new Error("限期任务必须设置标题、状态、紧急度和计划截止日期。");
      }
      taskId = await this.createItem({
        title: title.trim(),
        project: "",
        dueDate,
        status,
        urgency,
        taskKind: "temporary",
      });
    }
    const lines = text.split(/\r?\n/);
    const entryTitle = isDailyWorkEntry && title ? title.trim() : lines[0];
    const entry = isDailyWorkEntry && title
      ? formatDailyWorkEntry(
          entryTitle,
          text.trim() || "",
          new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(new Date()),
          heading === "## 临时工作与协作" ? taskId : entryId,
          {
            temporary: heading === "## 临时工作与协作",
            status,
            urgency,
          },
        )
      : `- ${entryTitle} ${marker}${lines.slice(1).map((line) => `\n  ${line}`).join("")}`;
    const managedEntry = heading === "## 临时工作与协作"
      ? entry.replace(`<!-- worktrace-entry:${taskId} -->`, `${marker} <!-- worktrace-temp-task:${taskId} --> <!-- worktrace-temp-status:${status} -->`)
      : entry;
    await this.app.vault.process(file, (contents) => appendSectionEntry(contents, heading, managedEntry));
    if (heading === "## 工作记录") {
      await this.syncDailyWorkEntryToTaskPages(
        file,
        entryId,
        [entryTitle, text].filter(Boolean).join("\n"),
      );
    } else if (heading === "## 临时工作与协作") {
      await this.syncTemporaryTaskProgress(file, taskId, entryId, entryTitle, text);
    } else if (heading === "## 临时工作与协作") {
      await this.syncTemporaryTaskProgress(file, taskId, entryId, entryTitle, text);
    }
    new Notice("Added to the note.");
  }

  private async deleteDailyEntry(filePath: string, entryId: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(filePath);
    if (!(file instanceof TFile)) throw new Error(`Note not found: ${filePath}`);
    const entry = getManagedEntry(await this.app.vault.read(file), entryId);
    if (!entry) throw new Error("Daily entry no longer exists.");
    if (entry.section === "工作记录") {
      await this.syncDailyWorkEntryToTaskPages(file, entryId, "", true);
    } else if (entry.temporaryTaskId) {
      await this.syncTemporaryTaskProgress(file, entry.temporaryTaskId, entryId, entry.title, "", true);
    } else if (entry.temporaryTaskId) {
      await this.syncTemporaryTaskProgress(file, entry.temporaryTaskId, entryId, entry.title, "", true);
    }
    await this.app.vault.process(file, (contents) => removeManagedEntry(contents, entryId));
    new Notice("Daily entry deleted.");
  }

  private async syncDailyWorkEntryToTaskPages(
    dailyFile: TFile,
    entryId: string,
    text: string,
    remove = false,
  ): Promise<void> {
    const parents = await this.loadItems();
    const targetPaths = new Set<string>();
    if (!remove) {
      for (const reference of extractTaskReferences(text)) {
        const destination = this.app.metadataCache.getFirstLinkpathDest(reference.path, dailyFile.path);
        if (!(destination instanceof TFile)) continue;
        const parent = parents.find((item) => item.filePath === destination.path);
        if (!parent) continue;
        if (
          reference.blockId &&
          !parent.subtasks.some((subtask) => subtaskBlockId(subtask.id) === reference.blockId)
        ) continue;
        targetPaths.add(parent.filePath);
      }
    }

    const frontmatter = this.readFrontmatter(await this.app.vault.read(dailyFile));
    const date = this.stringValue(frontmatter.date) || dailyFile.basename;
    const syncedEntry = `${date} — ${text}`;
    const taskPaths = new Set(parents.map((item) => item.filePath));
    for (const taskPath of taskPaths) {
      const taskFile = this.app.vault.getAbstractFileByPath(taskPath);
      if (!(taskFile instanceof TFile)) continue;
      let changed = false;
      await this.app.vault.process(taskFile, (contents) => {
        const updated = !remove && targetPaths.has(taskPath)
          ? upsertDailyWorkProgress(contents, entryId, syncedEntry)
          : removeDailyWorkProgress(contents, entryId);
        changed = updated !== contents;
        return updated;
      });
      if (changed) {
        await this.updateFrontmatter(taskFile.path, (properties) => {
          properties.updatedAt = new Date().toISOString();
        });
      }
    }
  }

  private openManagedEntryManager(filePath: string, title: string): void {
    const manager = new DocumentEntryManagerModal(
      this.app,
      title,
      async () => {
        const file = this.app.vault.getAbstractFileByPath(filePath);
        if (!(file instanceof TFile)) throw new Error(`Note not found: ${filePath}`);
        return listManagedEntries(await this.app.vault.read(file));
      },
      async (entry) => {
        const file = this.app.vault.getAbstractFileByPath(filePath);
        if (!(file instanceof TFile)) throw new Error(`Note not found: ${filePath}`);
        await this.app.vault.process(file, (contents) => removeManagedEntry(contents, entry.id));
      },
      async (entry, urgency) => {
        const file = this.app.vault.getAbstractFileByPath(filePath);
        if (!(file instanceof TFile)) throw new Error(`Note not found: ${filePath}`);
        await this.app.vault.process(file, (contents) =>
          setManagedEntryUrgency(contents, entry.id, urgency),
        );
      },
      async (entry, status) => {
        const file = this.app.vault.getAbstractFileByPath(filePath);
        if (!(file instanceof TFile)) throw new Error(`Note not found: ${filePath}`);
        await this.app.vault.process(file, (contents) =>
          setManagedEntryStatus(contents, entry.id, status),
        );
      },
      undefined,
      filePath,
    );
    manager.open();
  }

  private async loadTaskLinkSuggestions(): Promise<TaskLinkSuggestion[]> {
    const parents = await this.loadItems();
    return parents.flatMap((parent) => [
      {
        id: parent.id,
        title: parent.title,
        status: this.statusLabel(parent.status),
        filePath: parent.filePath,
      },
      ...parent.subtasks.map((subtask) => ({
        id: subtask.id,
        title: subtask.title,
        status: this.statusLabel(subtask.status),
        filePath: parent.filePath,
        parentTitle: parent.title,
        blockId: subtaskBlockId(subtask.id),
      })),
    ]);
  }

  private async refreshWeeklySummary(filePath: string): Promise<void> {
    await this.updateWeeklySummary(filePath, new Date(), true, false);
  }

  private async updateWeeklySummary(
    filePath: string,
    refreshedAt: Date,
    showNotice: boolean,
    markScheduledRefresh: boolean,
  ): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(filePath);
    if (!(file instanceof TFile)) throw new Error(`Weekly report not found: ${filePath}`);
    const frontmatter = this.readFrontmatter(await this.app.vault.read(file));
    const weekStart = this.stringValue(frontmatter.weekStart);
    if (!weekStart) throw new Error("Weekly report is missing its weekStart metadata.");
    const week = getIsoWeek(new Date(`${weekStart}T12:00:00`));
    const summary = await this.collectWeeklySummary(week);
    await this.app.vault.process(file, (contents) => replaceWeeklySummary(contents, summary));
    if (markScheduledRefresh && week.key === getIsoWeek(refreshedAt).key) {
      this.settings.lastWeeklySummaryRefreshWeek = week.key;
      await this.saveData(this.settings);
    }
    if (showNotice) new Notice("已更新本周总结；本周计划未更改。");
  }

  private async checkWeeklySummaryRefresh(now = new Date()): Promise<void> {
    if (
      this.weeklySummaryRefreshInProgress ||
      !shouldRefreshWeeklySummary(
        now,
        this.settings.weeklySummaryRefreshDay,
        this.settings.weeklySummaryRefreshTime,
        this.settings.lastWeeklySummaryRefreshWeek,
      )
    ) return;
    const week = getIsoWeek(now);
    const path = normalizePath(`${this.settings.weeksFolder.trim()}/${week.key}/周报.md`);
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return;
    this.weeklySummaryRefreshInProgress = true;
    try {
      await this.updateWeeklySummary(path, now, false, true);
    } finally {
      this.weeklySummaryRefreshInProgress = false;
    }
  }

  private async ensureCalendarNotes(date = new Date(), force = false): Promise<void> {
    if (!force && !shouldCreateCalendarNotes(date, this.settings.calendarNoteCreationTime)) return;
    const week = getIsoWeek(date);
    const weekFolder = normalizePath(`${this.settings.weeksFolder.trim()}/${week.key}`);
    if (!this.settings.weeksFolder.trim()) throw new Error("Set a weekly notes folder in WorkTrace settings.");
    await this.ensureFolder(weekFolder);

    const reportPath = normalizePath(`${weekFolder}/周报.md`);
    let reportFile = this.app.vault.getAbstractFileByPath(reportPath);
    if (!(reportFile instanceof TFile)) {
      const summary = await this.collectWeeklySummary(week);
      reportFile = await this.app.vault.create(reportPath, buildWeeklyReport(week, summary));
    } else {
      const report = await this.app.vault.read(reportFile);
      const withActions = ensureActionCodeBlock(report, "worktrace-weekly-actions");
      if (withActions !== report) await this.app.vault.modify(reportFile, withActions);
    }

    const dailyPath = normalizePath(`${weekFolder}/${localDateKey(date)}.md`);
    if (!this.app.vault.getAbstractFileByPath(dailyPath)) {
      await this.app.vault.create(dailyPath, buildDailyNote(date));
    }
    const dailyFile = this.app.vault.getAbstractFileByPath(dailyPath);
    if (dailyFile instanceof TFile) {
      const daily = await this.app.vault.read(dailyFile);
      const prepared = stripManagedEntryAnchors(
        normalizeDailySections(
          ensureTemporaryTaskIndicators(
            ensureActionCodeBlock(
              localizeDailyHeadings(daily),
              "worktrace-daily-actions",
            ),
          ),
        ),
      );
      if (prepared !== daily) {
        await this.app.vault.modify(dailyFile, prepared);
        const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
        if (activeView?.file?.path === dailyFile.path) activeView.previewMode.rerender(true);
      }
      await this.addCurrentTasksToDailyNote(dailyFile, date);
    }
  }

  private async addCurrentTasksToDailyNote(file: TFile, date: Date): Promise<void> {
    const dateKey = localDateKey(date);
    const items = (await this.loadItems()).flatMap((parent) => [
      parent,
      ...parent.subtasks.map((subtask): WorkItem => ({
        ...parent,
        id: subtask.id,
        parentTaskId: parent.id,
        title: subtask.title,
        urgency: subtask.urgency,
        completed: subtask.completed,
        status: subtask.status,
        statusHistory: subtask.statusHistory,
        subtasks: [],
      })),
    ]);
    const parents = items.filter((item) => !item.parentTaskId);
    const activeParentIds = new Set(parents.flatMap((parent) =>
      taskShouldAppearInDailyWork(parent, dateKey) ||
      items.some((item) =>
        item.parentTaskId === parent.id && taskShouldAppearInDailyWork(item, dateKey)
      )
        ? [parent.id]
        : []
    ));
    const waitingTransitions = items.flatMap((item) =>
      taskWaitingTransitionsOnDate(item, dateKey).map((event) => ({ item, changedAt: event.changedAt }))
    );

    await this.app.vault.process(file, (contents) => {
      let updated = normalizeDailySections(contents);
      updated = upgradeDailyWorkTable(updated, items);
      updated = rebuildDailyWorkEntries(updated, items, activeParentIds);
      for (const { item, changedAt } of waitingTransitions) {
        updated = appendDailyFollowUp(updated, item, changedAt);
      }
      return updated;
    });
  }

  private async collectWeeklySummary(week: ReturnType<typeof getIsoWeek>): Promise<string> {
    const weeksFolder = normalizePath(this.settings.weeksFolder.trim());
    const dailyEntries: string[] = [];
    for (let offset = 0; offset < 7; offset += 1) {
      const date = addDays(week.start, offset);
      const path = normalizePath(`${weeksFolder}/${week.key}/${date}.md`);
      const file = this.app.vault.getAbstractFileByPath(path);
      if (file instanceof TFile) dailyEntries.push(await this.app.vault.read(file));
    }
    const parents = await this.loadItems();
    const items = parents.flatMap((parent) => [
      parent,
      ...parent.subtasks.map((subtask): WorkItem => ({
        id: subtask.id,
        taskKind: parent.taskKind,
        parentTaskId: parent.id,
        subtasks: [],
        title: subtask.title,
        project: parent.project,
        dueDate: parent.dueDate,
        urgency: subtask.urgency,
        completed: subtask.completed,
        status: subtask.status,
        statusHistory: subtask.statusHistory,
        reminderList: "",
        reminderCalendarIdentifier: "",
        linkedToReminder: false,
        filePath: parent.filePath,
      })),
    ]);
    return summarizeWeek(
      week,
      dailyEntries,
      items,
      new Map(items.map((item) => [item.id, item.statusHistory])),
    );
  }

  private async openDailyNote(date: Date): Promise<void> {
    await this.ensureCalendarNotes(date, true);
    const week = getIsoWeek(date);
    const path = normalizePath(`${this.settings.weeksFolder}/${week.key}/${localDateKey(date)}.md`);
    await this.app.workspace.openLinkText(path, "", true);
  }

  private async refreshDailyNote(filePath: string): Promise<void> {
    await this.ensureCalendarNotes(new Date(), true);
    const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (activeView?.file?.path === filePath) activeView.previewMode.rerender(true);
  }

  private async openWeeklyReport(date: Date): Promise<void> {
    await this.ensureCalendarNotes(date, true);
    const week = getIsoWeek(date);
    const path = normalizePath(`${this.settings.weeksFolder}/${week.key}/周报.md`);
    await this.app.workspace.openLinkText(path, "", true);
  }

  private statusLabel(status: WorkItemStatus): string {
    return {
      planned: "Planned",
      "in-progress": "In progress",
      waiting: "Waiting",
      completed: "Completed",
    }[status];
  }

  private urgencyIcon(urgency: TaskUrgency): string {
    return { high: "●", medium: "●", low: "●" }[taskUrgencyValue(urgency)];
  }

  private urgencyLabel(urgency: TaskUrgency): string {
    return taskUrgencyLabel(urgency);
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
    const longTermFolder = this.taskFolder("long-term");
    const temporaryFolder = this.taskFolder("temporary");
    const longTermArchiveFolder = this.taskArchiveFolder("long-term");
    const temporaryArchiveFolder = this.taskArchiveFolder("temporary");
    const legacyTemporaryArchiveFolder = normalizePath(legacyTaskArchiveFolderPath(folder, "temporary"));
    const files = this.app.vault.getMarkdownFiles().filter((file) =>
      file.path.startsWith(`${longTermFolder}/`) ||
      file.path.startsWith(`${temporaryFolder}/`) ||
      isArchivedTaskPath(file.path, folder)
    );
    const items: WorkItem[] = [];
    for (const file of files) {
      const content = await this.app.vault.read(file);
      const frontmatter = this.readFrontmatter(content);
      if (typeof frontmatter.worktraceId !== "string" || typeof frontmatter.title !== "string") continue;
      const taskParentId = this.stringValue(frontmatter.parentTaskId);
      if (taskParentId) continue;
      const completed = frontmatter.completed === true || frontmatter.status === "completed";
      const status = this.workItemStatusValue(frontmatter.status, completed);
      const statusHistory = this.statusHistoryValue(frontmatter.statusHistory);
      const urgency = taskUrgencyValue(frontmatter.urgency);
      const taskKind: TaskKind = frontmatter.taskKind === "temporary" ||
        file.path.startsWith(`${temporaryFolder}/`) ||
        file.path.startsWith(`${temporaryArchiveFolder}/`) ||
        file.path.startsWith(`${legacyTemporaryArchiveFolder}/`)
        ? "temporary"
        : "long-term";
      items.push({
        id: frontmatter.worktraceId,
        taskKind,
        title: frontmatter.title,
        project: this.stringValue(frontmatter.project),
        dueDate: this.stringValue(frontmatter.dueDate),
        completedAt: this.timestampValue(frontmatter.completedAt) ||
          latestCompletionTimestamp(statusHistory) ||
          undefined,
        urgency,
        completed,
        status,
        subtasks: this.subtasksValue(frontmatter.subtasks),
        statusHistory,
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
        archived: file.path.startsWith(`${longTermArchiveFolder}/`) ||
          file.path.startsWith(`${temporaryArchiveFolder}/`),
        filePath: file.path,
      });
    }
    return items.sort((left, right) => {
      if (left.completed !== right.completed) return left.completed ? 1 : -1;
      return left.dueDate.localeCompare(right.dueDate) || left.title.localeCompare(right.title);
    });
  }

  private subtasksValue(value: unknown): WorkSubtask[] {
    if (!Array.isArray(value)) return [];
    return value.flatMap((entry): WorkSubtask[] => {
      if (typeof entry !== "object" || entry === null) return [];
      const candidate = entry as Record<string, unknown>;
      const id = this.stringValue(candidate.id);
      const title = this.stringValue(candidate.title);
      if (!id || !title) return [];
      const completed = candidate.completed === true || candidate.status === "completed";
      return [{
        id,
        title,
        urgency: taskUrgencyValue(candidate.urgency),
        status: this.workItemStatusValue(candidate.status, completed),
        completed,
        details: this.stringValue(candidate.details),
        statusHistory: this.statusHistoryValue(candidate.statusHistory),
      }];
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

  private timestampValue(value: unknown): string {
    if (typeof value === "string") return value;
    return value instanceof Date ? value.toISOString() : "";
  }

  private workItemStatusValue(value: unknown, completed: boolean): WorkItemStatus {
    if (completed) return "completed";
    return typeof value === "string" && isWorkItemStatus(value) ? value : "planned";
  }

  private statusHistoryValue(value: unknown): StatusHistoryEntry[] {
    if (!Array.isArray(value)) return [];
    return value.flatMap((entry): StatusHistoryEntry[] => {
      if (typeof entry !== "object" || entry === null) return [];
      const candidate = entry as Record<string, unknown>;
      const changedAt = this.timestampValue(candidate.changedAt);
      const status = candidate.status;
      if (typeof status !== "string" || !isWorkItemStatus(status) || !changedAt) return [];
      return [{ status, changedAt }];
    });
  }

  private syncStatusValue(value: unknown): WorkItem["syncStatus"] {
    return value === "ok" || value === "missing" || value === "error" ? value : undefined;
  }

  private async syncReminders(showSuccess: boolean): Promise<void> {
    if (this.syncInProgress || this.helperUpdateInProgress) return;

    this.syncInProgress = true;
    try {
      const response = await this.bridge.request({ action: "list" });
      const remoteById = new Map((response.reminders ?? []).map((reminder) => [reminder.worktraceId, reminder]));
      const items = await this.loadItems();
      for (const item of items) {
        if (!taskCanCreateReminder(item.taskKind, item.dueDate)) {
          await this.setTaskArchiveState(item, item.completed);
          continue;
        }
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
          await this.setTaskArchiveState(item, item.completed);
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
      const observedAt = new Date().toISOString();
      await this.updateFrontmatter(item.filePath, (frontmatter) => {
        frontmatter.completed = remote.completed;
        const nextStatus: WorkItemStatus = remote.completed
          ? "completed"
          : frontmatter.status === "completed"
            ? normalizeTaskStatus(item.taskKind, "planned")
            : item.status;
        if (frontmatter.status !== nextStatus) {
          frontmatter.statusHistory = [
            ...this.statusHistoryValue(frontmatter.statusHistory),
            { status: nextStatus, changedAt: new Date().toISOString() },
          ];
        }
        frontmatter.status = nextStatus;
        if (remote.completed && (!item.completed || !item.completedAt)) {
          frontmatter.completedAt = remote.completionDate || item.completedAt || observedAt;
        }
        frontmatter.updatedAt = observedAt;
      });
    }

    const titleChanged = item.title !== remote.title;
    const dueDateChanged = item.dueDate !== remote.dueDate;
    const completionChanged = decision.action === "to-reminders";
    if (titleChanged || dueDateChanged || completionChanged) {
      await this.upsertReminder({ ...item, completed: completionForReminder });
    }
    await this.setSyncMetadata(item, completionForReminder);
    await this.setTaskArchiveState(item, completionForReminder);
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

  private async setTaskStatus(item: WorkItem, status: WorkItemStatus): Promise<void> {
    const nextStatus = normalizeTaskStatus(item.taskKind, status);
    const statusChanged = item.status !== nextStatus;
    const now = new Date().toISOString();
    await this.updateFrontmatter(item.filePath, (frontmatter) => {
      const wasCompleted = frontmatter.completed === true || frontmatter.status === "completed";
      if (frontmatter.status !== nextStatus) {
        frontmatter.statusHistory = [
          ...this.statusHistoryValue(frontmatter.statusHistory),
          { status: nextStatus, changedAt: now },
        ];
      }
      frontmatter.status = nextStatus;
      frontmatter.completed = nextStatus === "completed";
      if (nextStatus === "completed" && !wasCompleted) frontmatter.completedAt = now;
      frontmatter.updatedAt = now;
    });
    await this.setTaskArchiveState(item, nextStatus === "completed");
    if (statusChanged && (nextStatus === "in-progress" || nextStatus === "waiting")) {
      await this.ensureCalendarNotes(new Date(), true);
    }
  }

  private async setAllSyncErrors(): Promise<void> {
    for (const item of await this.loadItems()) {
      await this.updateFrontmatter(item.filePath, (frontmatter) => {
        frontmatter.syncStatus = "error";
      });
    }
  }

  private isTaskFile(file: TFile): boolean {
    return file.path.startsWith(`${this.taskFolder("long-term")}/`) ||
      file.path.startsWith(`${this.taskFolder("temporary")}/`) ||
      isArchivedTaskPath(file.path, normalizePath(this.settings.tasksFolder.trim()));
  }

  private async deleteTask(taskId: string): Promise<void> {
    const item = await this.findTask(taskId);
    if (!item) throw new Error(`Task not found: ${taskId}`);
    const file = this.app.vault.getAbstractFileByPath(item.filePath);
    if (!(file instanceof TFile)) throw new Error(`Task note not found: ${item.filePath}`);
    await this.app.vault.trash(file, false);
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
      .setDesc("Root folder. Existing notes in the 临时任务 subfolder are migrated to 限期任务.")
      .addText((text) =>
        text.setPlaceholder("Tasks").setValue(this.plugin.settings.tasksFolder).onChange(async (value) => {
          this.plugin.settings.tasksFolder = value.trim() || DEFAULT_SETTINGS.tasksFolder;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName("Projects")
      .setDesc("Manage project names and their task assignments. New project names entered on tasks are added automatically.")
      .addButton((button) =>
        button
          .setButtonText("Manage projects")
          .onClick(() => {
            void this.plugin.openProjectManager().catch((error: unknown) =>
              new Notice(`Could not open project manager: ${error instanceof Error ? error.message : String(error)}`, 10_000),
            );
          }),
      );

    new Setting(containerEl)
      .setName("Weekly notes folder")
      .setDesc("Contains ISO-week folders with the weekly report and daily work logs.")
      .addText((text) =>
        text.setPlaceholder("Weeks").setValue(this.plugin.settings.weeksFolder).onChange(async (value) => {
          this.plugin.settings.weeksFolder = value.trim() || DEFAULT_SETTINGS.weeksFolder;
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
      .setName("WorkTrace Bridge updates")
      .setDesc(this.plugin.settings.bridgeExecutable.trim()
        ? "Clear the custom executable path above to update the bundled helper."
        : "Check the latest GitHub Release. The download is SHA-256 verified and requires confirmation before replacing the bundled helper.")
      .addButton((button) =>
        button
          .setButtonText("Check for helper updates")
          .setDisabled(Boolean(this.plugin.settings.bridgeExecutable.trim()))
          .onClick(() => {
            button.setDisabled(true);
            void this.plugin.checkForHelperUpdate()
              .catch((error: unknown) =>
                new Notice(`Could not check for helper updates: ${error instanceof Error ? error.message : String(error)}`, 10_000),
              )
              .finally(() => button.setDisabled(Boolean(this.plugin.settings.bridgeExecutable.trim())));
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

    new Setting(containerEl)
      .setName("Automatic note creation time")
      .setDesc("Create today's daily note and the current week's report at this local time or later. Manual open actions create notes immediately; defaults to 09:00.")
      .addText((text) => {
        text.inputEl.type = "time";
        text.setValue(this.plugin.settings.calendarNoteCreationTime).onChange(async (value) => {
          if (!/^\d{2}:\d{2}$/.test(value)) return;
          const [hour, minute] = value.split(":").map(Number);
          if (hour > 23 || minute > 59) return;
          this.plugin.settings.calendarNoteCreationTime = value;
          await this.plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName("Weekly summary refresh schedule")
      .setDesc("Refresh this week's summary once a week at the selected local day and time while Obsidian is open. Missed refreshes are caught up the next time Obsidian runs.")
      .addDropdown((dropdown) => {
        const weekdays = [
          ["1", "Monday"],
          ["2", "Tuesday"],
          ["3", "Wednesday"],
          ["4", "Thursday"],
          ["5", "Friday"],
          ["6", "Saturday"],
          ["0", "Sunday"],
        ];
        for (const [value, label] of weekdays) dropdown.addOption(value, label);
        dropdown.setValue(String(this.plugin.settings.weeklySummaryRefreshDay)).onChange(async (value) => {
          const weekday = Number(value);
          if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) return;
          this.plugin.settings.weeklySummaryRefreshDay = weekday;
          await this.plugin.saveSettings();
        });
      })
      .addText((text) => {
        text.inputEl.type = "time";
        text.setValue(this.plugin.settings.weeklySummaryRefreshTime).onChange(async (value) => {
          if (!/^\d{2}:\d{2}$/.test(value)) return;
          const [hour, minute] = value.split(":").map(Number);
          if (hour > 23 || minute > 59) return;
          this.plugin.settings.weeklySummaryRefreshTime = value;
          await this.plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName("Daily work-log reminder")
      .setDesc("Remind you on weekdays at the selected local time. Runs while Obsidian is open and catches up later the same day.")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.dailyLogReminderEnabled).onChange(async (enabled) => {
          this.plugin.settings.dailyLogReminderEnabled = enabled;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName("Reminder time")
      .setDesc("Weekdays only; defaults to 17:00.")
      .addText((text) => {
        text.inputEl.type = "time";
        text.setValue(this.plugin.settings.dailyLogReminderTime).onChange(async (value) => {
          if (!/^\d{2}:\d{2}$/.test(value)) return;
          const [hour, minute] = value.split(":").map(Number);
          if (hour > 23 || minute > 59) return;
          this.plugin.settings.dailyLogReminderTime = value;
          await this.plugin.saveSettings();
        });
      })
      .addButton((button) => {
        button.buttonEl.addClass("worktrace-notification-toggle");
        button
          .setButtonText(this.plugin.settings.useSystemNotifications
            ? "Disable system notifications"
            : "Enable system notifications")
          .onClick(() => {
            void this.plugin.toggleDailySystemNotifications()
              .then(() => {
                button.setButtonText(this.plugin.settings.useSystemNotifications
                  ? "Disable system notifications"
                  : "Enable system notifications");
              })
              .catch((error: unknown) =>
                new Notice(`Could not update notification settings: ${error instanceof Error ? error.message : String(error)}`),
              );
          });
      });

    new Setting(containerEl).addButton((button) =>
      button
        .setButtonText("Sync now")
        .setCta()
        .onClick(() => void this.plugin.syncNow()),
    );
  }
}

class HelperUpdateConfirmModal extends Modal {
  constructor(
    app: App,
    private readonly installedVersion: string | null,
    private readonly latestVersion: string,
    private readonly onConfirm: () => Promise<void>,
  ) {
    super(app);
  }

  onOpen(): void {
    this.contentEl.createEl("h2", { text: "Update WorkTrace Bridge?" });
    const installed = this.installedVersion ?? "unknown";
    this.contentEl.createEl("p", {
      text: `Installed version: ${installed}. Latest version: ${this.latestVersion}.`,
    });
    this.contentEl.createEl("p", {
      text: "The release will be downloaded from GitHub, SHA-256 verified, and the current helper will be restored if replacement fails.",
    });
    new Setting(this.contentEl)
      .addButton((button) =>
        button.setButtonText("Cancel").onClick(() => this.close()),
      )
      .addButton((button) =>
        button
          .setButtonText("Download and update")
          .setCta()
          .onClick(() => {
            button.setDisabled(true);
            void this.onConfirm().finally(() => this.close());
          }),
      );
  }
}

class DeleteTaskConfirmModal extends Modal {
  constructor(
    app: App,
    private readonly taskTitle: string,
    private readonly onConfirm: () => Promise<void>,
  ) {
    super(app);
  }

  onOpen(): void {
    this.contentEl.createEl("h2", { text: "删除任务？" });
    this.contentEl.createEl("p", {
      text: `确定将“${this.taskTitle}”移入 Obsidian 垃圾箱吗？这不会删除对应的 Apple 提醒事项。`,
    });
    new Setting(this.contentEl)
      .addButton((button) =>
        button.setButtonText("取消").onClick(() => this.close()),
      )
      .addButton((button) =>
        button
          .setButtonText("移入垃圾箱")
          .setWarning()
          .onClick(() => {
            button.setDisabled(true);
            void this.onConfirm()
              .then(() => this.close())
              .catch((error: unknown) => {
                button.setDisabled(false);
                new Notice(`Could not delete task: ${error instanceof Error ? error.message : String(error)}`);
              });
          }),
      );
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
