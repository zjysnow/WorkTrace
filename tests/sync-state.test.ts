import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  appendProgressEntry,
  decideCompletionSync,
  getTaskMarkdown,
  isArchivedTaskPath,
  legacyTaskArchiveFolderPath,
  latestCompletionTimestamp,
  listProgressEntries,
  subtaskProgressEntries,
  taskKindFolderName,
  taskArchiveFolderPath,
  taskCanCreateReminder,
  temporaryTaskDueDateMissing,
  taskStatusIcon,
  taskUrgencyIcon,
  taskUrgencyLabel,
  taskUrgencyValue,
  normalizeProjectNames,
  normalizeTaskStatus,
} from "../src/model";
import type { WorkItem } from "../src/model";
import { bridgeExecutableInAppBundle, resolveBridgeExecutable } from "../src/bridge-path";
import { compareVersions, helperUpdateAvailable, parseHelperRelease, sha256Hex } from "../src/helper-release";
import {
  collectTasksWithStatus,
  extractTaskReferences,
  findTaskMention,
  formatDailyTaskEntry,
  formatDailyTaskEntryInSection,
  formatTaskLink,
} from "../src/task-links";
import { join } from "path";
import {
  addDays,
  appendDailyFollowUp,
  appendDailyWorkItem,
  appendSectionEntry,
  appendUniqueSectionEntry,
  buildDailyNote,
  buildWeeklyReport,
  extractSectionEntries,
  ensureActionCodeBlock,
  formatDailyWorkEntry,
  ensureTemporaryTaskIndicators,
  getIsoWeek,
  getManagedEntry,
  listManagedEntries,
  localizeDailyHeadings,
  normalizeDailySections,
  normalizeTemporaryTaskEntry,
  replaceManagedEntryContent,
  removeManagedEntry,
  replaceManagedBlock,
  removeDailyWorkProgress,
  removedTemporaryTaskIds,
  setManagedEntryStatus,
  setManagedEntryUrgency,
  temporaryTaskSection,
  taskShouldAppearInDailyWork,
  taskWaitingTransitionsOnDate,
  rebuildDailyWorkEntries,
  upgradeDailyWorkTable,
  shouldSendDailyLogReminder,
  shouldCreateCalendarNotes,
  shouldRefreshWeeklySummary,
  subtaskBlockId,
  replaceWeeklySummary,
  temporaryWorkCarryForward,
  summarizePreviousWeek,
  summarizeWeek,
  taskFileName,
  upsertDailyWorkProgress,
  stripManagedEntryAnchors,
} from "../src/worklog";

describe("completion synchronization", () => {
  it("uses the latest completed transition as a legacy completion-date fallback", () => {
    assert.equal(latestCompletionTimestamp([
      { status: "completed", changedAt: "2026-12-10T12:00:00.000Z" },
      { status: "in-progress", changedAt: "2026-12-11T12:00:00.000Z" },
      { status: "completed", changedAt: "2026-12-12T12:00:00.000Z" },
    ]), "2026-12-12T12:00:00.000Z");
    assert.equal(latestCompletionTimestamp([
      { status: "in-progress", changedAt: "2026-12-12T12:00:00.000Z" },
    ]), "");
  });

  it("normalizes project names by trimming and ignoring case-insensitive duplicates", () => {
    assert.deepEqual(normalizeProjectNames([" DPU ", "NPU", "dpu", "", "NPU "]), ["DPU", "NPU"]);
  });

  it("normalizes only the unsupported planned status for deadline-bound tasks", () => {
    assert.equal(normalizeTaskStatus("temporary", "planned"), "in-progress");
    assert.equal(normalizeTaskStatus("temporary", "waiting"), "waiting");
    assert.equal(normalizeTaskStatus("temporary", "completed"), "completed");
    assert.equal(normalizeTaskStatus("long-term", "planned"), "planned");
  });

  it("pushes a local completion change when Reminders still has the sync baseline", () => {
    assert.deepEqual(decideCompletionSync(true, false, false), { action: "to-reminders" });
  });

  it("pulls a remote reopen when Obsidian still has the sync baseline", () => {
    assert.deepEqual(decideCompletionSync(true, false, true), { action: "to-obsidian" });
  });

  it("accepts matching concurrent completion changes", () => {
    assert.deepEqual(decideCompletionSync(true, true, false), { action: "none" });
  });

  it("does not interpret missing baseline as a local overwrite", () => {
    assert.deepEqual(decideCompletionSync(false, true, undefined), { action: "to-obsidian" });
  });
});

describe("progress log", () => {
  it("inserts new entries under the progress heading, before the outcome", () => {
    const markdown = "# Task\n\n## Progress log\n\n- Created\n\n## Outcome\n\nDone";
    assert.equal(
      appendProgressEntry(markdown, "Today — Made progress"),
      "# Task\n\n## Progress log\n\n- Today — Made progress\n- Created\n\n## Outcome\n\nDone",
    );
  });

  describe("weekly notes", () => {
    it("calculates ISO weeks correctly across year boundaries", () => {
      assert.deepEqual(getIsoWeek(new Date("2021-01-01T12:00:00")), {
        key: "2020-W53",
        start: "2020-12-28",
        end: "2021-01-03",
      });
      assert.deepEqual(getIsoWeek(new Date("2026-12-08T12:00:00")), {
        key: "2026-W50",
        start: "2026-12-07",
        end: "2026-12-13",
      });
    });

    it("creates templates for a daily work note and a weekly report with a manual plan", () => {
      const daily = buildDailyNote(new Date("2026-12-07T12:00:00"));
      assert.match(daily, /type: worktrace-daily/);
      assert.match(daily, /```worktrace-daily-actions/);
      assert.match(daily, /## 工作记录/);
      assert.match(daily, /## 待跟进/);
      assert.doesNotMatch(daily, /## 今日重点|## 临时工作与协作|\| ID \|/);

      const week = getIsoWeek(new Date("2026-12-07T12:00:00"));
      const report = buildWeeklyReport(week, "- Finished the launch checklist");
      assert.match(report, /## 本周计划[\s\S]*## 本周总结/);
      assert.match(report, /Finished the launch checklist/);
    });

    it("includes task-page action controls in new task notes", () => {
      const task = getTaskMarkdown("Parent task", "2026-12-09");
      assert.match(task, /```worktrace-task-actions/);
      assert.match(task, /## Subtasks/);
      assert.match(task, /## Progress log/);
      assert.match(task, /## Outcome/);
    });

    it("adds action blocks idempotently and refreshes only the generated weekly summary", () => {
      const withActions = ensureActionCodeBlock("# Daily\n\n## 今日重点\n", "worktrace-daily-actions");
      assert.equal(
        ensureActionCodeBlock(withActions, "worktrace-daily-actions"),
        withActions,
      );
      const week = getIsoWeek(new Date("2026-12-07T12:00:00"));
      const report = buildWeeklyReport(week, "- Old summary");
      const refreshed = replaceWeeklySummary(report, "- Refreshed summary");
      assert.match(refreshed, /Refreshed summary/);
      assert.doesNotMatch(refreshed, /Old summary/);
      assert.match(refreshed, /## 本周计划[\s\S]*### 优先目标/);
      assert.match(refreshed, /## 本周总结/);
    });

    it("migrates the old summary heading without changing the saved weekly plan", () => {
      const legacy = [
        "## 上周工作内容总结",
        "",
        "<!-- worktrace-weekly-summary:start -->",
        "Old summary",
        "<!-- worktrace-weekly-summary:end -->",
        "",
        "## 本周计划",
        "",
        "Keep this plan",
      ].join("\n");
      const migrated = replaceWeeklySummary(legacy, "Current week recap");
      assert.match(migrated, /## 本周总结/);
      assert.doesNotMatch(migrated, /上周工作内容总结|Old summary/);
      assert.match(migrated, /## 本周计划[\s\S]*Keep this plan/);
    });

    it("localizes legacy daily headings and lists/deletes only WorkTrace-added entries", () => {
      const legacy = "## Today's focus\n\n## Work log\n\n## Unplanned work / collaboration\n\n## Follow-up\n";
      const localized = localizeDailyHeadings(legacy);
      assert.match(localized, /## 今日重点/);
      assert.match(localized, /## 工作记录/);
      assert.match(localized, /## 临时工作与协作/);
      assert.match(localized, /## 待跟进/);
      const normalized = normalizeDailySections(localized);
      assert.equal((normalized.match(/^## 工作记录$/gm) ?? []).length, 1);
      assert.equal((normalized.match(/^## 待跟进$/gm) ?? []).length, 1);
      assert.doesNotMatch(normalized, /## 今日重点|## 临时工作与协作/);
      assert.equal(normalizeDailySections(normalized), normalized);
    });

    it("merges legacy daily sections and routes waiting deadline-bound entries to follow-up", () => {
      const legacy = [
        "## 今日重点",
        "- Old focus item",
        "",
        "## 工作记录",
        "- Existing work",
        "",
        "## 临时工作与协作",
        "- Active short task <!-- worktrace-temp-status:in-progress -->",
        "- Waiting short task <!-- worktrace-temp-status:waiting -->",
        "",
        "## 待跟进",
        "- Existing follow-up",
      ].join("\n");
      const normalized = normalizeDailySections(legacy);
      assert.equal((normalized.match(/^## 工作记录$/gm) ?? []).length, 1);
      assert.equal((normalized.match(/^## 待跟进$/gm) ?? []).length, 1);
      assert.match(normalized, /Old focus item/);
      assert.match(normalized, /Existing work/);
      assert.match(normalized, /Active short task/);
      assert.doesNotMatch(normalized.slice(normalized.indexOf("## 工作记录"), normalized.indexOf("## 待跟进")), /Waiting short task/);
      assert.match(normalized.slice(normalized.indexOf("## 待跟进")), /Waiting short task/);

      const note = [
        "## 工作记录",
        "",
        "- 09:30 — Fixed the issue <!-- worktrace-entry:abc123 -->",
        "  Added a test",
        "",
        "## 待跟进",
        "",
        "- Manual item",
      ].join("\n");
      assert.deepEqual(listManagedEntries(note), [{
        id: "abc123",
        section: "工作记录",
        label: "09:30 — Fixed the issue",
      }]);
      const deleted = removeManagedEntry(note, "abc123");
      assert.doesNotMatch(deleted, /Fixed the issue|Added a test/);
      assert.match(deleted, /## 待跟进\n\n- Manual item/);
    });

    it("does not duplicate daily entries when the same task is inserted twice", () => {
      const initial = buildDailyNote(new Date("2026-12-07T12:00:00"));
      const marker = "<!-- worktrace-task:task-id:waiting -->";
      const entry = `- [[Tasks/task-id|Task]] ${marker}`;
      const once = appendUniqueSectionEntry(initial, "## 待跟进", entry, marker);
      const twice = appendUniqueSectionEntry(once, "## 待跟进", entry, marker);
      assert.equal(extractSectionEntries(twice, "## 待跟进").length, 1);
    });

    it("lists an in-progress task with a link and embedded progress log", () => {
      const item: WorkItem = {
        id: "12345678-90ab-cdef-1234-567890abcdef",
        taskKind: "temporary",
        subtasks: [],
        title: "Prepare release",
        project: "",
        dueDate: "2026-12-11",
        urgency: "medium",
        completed: false,
        status: "in-progress",
        statusHistory: [{ status: "in-progress", changedAt: "2026-12-11T01:00:00.000Z" }],
        reminderList: "",
        reminderCalendarIdentifier: "",
        linkedToReminder: false,
        filePath: "Tasks/限期任务/Prepare-release-12345678.md",
      };
      const initial = buildDailyNote(new Date("2026-12-11T12:00:00"));
      const once = appendDailyWorkItem(initial, item);
      const twice = appendDailyWorkItem(once, item);
      assert.equal((twice.match(/worktrace-daily-task:12345678-90ab-cdef-1234-567890abcdef:work/g) ?? []).length, 1);
      assert.match(twice, /> \[!worktrace-task\]- \[\[Tasks\/限期任务\/Prepare-release-12345678\|Prepare release\]\] <!-- worktrace-daily-task:12345678-90ab-cdef-1234-567890abcdef:work -->/);
      assert.match(twice, /> #### 任务日志/);
      assert.match(twice, /!?\[\[Tasks\/限期任务\/Prepare-release-12345678#Progress log\]\]/);
      assert.match(twice, /> #### 任务日志 <button class="worktrace-daily-progress" data-task-id="12345678-90ab-cdef-1234-567890abcdef">记录进展<\/button>\n> !\[\[Tasks\/限期任务\/Prepare-release-12345678#Progress log\]\]/);
      assert.doesNotMatch(twice, /\| ID \|/);
      assert.deepEqual(extractSectionEntries(twice, "## 工作记录"), [
        "Prepare release",
      ]);

      const oldTable = [
        "## 工作记录",
        "",
        "| ID | 任务名称 | 类型 | 记录进展 |",
        "| --- | --- | --- | --- |",
        `| [[Tasks/限期任务/Prepare-release-12345678|12345678]] | [[Tasks/限期任务/Prepare-release-12345678|Prepare release]] | 限期 | <button>记录进展</button> <!-- worktrace-daily-task:${item.id}:work --> |`,
        `- [[Tasks/限期任务/Prepare-release-12345678|Prepare release]] <!-- worktrace-task:${item.id}:focus -->`,
        "  Legacy progress already exists in the task log.",
        "",
        "## 待跟进",
      ].join("\n");
      const upgraded = upgradeDailyWorkTable(oldTable, [item]);
      assert.doesNotMatch(upgraded, /\| ID \|/);
      assert.match(upgraded, /<button[^>]+>记录进展<\/button>/);
      assert.equal((upgraded.match(/worktrace-daily-task:12345678-90ab-cdef-1234-567890abcdef:work/g) ?? []).length, 1);
      assert.doesNotMatch(upgraded, /worktrace-task:.*:focus|Legacy progress/);
      assert.match(upgraded, /> \[!worktrace-task\]- \[\[Tasks\/限期任务\/Prepare-release-12345678\|Prepare release\]\]/);
      assert.match(upgraded, /#Progress log/);
    });

    it("shows each task's controls and folds subtasks and the log under the parent", () => {
      const parent: WorkItem = {
        id: "11111111-2222-4333-8444-555555555555",
        taskKind: "long-term",
        subtasks: [{
          id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
          title: "Child task",
          urgency: "medium",
          status: "in-progress",
          completed: false,
          details: "",
          statusHistory: [
            { status: "planned", changedAt: "2026-12-10T01:00:00.000Z" },
            { status: "in-progress", changedAt: "2026-12-11T01:00:00.000Z" },
          ],
        }],
        title: "Main task",
        project: "",
        dueDate: "",
        urgency: "medium",
        completed: false,
        status: "in-progress",
        statusHistory: [{ status: "in-progress", changedAt: "2026-12-10T01:00:00.000Z" }],
        reminderList: "",
        reminderCalendarIdentifier: "",
        linkedToReminder: false,
        filePath: "Tasks/长期任务/Main-task-parent-12.md",
      };
      const subtask: WorkItem = {
        ...parent,
        id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
        parentTaskId: parent.id,
        title: "Child task",
        subtasks: [],
        statusHistory: [
          { status: "planned", changedAt: "2026-12-10T01:00:00.000Z" },
          { status: "in-progress", changedAt: "2026-12-11T01:00:00.000Z" },
        ],
      };
      const initial = buildDailyNote(new Date("2026-12-11T12:00:00"));
      const withParent = appendDailyWorkItem(initial, parent);
      assert.match(withParent, /> \[!worktrace-task\]- \[\[Tasks\/长期任务\/Main-task-parent-12\|Main task\]\].*worktrace-daily-task:11111111-2222-4333-8444-555555555555:work/);
      assert.match(withParent, /#### 子任务 \(1\) <button class="worktrace-daily-add-subtask" data-task-id="11111111-2222-4333-8444-555555555555">添加子任务<\/button>/);
      assert.match(withParent, /> #### 子任务 \(1\)[\s\S]*> - \[\[Tasks\/长期任务\/Main-task-parent-12#\^worktrace-subtask-aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee\|Child task\]\]（进行中） <!-- worktrace-daily-task:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee:work -->/);
      assert.match(withParent, /> #### 子任务 \(1\)[\s\S]*\n>\n> #### 任务日志/);
      assert.equal((withParent.match(/!?\[\[Tasks\/长期任务\/Main-task-parent-12#Progress log\]\]/g) ?? []).length, 1);
      assert.match(withParent, /> #### 任务日志 <button class="worktrace-daily-progress" data-task-id="11111111-2222-4333-8444-555555555555">记录进展<\/button>\n> !\[\[Tasks\/长期任务\/Main-task-parent-12#Progress log\]\]/);
      assert.deepEqual(extractSectionEntries(withParent, "## 工作记录"), [
        "Main task",
        "Child task（进行中）",
      ]);

      const previousFlatRows = [
        "## 工作记录",
        "",
        `> [!info]- [[Tasks/长期任务/Main-task-parent-12|Main task]]（长期任务） <!-- worktrace-daily-task:${parent.id}:work -->`,
        "> > [!abstract]- 子任务 (1)",
        `> > - [[Tasks/长期任务/Main-task-parent-12#^worktrace-subtask-${subtask.id}|Child task]]（进行中） <!-- worktrace-daily-task:${subtask.id}:work -->`,
        ">",
        "> > [!abstract]- 任务日志",
        "> > ![[Tasks/长期任务/Main-task-parent-12#Progress log]]",
        "",
        "## 待跟进",
      ].join("\n");
      const migrated = rebuildDailyWorkEntries(previousFlatRows, [parent, subtask], new Set());
      assert.doesNotMatch(migrated, /\[!info\]/);
      assert.equal((migrated.match(/!?\[\[Tasks\/长期任务\/Main-task-parent-12#Progress log\]\]/g) ?? []).length, 1);
      assert.match(migrated, /> \[!worktrace-task\]- \[\[Tasks\/长期任务\/Main-task-parent-12\|Main task\]\]/);
      assert.match(migrated, /\n>\n> #### 任务日志/);
      assert.ok(migrated.includes(`[[Tasks/长期任务/Main-task-parent-12#^worktrace-subtask-${subtask.id}|Child task]]`));
    });

    it("records each waiting transition once in the follow-up section", () => {
      const item: WorkItem = {
        id: "12345678-90ab-cdef-1234-567890abcdef",
        taskKind: "long-term",
        subtasks: [],
        title: "Review plan",
        project: "",
        dueDate: "",
        urgency: "medium",
        completed: false,
        status: "waiting",
        statusHistory: [],
        reminderList: "",
        reminderCalendarIdentifier: "",
        linkedToReminder: false,
        filePath: "Tasks/长期任务/Review-plan-12345678.md",
      };
      const initial = buildDailyNote(new Date("2026-12-11T12:00:00"));
      const changedAt = "2026-12-11T02:30:00.000Z";
      const once = appendDailyFollowUp(initial, item, changedAt);
      const twice = appendDailyFollowUp(once, item, changedAt);
      assert.equal((twice.match(/worktrace-daily-task:12345678-90ab-cdef-1234-567890abcdef:waiting:/g) ?? []).length, 1);
      assert.match(twice, /Review plan/);
      assert.match(twice, /长期任务/);
    });

    it("automatically lists deadline-bound task creation but waits for a long-term status change", () => {
      const base: WorkItem = {
        id: "12345678-90ab-cdef-1234-567890abcdef",
        taskKind: "long-term",
        subtasks: [],
        title: "Plan the release",
        project: "",
        dueDate: "",
        urgency: "medium",
        completed: false,
        status: "in-progress",
        statusHistory: [{ status: "in-progress", changedAt: "2026-12-11T04:00:00.000Z" }],
        reminderList: "",
        reminderCalendarIdentifier: "",
        linkedToReminder: false,
        filePath: "Tasks/长期任务/Plan-the-release-12345678.md",
      };
      assert.equal(taskShouldAppearInDailyWork(base, "2026-12-11"), false);
      assert.equal(taskShouldAppearInDailyWork({ ...base, taskKind: "temporary" }, "2026-12-11"), true);
      assert.equal(taskShouldAppearInDailyWork(base, "2026-12-12"), true);
      assert.equal(taskShouldAppearInDailyWork({
        ...base,
        statusHistory: [
          { status: "planned", changedAt: "2026-12-11T02:00:00.000Z" },
          { status: "in-progress", changedAt: "2026-12-11T04:00:00.000Z" },
        ],
      }, "2026-12-11"), true);
      assert.deepEqual(taskWaitingTransitionsOnDate({
        ...base,
        statusHistory: [
          { status: "planned", changedAt: "2026-12-11T02:00:00.000Z" },
          { status: "waiting", changedAt: "2026-12-11T04:00:00.000Z" },
        ],
      }, "2026-12-11").map((event) => event.status), ["waiting"]);
    });

    it("uses a readable task title in the filename and sanitizes path characters", () => {
      assert.equal(
        taskFileName("Firmware V4 / 向前兼容: 适配", "12345678-90ab"),
        "Firmware-V4-向前兼容-适配-12345678.md",
      );
    });

    it("uses medium urgency for legacy/invalid values and has labels for all three levels", () => {
      assert.equal(taskKindFolderName("long-term"), "长期任务");
      assert.equal(taskKindFolderName("temporary"), "限期任务");
      assert.equal(taskArchiveFolderPath("Tasks/", "long-term"), "Tasks/已完成/长期任务");
      assert.equal(legacyTaskArchiveFolderPath("Tasks/", "long-term"), "Tasks/.archive/tasks/长期任务");
      assert.equal(isArchivedTaskPath("Tasks/已完成/长期任务/Plan-a1b2c3d4.md", "Tasks"), true);
      assert.equal(isArchivedTaskPath("Tasks/.archive/tasks/长期任务/Plan-a1b2c3d4.md", "Tasks"), true);
      assert.equal(isArchivedTaskPath("Tasks/.archive/subtasks/Plan-a1b2c3d4.md", "Tasks"), false);
      assert.equal(isArchivedTaskPath("Tasks/长期任务/Plan-a1b2c3d4.md", "Tasks"), false);
      assert.equal(temporaryTaskDueDateMissing("temporary", ""), true);
      assert.equal(temporaryTaskDueDateMissing("temporary", "2026-12-11"), false);
      assert.equal(temporaryTaskDueDateMissing("long-term", ""), false);
      assert.equal(taskCanCreateReminder("temporary", ""), false);
      assert.equal(taskCanCreateReminder("temporary", "2026-12-11"), true);
      assert.equal(taskCanCreateReminder("long-term", ""), true);
      assert.equal(taskUrgencyValue(undefined), "medium");
      assert.equal(taskUrgencyValue("invalid"), "medium");
      assert.equal(taskUrgencyLabel("high"), "高紧急度");
      assert.equal(taskUrgencyLabel("medium"), "中紧急度");
      assert.equal(taskUrgencyLabel("low"), "低紧急度");
      assert.equal(taskUrgencyIcon("high"), "🔴");
      assert.equal(taskUrgencyIcon("medium"), "🟠");
      assert.equal(taskUrgencyIcon("low"), "🔵");
      assert.equal(taskStatusIcon("planned"), "📌");
      assert.equal(taskStatusIcon("in-progress"), "🔄");
      assert.equal(taskStatusIcon("waiting"), "⏳");
      assert.equal(taskStatusIcon("completed"), "✅");
    });

    it("lists and updates temporary-work urgency while accepting the previous inline format", () => {
      const note = [
        "## 临时工作与协作",
        "",
        "- 12:24 — 🔴 高紧急度 — Legacy entry <!-- worktrace-entry:abc123 -->",
        "- 12:25 — New entry <!-- worktrace-entry:def456 -->",
      ].join("\n");
      assert.deepEqual(listManagedEntries(note), [
        {
          id: "abc123",
          section: "临时工作与协作",
          label: "12:24 — Legacy entry",
          urgency: "high",
          temporaryTaskId: "abc123",
          status: "planned",
        },
        {
          id: "def456",
          section: "临时工作与协作",
          label: "12:25 — New entry",
          temporaryTaskId: "def456",
          status: "planned",
        },
      ]);
      assert.equal(
        setManagedEntryUrgency(note, "abc123", "low"),
        [
          "## 临时工作与协作",
          "",
          "- 12:24 — Legacy entry 📌 🔵 <!-- worktrace-entry:abc123 --> <!-- worktrace-temp-task:abc123 --> <!-- worktrace-temp-status:planned -->",
          "- 12:25 — New entry <!-- worktrace-entry:def456 -->",
        ].join("\n"),
      );
      assert.equal(
        setManagedEntryUrgency(note, "def456", "medium"),
        [
          "## 临时工作与协作",
          "",
          "- 12:24 — 🔴 高紧急度 — Legacy entry <!-- worktrace-entry:abc123 -->",
          "- 12:25 — New entry 📌 🟠 <!-- worktrace-entry:def456 --> <!-- worktrace-temp-task:def456 --> <!-- worktrace-temp-status:planned -->",
        ].join("\n"),
      );
    });

    it("manages daily entries as separate titles and content", () => {
      const note = [
        "## 工作记录",
        "",
        "- 13:19 — [[Tasks/task|Task]] Old text <!-- worktrace-entry:abc123 -->",
        "  More details",
        "",
        "## 临时工作与协作",
        "",
        "- 13:20 — Temporary item 🔄 🔴 <!-- worktrace-entry:def456 --> <!-- worktrace-temp-task:def456 --> <!-- worktrace-temp-status:in-progress -->",
      ].join("\n");
      assert.deepEqual(getManagedEntry(note, "abc123"), {
        id: "abc123",
        section: "工作记录",
        label: "13:19 — [[Tasks/task|Task]] Old text",
        title: "[[Tasks/task|Task]] Old text",
        content: "More details",
        text: "[[Tasks/task|Task]] Old text\nMore details",
      });
      assert.equal(
        replaceManagedEntryContent(note, "abc123", "Second line"),
        [
          "## 工作记录",
          "",
          "- 13:19 — [[Tasks/task|Task]] Old text <!-- worktrace-entry:abc123 -->",
          "  Second line",
          "",
          "## 临时工作与协作",
          "",
          "- 13:20 — Temporary item 🔄 🔴 <!-- worktrace-entry:def456 --> <!-- worktrace-temp-task:def456 --> <!-- worktrace-temp-status:in-progress -->",
        ].join("\n"),
      );
      assert.deepEqual(getManagedEntry(note, "def456"), {
        id: "def456",
        section: "临时工作与协作",
        label: "13:20 — Temporary item",
        title: "Temporary item",
        content: "",
        urgency: "high",
        temporaryTaskId: "def456",
        status: "in-progress",
        text: "Temporary item",
      });
      assert.match(
        replaceManagedEntryContent(note, "def456", "Second detail"),
        /- 13:20 — Temporary item 🔄 🔴 <!-- worktrace-entry:def456 --> <!-- worktrace-temp-task:def456 --> <!-- worktrace-temp-status:in-progress -->\n  Second detail/,
      );
    });

    it("edits the content without changing the existing daily entry title", () => {
      const note = [
        "## 工作记录",
        "",
        "- 13:19 — Existing work <!-- worktrace-entry:abc123 -->",
      ].join("\n");
      assert.equal(
        replaceManagedEntryContent(note, "abc123", "Additional detail\nNext step"),
        [
          "## 工作记录",
          "",
          "- 13:19 — Existing work <!-- worktrace-entry:abc123 -->",
          "  Additional detail",
          "  Next step",
        ].join("\n"),
      );
    });

    it("creates daily entries with separate title, content, status, and urgency", () => {
      assert.equal(
        formatDailyWorkEntry(
          "[[Tasks/Firmware|Firmware task]]",
          "Designed the interface\nReviewed configuration",
          "13:45",
          "abc123",
          { temporary: true, status: "waiting", urgency: "high" },
        ),
        "- 13:45 — [[Tasks/Firmware|Firmware task]] ⏳ 🔴 <!-- worktrace-entry:abc123 --> <!-- worktrace-temp-task:abc123 --> <!-- worktrace-temp-status:waiting -->\n  Designed the interface\n  Reviewed configuration",
      );
    });

    it("upserts and removes the matching daily work entry in task progress logs", () => {
      const initial = "# Task\n\n## Progress log\n\n- Created\n\n## Outcome\n";
      const once = upsertDailyWorkProgress(initial, "abc123", "2026-12-09 — Did work");
      assert.match(once, /2026-12-09 — Did work <!-- worktrace-daily-entry:abc123 -->/);
      const updated = upsertDailyWorkProgress(once, "abc123", "2026-12-09 — Updated work");
      assert.doesNotMatch(updated, /Did work/);
      assert.equal((updated.match(/worktrace-daily-entry:abc123/g) ?? []).length, 1);
      assert.match(updated, /Updated work/);
      const removed = removeDailyWorkProgress(updated, "abc123");
      assert.doesNotMatch(removed, /Updated work|worktrace-daily-entry:abc123/);
      assert.match(removed, /## Outcome/);
    });

    it("lists progress entries with their multiline details without including later sections", () => {
      const task = [
        "## Progress log",
        "",
        "- Created",
        "- 2026-12-11 09:30 — Started <!-- worktrace-daily-entry:abc123 -->",
        "  First detail",
        "  Second detail",
        "  - Nested detail",
        "",
        "## Outcome",
        "- Final result",
      ].join("\n");
      assert.deepEqual(listProgressEntries(task), [
        "Created",
        "2026-12-11 09:30 — Started\nFirst detail\nSecond detail\n- Nested detail",
      ]);
    });

    it("filters a subtask progress history to entries tagged with that subtask", () => {
      assert.deepEqual(
        subtaskProgressEntries([
          "2026-12-11 10:00 — Parent-only update",
          "2026-12-11 10:05 — 子任务「MEC兼容」：Subtask update",
          "2026-12-11 10:10 — 其他子任务：Another update",
          "2026-12-11 10:15 — MEC兼容: Legacy update",
        ], "MEC兼容"),
        [
          "2026-12-11 10:05 — 子任务「MEC兼容」：Subtask update",
          "2026-12-11 10:15 — MEC兼容: Legacy update",
        ],
      );
    });

    it("normalizes free paragraphs into progress entries when appending", () => {
      const task = [
        "# Task",
        "",
        "## Progress log",
        "",
        "Legacy paragraph",
        "continued on another line",
        "",
        "Another paragraph",
        "",
        "## Outcome",
        "Final result",
      ].join("\n");
      const updated = appendProgressEntry(task, "2026-12-11 10:00 — New update");
      assert.match(updated, /- 2026-12-11 10:00 — New update/);
      assert.match(updated, /- Legacy paragraph\n  continued on another line/);
      assert.match(updated, /- Another paragraph\n\n## Outcome/);
      assert.deepEqual(listProgressEntries(updated), [
        "2026-12-11 10:00 — New update",
        "Legacy paragraph\ncontinued on another line",
        "Another paragraph",
      ]);
    });

    it("updates temporary-task status across today's copies and tombstones deleted tasks", () => {
      const note = [
        "## 临时工作与协作",
        "",
        "- 12:24 — Original entry 🔴 <!-- worktrace-entry:abc123 --> <!-- worktrace-temp-task:abc123 --> <!-- worktrace-temp-status:in-progress -->",
        "",
        "- Continued entry 🔴 <!-- worktrace-entry:def456 --> <!-- worktrace-temp-task:abc123 --> <!-- worktrace-temp-status:in-progress --> <!-- worktrace-temp-carry:abc123 -->",
      ].join("\n");
      const waiting = setManagedEntryStatus(note, "abc123", "waiting");
      assert.equal((waiting.match(/worktrace-temp-status:waiting/g) ?? []).length, 2);
      assert.match(waiting, /Original entry ⏳ 🔴/);
      assert.match(waiting, /Continued entry ⏳ 🔴/);
      assert.deepEqual(
        listManagedEntries(waiting).map(({ status }) => status),
        ["waiting", "waiting"],
      );
      assert.equal(temporaryTaskSection("in-progress"), "## 临时工作与协作");
      assert.equal(temporaryTaskSection("waiting"), "## 临时工作与协作");
      assert.equal(temporaryTaskSection("planned"), undefined);
      assert.equal(temporaryTaskSection("completed"), undefined);

      const deleted = removeManagedEntry(waiting, "def456");
      assert.doesNotMatch(deleted, /Original entry|Continued entry/);
      assert.deepEqual([...removedTemporaryTaskIds(deleted)], ["abc123"]);
    });

    it("adds status icons to existing temporary-work entries", () => {
      const legacy = [
        "## 临时工作与协作",
        "- Legacy entry 🔴 <!-- worktrace-entry:abc123 -->",
        "- Waiting entry 🔵 <!-- worktrace-entry:def456 --> <!-- worktrace-temp-task:def456 --> <!-- worktrace-temp-status:waiting -->",
      ].join("\n");
      assert.equal(
        ensureTemporaryTaskIndicators(legacy),
        [
          "## 临时工作与协作",
          "- Legacy entry 📌 🔴 <!-- worktrace-entry:abc123 --> <!-- worktrace-temp-task:abc123 --> <!-- worktrace-temp-status:planned -->",
          "- Waiting entry ⏳ 🔵 <!-- worktrace-entry:def456 --> <!-- worktrace-temp-task:def456 --> <!-- worktrace-temp-status:waiting -->",
        ].join("\n"),
      );
    });

    it("normalizes duplicated carry-forward indicators and preserves the source urgency", () => {
      const duplicated = [
        "## 临时工作与协作",
        "- Repeated title 🔄 ● 🔄 🟠 <!-- worktrace-entry:def456 --> <!-- worktrace-temp-task:abc123 --> <!-- worktrace-temp-status:in-progress --> <!-- worktrace-temp-carry:abc123 -->",
        "  Existing content",
      ].join("\n");
      const normalized = normalizeTemporaryTaskEntry(
        duplicated,
        "def456",
        "Repeated title",
        "in-progress",
        "high",
      );
      assert.equal(
        normalized,
        [
          "## 临时工作与协作",
          "- Repeated title 🔄 🔴 <!-- worktrace-entry:def456 --> <!-- worktrace-temp-task:abc123 --> <!-- worktrace-temp-status:in-progress --> <!-- worktrace-temp-carry:abc123 -->",
          "  Existing content",
        ].join("\n"),
      );
      assert.equal(
        normalizeTemporaryTaskEntry(normalized, "def456", "Repeated title", "in-progress", "high"),
        normalized,
      );
    });

    it("repairs duplicate status/urgency icons when preparing an existing daily note", () => {
      const duplicated = [
        "## 临时工作与协作",
        "- Repeated title 🔄 ● 🔄 🟠 <!-- worktrace-entry:def456 --> <!-- worktrace-temp-task:abc123 --> <!-- worktrace-temp-status:in-progress --> <!-- worktrace-temp-carry:abc123 -->",
      ].join("\n");
      assert.equal(
        ensureTemporaryTaskIndicators(duplicated),
        [
          "## 临时工作与协作",
          "- Repeated title 🔄 🟠 <!-- worktrace-entry:def456 --> <!-- worktrace-temp-task:abc123 --> <!-- worktrace-temp-status:in-progress --> <!-- worktrace-temp-carry:abc123 -->",
        ].join("\n"),
      );
    });

    it("removes legacy rendered anchors from daily source without changing entries", () => {
      assert.equal(
        stripManagedEntryAnchors(
          '- item <!-- worktrace-entry:abc123 --> <span class="worktrace-entry-anchor" id="worktrace-entry-anchor-abc123"></span>',
        ),
        "- item <!-- worktrace-entry:abc123 -->",
      );
    });

    it("carries only in-progress and waiting temporary tasks into the temporary-work section", () => {
      const previous = [
        "## 临时工作与协作",
        "- 09:00 — Active <!-- worktrace-entry:abc123 --> <!-- worktrace-temp-task:abc123 --> <!-- worktrace-temp-status:in-progress -->",
        "  carried context",
        "- 10:00 — Already here <!-- worktrace-entry:def456 --> <!-- worktrace-temp-task:def456 --> <!-- worktrace-temp-status:waiting -->",
        "- 11:00 — Removed <!-- worktrace-entry:ace456 --> <!-- worktrace-temp-task:ace456 --> <!-- worktrace-temp-status:waiting -->",
        "- 12:00 — Completed <!-- worktrace-entry:bcd123 --> <!-- worktrace-temp-task:bcd123 --> <!-- worktrace-temp-status:completed -->",
        "- 13:00 — Planned <!-- worktrace-entry:cde123 --> <!-- worktrace-temp-task:cde123 --> <!-- worktrace-temp-status:planned -->",
      ].join("\n");
      const current = [
        "## 临时工作与协作",
        "- Already here <!-- worktrace-entry:fed123 --> <!-- worktrace-temp-task:def456 --> <!-- worktrace-temp-status:waiting -->",
        "<!-- worktrace-temp-task-removed:ace456 -->",
      ].join("\n");
      const carry = temporaryWorkCarryForward(previous, current);
      assert.deepEqual(carry.map(({ temporaryTaskId, status }) => ({ temporaryTaskId, status })), [
        { temporaryTaskId: "abc123", status: "in-progress" },
      ]);
      assert.equal(carry[0].title, "Active");
      assert.equal(carry[0].content, "carried context");
      assert.equal(temporaryTaskSection("waiting"), "## 临时工作与协作");
    });

    it("creates a stable Obsidian block reference for each subtask", () => {
      assert.equal(
        subtaskBlockId("12345678-90ab"),
        "worktrace-subtask-12345678-90ab",
      );
    });

    it("validates the latest helper release asset and its digest", () => {
      const digest = "a".repeat(64);
      assert.deepEqual(parseHelperRelease({
        tag_name: "v0.2.15",
        assets: [{
          name: "WorkTraceBridge-0.2.15-macos-arm64.zip",
          browser_download_url: "https://github.com/zjysnow/WorkTrace/releases/download/0.2.15/WorkTraceBridge-0.2.15-macos-arm64.zip",
          digest: `sha256:${digest}`,
        }],
      }), {
        version: "0.2.15",
        asset: {
          name: "WorkTraceBridge-0.2.15-macos-arm64.zip",
          downloadUrl: "https://github.com/zjysnow/WorkTrace/releases/download/0.2.15/WorkTraceBridge-0.2.15-macos-arm64.zip",
          sha256: digest,
        },
      });
      assert.throws(() => parseHelperRelease({
        tag_name: "0.2.15",
        assets: [{
          name: "WorkTraceBridge-0.2.15-macos-arm64.zip",
          browser_download_url: "https://evil.example/bridge.zip",
          digest: `sha256:${digest}`,
        }],
      }), /trusted WorkTrace GitHub release URL/);
      assert.equal(sha256Hex(new TextEncoder().encode("worktrace")), "47930670905486d683b2317daeb12f47e504858f1eed44cbfddbb07ea437c6ad");
    });

    it("compares helper semantic versions", () => {
      assert.equal(compareVersions("0.2.15", "0.2.14"), 1);
      assert.equal(compareVersions("1.0.0", "0.9.9"), 1);
      assert.equal(compareVersions("0.2.14", "0.2.14"), 0);
      assert.equal(compareVersions("0.2.13", "0.2.14"), -1);
      assert.equal(helperUpdateAvailable("0.2.14", "0.2.15"), true);
      assert.equal(helperUpdateAvailable("0.2.15", "0.2.14"), false);
      assert.equal(helperUpdateAvailable(null, "0.2.14"), true);
    });

    it("suggests task references after @ without treating email addresses as mentions", () => {
      const line = "- Progress on @Firmware V4";
      const mention = findTaskMention(line, line.length);
      assert.deepEqual(mention, {
        start: line.indexOf("@"),
        query: "Firmware V4",
      });
      assert.equal(findTaskMention("name@example.com", "name@example.com".length), null);
    });

    it("extracts parent and subtask references from work-log content", () => {
      assert.deepEqual(
        extractTaskReferences(
          "See [[Tasks/Parent|Parent task]] and [[Tasks/Parent#^worktrace-subtask-123|Parent / Subtask]].",
        ),
        [
          { path: "Tasks/Parent", alias: "Parent task" },
          {
            path: "Tasks/Parent",
            blockId: "worktrace-subtask-123",
            alias: "Parent / Subtask",
          },
        ],
      );
    });

    it("formats parent and subtask references as Obsidian links", () => {
      assert.equal(
        formatTaskLink({
          id: "abcdef",
          title: "MEC validation",
          status: "In progress",
          filePath: "Tasks/firmware-12345678.md",
          parentTitle: "Firmware support",
          blockId: "worktrace-subtask-abcdef",
        }),
        "[[Tasks/firmware-12345678#^worktrace-subtask-abcdef|Firmware support / MEC validation]]",
      );
    });

    it("selects parent and subtask references by status for daily-note sections", () => {
      const parent = {
        id: "parent-1",
        taskKind: "long-term" as const,
        title: "Firmware support",
        project: "Firmware",
        dueDate: "",
        urgency: "high" as const,
        completed: false,
        status: "in-progress" as const,
        subtasks: [
          {
            id: "child-1",
            title: "MEC validation",
            urgency: "high" as const,
            status: "in-progress" as const,
            completed: false,
            details: "",
            statusHistory: [],
          },
          {
            id: "child-2",
            title: "Update docs",
            urgency: "low" as const,
            status: "planned" as const,
            completed: false,
            details: "",
            statusHistory: [],
          },
        ],
        statusHistory: [],
        reminderList: "",
        reminderCalendarIdentifier: "",
        linkedToReminder: false,
        filePath: "Tasks/firmware-12345678.md",
      };
      const selected = collectTasksWithStatus([parent], "in-progress");
      assert.deepEqual(selected.map((task) => task.id), ["parent-1", "child-1"]);
      assert.equal(
        formatDailyTaskEntry(selected[1]),
        "- [[Tasks/firmware-12345678#^worktrace-subtask-child-1|Firmware support / MEC validation]] <!-- worktrace-task:child-1:focus -->",
      );
      const waiting = collectTasksWithStatus(
        [{ ...parent, status: "waiting", subtasks: [{ ...parent.subtasks[1], status: "waiting" }] }],
        "waiting",
      );
      assert.deepEqual(waiting.map((task) => task.id), ["parent-1", "child-2"]);
      assert.equal(
        formatDailyTaskEntryInSection(waiting[1], "follow-up"),
        "- [[Tasks/firmware-12345678#^worktrace-subtask-child-2|Firmware support / Update docs]] <!-- worktrace-task:child-2:follow-up -->",
      );
    });

    it("replaces only the managed subtask link block", () => {
      const markdown = [
        "# Parent",
        "",
        "## Subtasks",
        "",
        "<!-- worktrace-subtasks:start -->",
        "<!-- worktrace-subtasks:end -->",
        "",
        "## Progress log",
        "",
        "- Created",
      ].join("\n");
      const updated = replaceManagedBlock(
        markdown,
        "## Subtasks",
        "<!-- worktrace-subtasks:start -->",
        "<!-- worktrace-subtasks:end -->",
        "- [[Tasks/child-12345678|Child]] — In progress",
      );
      assert.match(updated, /\[\[Tasks\/child-12345678\|Child\]\] — In progress/);
      assert.match(updated, /## Progress log\n\n- Created/);
    });

    it("advances dates without relying on fixed week numbers", () => {
      assert.equal(addDays("2026-12-31", 1), "2027-01-01");
    });

    it("reminds once on weekdays after the configured local time", () => {
      const mondayBefore = new Date(2026, 11, 7, 16, 59);
      const mondayAfter = new Date(2026, 11, 7, 17, 0);
      const saturdayAfter = new Date(2026, 11, 12, 18, 0);
      assert.equal(shouldSendDailyLogReminder(mondayBefore, "17:00", ""), false);
      assert.equal(shouldSendDailyLogReminder(mondayAfter, "17:00", ""), true);
      assert.equal(shouldSendDailyLogReminder(mondayAfter, "17:00", "2026-12-07"), false);
      assert.equal(shouldSendDailyLogReminder(saturdayAfter, "17:00", ""), false);
      assert.equal(shouldSendDailyLogReminder(mondayAfter, "25:00", ""), false);
    });

    it("creates calendar notes at or after the configured local time", () => {
      assert.equal(shouldCreateCalendarNotes(new Date(2026, 11, 11, 8, 59), "09:00"), false);
      assert.equal(shouldCreateCalendarNotes(new Date(2026, 11, 11, 9, 0), "09:00"), true);
      assert.equal(shouldCreateCalendarNotes(new Date(2026, 11, 11, 7, 30), "07:15"), true);
      assert.equal(shouldCreateCalendarNotes(new Date(2026, 11, 11, 9, 0), "invalid"), false);
      assert.equal(shouldCreateCalendarNotes(new Date(2026, 11, 11, 9, 0), "25:00"), false);
    });

    it("refreshes the weekly summary once the configured local time has passed", () => {
      const before = new Date(2026, 11, 11, 16, 59);
      const after = new Date(2026, 11, 11, 17, 0);
      const nextDay = new Date(2026, 11, 12, 17, 0);
      assert.equal(shouldRefreshWeeklySummary(before, 5, "17:00", ""), false);
      assert.equal(shouldRefreshWeeklySummary(after, 5, "17:00", ""), true);
      assert.equal(shouldRefreshWeeklySummary(after, 6, "17:00", ""), false);
      assert.equal(shouldRefreshWeeklySummary(nextDay, 5, "17:00", ""), true);
      assert.equal(shouldRefreshWeeklySummary(nextDay, 5, "17:00", "2026-W50"), false);
      assert.equal(shouldRefreshWeeklySummary(after, 8, "17:00", ""), false);
      assert.equal(shouldRefreshWeeklySummary(after, 5, "25:00", ""), false);
    });

    it("extracts work sections and creates a deterministic previous-week summary", () => {
      const daily = [
        "## Work log\n\n- Reviewed the design\n\n## Follow-up\n\n- Ask for approval",
        "## Unplanned work / collaboration\n\n- Helped unblock deployment",
      ];
      assert.deepEqual(extractSectionEntries(daily[0], "## Work log"), ["Reviewed the design"]);
      const week = getIsoWeek(new Date("2026-12-07T12:00:00"));
      const summary = summarizePreviousWeek(week, daily, [], new Map());
      assert.match(summary, /Reviewed the design/);
      assert.match(summary, /Helped unblock deployment/);
    });

    it("summarizes completed tasks from the previous week", () => {
      const week = getIsoWeek(new Date("2026-12-07T12:00:00"));
      const item = {
        id: "task-1",
        taskKind: "long-term" as const,
        title: "Ship release",
        project: "Project A",
        dueDate: "",
        urgency: "medium" as const,
        completed: true,
        status: "completed" as const,
        subtasks: [],
        statusHistory: [{
          status: "completed" as const,
          changedAt: new Date(2026, 11, 3, 11, 0).toISOString(),
        }],
        reminderList: "",
        reminderCalendarIdentifier: "",
        linkedToReminder: false,
        filePath: "Tasks/task-1.md",
      };
      const summary = summarizePreviousWeek(
        week,
        [],
        [item],
        new Map([[item.id, item.statusHistory]]),
      );
      assert.match(summary, /Ship release/);
      assert.match(summary, /上周完成的任务/);
    });

    it("summarizes this week's work and deduplicates repeated daily notes", () => {
      const week = getIsoWeek(new Date("2026-12-07T12:00:00"));
      const item = {
        id: "task-2",
        taskKind: "long-term" as const,
        title: "Ship release",
        project: "Project A",
        dueDate: "",
        urgency: "medium" as const,
        completed: true,
        status: "completed" as const,
        subtasks: [],
        statusHistory: [{
          status: "completed" as const,
          changedAt: new Date(2026, 11, 9, 11, 0).toISOString(),
        }],
        reminderList: "",
        reminderCalendarIdentifier: "",
        linkedToReminder: false,
        filePath: "Tasks/task-2.md",
      };
      const summary = summarizeWeek(
        week,
        ["## 工作记录\n\n- Reviewed the design", "## 工作记录\n\n- Reviewed the design"],
        [item],
        new Map([[item.id, item.statusHistory]]),
      );
      assert.match(summary, /本周完成的任务/);
      assert.match(summary, /本周工作记录/);
      assert.equal((summary.match(/Reviewed the design/g) ?? []).length, 1);
      assert.doesNotMatch(summary, /每日工作记录/);
    });

    it("includes status changes according to local dates at a week boundary", () => {
      const previousTimeZone = process.env.TZ;
      process.env.TZ = "Asia/Shanghai";
      try {
        const week = getIsoWeek(new Date("2026-01-05T02:00:00+08:00"));
        const changedAt = "2026-01-04T18:00:00.000Z";
        const completedItem: WorkItem = {
          id: "task-completed",
          taskKind: "long-term",
          title: "Completed Monday task",
          project: "",
          dueDate: "",
          urgency: "medium",
          completed: true,
          status: "completed",
          subtasks: [],
          statusHistory: [{ status: "completed", changedAt }],
          reminderList: "",
          reminderCalendarIdentifier: "",
          linkedToReminder: false,
          filePath: "Tasks/completed.md",
        };
        const progressingItem: WorkItem = {
          ...completedItem,
          id: "task-progressing",
          title: "Started Monday task",
          completed: false,
          status: "in-progress",
          statusHistory: [{ status: "in-progress", changedAt }],
          filePath: "Tasks/progressing.md",
        };
        const summary = summarizeWeek(
          week,
          [],
          [completedItem, progressingItem],
          new Map([
            [completedItem.id, completedItem.statusHistory],
            [progressingItem.id, progressingItem.statusHistory],
          ]),
        );
        assert.match(summary, /本周完成的任务/);
        assert.match(summary, /本周推进中的任务/);
      } finally {
        if (previousTimeZone === undefined) delete process.env.TZ;
        else process.env.TZ = previousTimeZone;
      }
    });
  });

  describe("bridge executable path", () => {
    it("resolves an app bundle to its actual executable", () => {
      assert.equal(
        bridgeExecutableInAppBundle("/plugins/worktrace/WorkTraceBridge.app"),
        join("/plugins/worktrace/WorkTraceBridge.app", "Contents", "MacOS", "WorkTraceBridge"),
      );
    });

    it("uses the bundled helper automatically when present", () => {
      const automatic = join(
        "/plugins/worktrace",
        "WorkTraceBridge.app",
        "Contents",
        "MacOS",
        "WorkTraceBridge",
      );
      assert.equal(
        resolveBridgeExecutable("/plugins/worktrace", "", (path) => path === automatic),
        automatic,
      );
    });

    it("resolves Obsidian's relative plugin directory against the vault path", () => {
      const absolute = join(
        "/Users/test/Vault",
        ".obsidian",
        "plugins",
        "worktrace",
        "WorkTraceBridge.app",
        "Contents",
        "MacOS",
        "WorkTraceBridge",
      );
      assert.equal(
        resolveBridgeExecutable(
          ".obsidian/plugins/worktrace",
          "",
          (path) => path === absolute,
          "/Users/test/Vault",
        ),
        absolute,
      );
    });

    it("accepts a user-provided app bundle path without trying to execute the bundle directory", () => {
      const executable = join(
        "/other/WorkTraceBridge.app",
        "Contents",
        "MacOS",
        "WorkTraceBridge",
      );
      assert.equal(
        resolveBridgeExecutable("/plugins/worktrace", "/other/WorkTraceBridge.app", (path) => path === executable),
        executable,
      );
    });
  });

  it("creates a progress section when a user removed it", () => {
    assert.equal(
      appendProgressEntry("# Task\n\nBody", "Today — Update"),
      "# Task\n\nBody\n\n## Progress log\n\n- Today — Update\n",
    );
  });

  it("keeps multi-line updates inside one list item", () => {
    assert.equal(
      appendProgressEntry("# Task\n\n## Progress log\n\n## Outcome\n", "Today — Line one\nLine two"),
      "# Task\n\n## Progress log\n\n- Today — Line one\n  Line two\n\n## Outcome\n",
    );
  });
});
