# 周迹（WorkTrace）

WorkTrace 是一个 macOS-only Obsidian 插件：在 Obsidian 中管理跨周任务、每日工作记录和周报，并通过本机 EventKit 桥接程序与 Apple 提醒事项同步截止提醒和完成状态。

- **Obsidian 是工作记录主库**：事项标题、项目、截止日期、进度日志和结果保存在 Markdown 文件中。
- **Apple 提醒事项是跨设备待办与通知面板**：可以在 iPhone、iPad、Mac 等设备查看提醒并完成/重新打开。
- **AI Agent 可读取 Vault 中的 Markdown**：需另外配置 Agent 对 Vault 的访问；WorkTrace 不会自动授予 AI 权限，也不包含 MCP Server。

## 当前功能

- 在 Vault 根目录的 `Tasks/任务总览.md` 中分别管理“长期任务”“限期任务”和“已完成”任务；长期任务和限期任务分组可折叠。
- 任务笔记分别保存在 `Tasks/长期任务/` 和 `Tasks/限期任务/`；现有 `Tasks/临时任务/` 会自动迁移到新目录，旧版 `Tasks/` 根目录任务会自动迁入长期任务目录，旧日报中的临时工作会导入为限期任务笔记。任务完成后自动移动到可见的 `Tasks/已完成/长期任务/` 或 `Tasks/已完成/限期任务/`；旧版隐藏归档内容会迁移到可见的“已完成”目录。
- 限期任务创建时默认进入进行中，必须填写计划截止日期，并同步到所选 Apple 提醒事项清单；完成时记录实际完成日期。长期任务不设截止日期，也不会因创建自动写入当天记录。
- 父任务和子任务都可设置高/中/低三档紧急程度，默认中；总览和任务面板以红/橙/蓝色圆点标示。
- WorkTrace 设置中的 **Projects → Manage projects** 可新增、重命名和移除项目；重命名会更新关联任务，移除会清空关联任务的项目。任务表单会提示已管理的项目，新输入的项目会自动加入列表。
- 任务页标题下提供快捷按钮：添加子任务、记录进展、填写结果或打开今日记录。
- 长期任务表不显示截止日期；限期任务表分别显示计划截止日期和实际完成日期。每行都可编辑任务、管理子任务或删除任务；完成的任务显示在“已完成”分组中，可查看完成记录、重新打开或删除。删除会将任务笔记移入 Obsidian 垃圾箱，不会删除 Apple 提醒事项。任务进入进行中后会自动写入当天工作记录。
- 每个任务一份以标题命名并附短 ID 的 Markdown 笔记（`任务标题-短ID.md`），记录项目、计划截止日期、实际完成时间、状态历史和进展；改标题时文件会同步重命名并保留稳定 ID。
- 任务页标题下有快捷按钮，可添加子任务、记录进展、填写结果或打开今日记录。
- 父任务可有多个子任务；子任务作为结构化条目保存在父任务 Markdown 页面中，可单独编辑标题、状态和进展；子任务进展追加到父任务的 `## Progress log`，并标明子任务来源。子任务由 Obsidian 管理，不单独创建 Apple 提醒。
- 每周使用 Vault 根目录下的 ISO 周目录（如 `Weeks/2026-W50/`），放周报 `周报.md` 与每日 `YYYY-MM-DD.md`。
- 周报包含本周计划和本周总结；总结按本周任务状态变化及日报工作记录分类汇总并去重，不调用 AI。
- 自动文档创建时间默认为本地 9:00，可在 WorkTrace 设置中调整；到达设定时间后，插件会创建当天日记和当周周报。本周总结默认每周五本地 17:00 刷新一次，可在设置中调整星期和时间；Obsidian 未运行而错过时，会在同一周下次启动后补刷新，不覆盖周计划。
- 每日日记只有“工作记录”和“待跟进”两个任务分区。“工作记录”以独立可折叠 callout 展示主任务，不在标题中显示任务类型图标。卡片内用同级的可折叠 Markdown 标题分别显示缩进的子任务和任务日志，互不包含。任务日志嵌入后有一个“记录进展”按钮，打开窗口可选择整体任务或某个子任务；子任务标题旁提供“添加子任务”按钮。子任务进展合并进主任务日志并标记来源。任务转为 waiting 时记入“待跟进”；当天记录不会因后续状态变化而移除。
- 默认在工作日 17:00 提醒填写当天工作记录；可在设置中关闭或修改时间，也可切换系统通知与 Obsidian 内通知。
- WorkTrace 设置提供桥接程序更新检查；确认后从最新 GitHub Release 下载 helper，验证 SHA-256 和 app bundle 签名，再安全替换。
- 日报不自动记录任务起止时间或工时。你可以通过任务状态、进展日志以及当天日记自行补充工作细节。
- 可在任务总览或工作面板中完成/重新打开、编辑标题/项目/计划截止日期/状态和追加进展日志。
- 可从 EventKit 读取并按账户显示可写 Apple 提醒事项清单（例如 `iCloud — 工作`、`Exchange — Tasks`）；用户必须显式选择一个目标清单，WorkTrace 只在所选清单中新建提醒，不会自动创建清单。
- 每个事项使用稳定 UUID，写入提醒备注中的 `[WorkTrace-ID: ...]` 标记进行关联。
- 完成状态双向同步。手机端在 Reminders 中完成或撤销后，Mac 上的插件会在下次轮询或 WorkTrace 窗口重新获得焦点时更新 Obsidian；Obsidian 中改变状态则同步到 Reminders。
- 标题和截止日期以 Obsidian 为准；Reminders 中对这些字段的手动修改会在下一次同步时被 Obsidian 内容覆盖。
- 提醒从 Apple Reminders 删除后，Obsidian 工作笔记保留并显示缺失状态；用户可显式重建提醒。删除 Obsidian 任务笔记不会删除 Apple 提醒事项。
- 支持手动同步、可配置轮询（默认 5 分钟），并在 WorkTrace 窗口重新获得焦点时自动同步。任务状态历史和进度保存在任务笔记；每日执行记录与结果由用户填写在周目录中的日记。
- 同步失败会显示错误通知；不使用 shell 拼接命令，也不开放网络端口。

完成状态依据上次成功同步的基线判断哪一端发生变化，因此误点完成后在任一端撤销，下一次同步都会传播撤销状态。对于布尔完成状态，如果两边从同一基线分别更新并得到不同状态，只有一端能不同于基线；若两边更新到同一状态则自然收敛，不需要“完成优先”规则。

## 构建

要求：

- macOS（EventKit 桥接只支持 macOS）
- Node.js 和 npm
- Xcode Command Line Tools（提供 `swiftc` 与 `codesign`）

```sh
npm install
npm run typecheck
npm test
npm run build
./native/build.sh
npm run package
```

## 自动发布

仓库的 GitHub Actions 会在推送与 `manifest.json` 版本一致的语义版本标签（例如 `0.2.15`）时，使用 macOS ARM64 runner 执行类型检查和测试、构建插件与 EventKit helper，并创建 GitHub Release。Release 会附上 Obsidian 标准文件、完整安装包和独立 helper 包。

发布新版本前：

1. 更新 `package.json`、`package-lock.json`、`manifest.json` 和 `versions.json` 中的版本。
2. 本地运行 `npm run typecheck`、`npm test`、`npm run package`，提交并推送版本变更。
3. 推送一个与 `manifest.json` 完全相同的 tag，例如 `0.2.15`；GitHub Actions 成功后会自动生成对应 Release。

桥接程序目前由 macOS ARM64 runner 构建，使用 ad-hoc 签名，不做 Developer ID 公证；Intel Mac 和 Gatekeeper 首次运行限制尚未纳入自动发布流程。

Obsidian 插件构建产物是根目录中的 `main.js`、`styles.css`，并与 `manifest.json` 一起安装。`npm run package` 会把插件文件与 `WorkTraceBridge.app` 放进 `dist/worktrace/`，可直接将该目录复制到 Vault 的 `.obsidian/plugins/` 下。桥接程序单独构建时生成在：

```text
native/build/WorkTraceBridge.app/Contents/MacOS/WorkTraceBridge
```

## 安装到 Obsidian

1. 在目标 Vault 建立 `.obsidian/plugins/worktrace/` 目录。
2. 运行 `npm run package`，将 `dist/worktrace/` 目录内容复制到该插件目录（确保 `WorkTraceBridge.app` 与 `main.js`、`manifest.json` 同级）。
3. 在 Obsidian 设置 → 第三方插件中启用 **WorkTrace**。
4. WorkTrace 会自动从插件目录中的 `WorkTraceBridge.app/Contents/MacOS/WorkTraceBridge` 定位桥接程序。**WorkTrace Bridge executable** 设置可以留空；只有把桥接程序放到其他位置时才需要覆盖路径。也可粘贴 `.app` 包路径，插件会解析到包内可执行文件。
5. 点击 **Load lists**，首次访问时授予 WorkTraceBridge 提醒事项权限，然后从账户限定的清单列表中选一个目标（例如 `Exchange — 工作`）。没有选择目标清单时，新任务仍可保存在 Obsidian，但不会在 Reminders 创建。
6. 确认任务和周记录文件夹、同步间隔。默认文件夹是 Vault 根目录下的 `Tasks/` 和 `Weeks/`；任务总览会在 `Tasks/任务总览.md` 创建。“Open today's work log”和“Open this week's report”命令可打开对应日记/周报。

从旧版升级时，如果设置仍使用默认的 `WorkTrace/Tasks` 或 `WorkTrace/Weeks`，插件会将对应记录迁移到 Vault 根目录的 `Tasks/`、`Weeks/`。旧版独立子任务页面会迁入父任务的内嵌子任务列表；原页面保存在可见目录 `Tasks/已完成/子任务/` 以便恢复，文档中的旧链接会更新为块引用。旧版隐藏归档中的任务和子任务笔记会自动迁移到可见的“已完成”目录。遇到同名冲突时会保留未迁移的原文件并显示提示。

插件内也可使用命令面板：

- `Create work item`
- `Open work board`
- `Open today's work log`
- `Open this week's report`
- `Synchronize Apple Reminders`
- 在事项笔记中使用 `Add progress update to current work item`

## 笔记格式

每个事项是一个可供人和 AI 读取的 Markdown 文件，YAML 元数据保存关联 ID、同步基线和状态。正文大致如下：

```md
# 准备项目复盘

## Progress log

- 2026-12-08 — Created
- 2026-12-09 — 完成数据核对，发现两项待确认

## Outcome

在此记录最终结果、影响和结论。
```

事项 ID 和上次同步状态位于 frontmatter。文件名使用任务标题和短 ID，例如 `准备项目复盘-a1b2c3d4.md`；短 ID 用于区分同名任务。建议正常通过面板或命令操作状态，不要手动改写 `worktraceId`、`lastSyncedCompleted` 等同步字段。可以直接编辑进度和结果正文。

每日记录包含统一的“工作记录”和“待跟进”。日报顶部的“新增长期任务”和“新增限期任务”按钮分别创建任务；工作记录不接受自由文本条目。每个主任务显示为独立可折叠 callout；卡片内部用缩进、同级的可折叠 Markdown 标题分别显示子任务区和主任务 `## Progress log`。子任务标题旁的“添加子任务”按钮打开子任务创建窗口；任务日志嵌入后有“记录进展”按钮，打开窗口可选择记录整体任务或指定子任务。所有进展追加到父任务的 `## Progress log`，子任务记录以“子任务「名称」”标明来源。限期任务创建时默认进行中并出现在当天工作记录；长期任务创建不会自动加入当天记录，状态转为进行中后加入工作记录，转为 waiting 后记录在待跟进。当天记录作为历史快照保留。

“记录进展”窗口按条目展示任务的 `## Progress log`，只允许新增进展；新增内容会写回任务笔记，并按 Markdown 列表项保存。已有的段落格式内容会在追加进展时转换为列表项。旧日报中的“今日重点”和“临时工作与协作”内容会在日报准备时并入“工作记录”，现有 `Tasks/临时任务/` 笔记会迁移到 `Tasks/限期任务/`，Obsidian 会更新关联链接。长期任务不设截止日期；限期任务必须设置计划截止日期并同步到 Apple 提醒事项，完成时在本地记录实际完成日期。

父任务的 **Subtasks** 操作会打开子任务管理面板；子任务列表也显示在父任务页面的 `## Subtasks` 区域。管理面板可创建/编辑子任务、修改状态或加入当天日记。日记里的子任务链接使用 Obsidian 块引用（`[[父任务#^worktrace-subtask-ID]]`），点击后定位到父任务页面里的对应条目。

在每日笔记的编辑模式中输入 `@`，即可按名称搜索父任务和子任务；选中后会插入相应的内部链接。父任务链接到任务页，子任务链接到父任务页中的具体块。也可以使用 Obsidian 原生的 `[[` 自动补全链接。

每周报顶部提供快捷操作：刷新本周总结、添加本周计划，以及管理/删除通过按钮添加的计划条目。刷新只替换标记的总结区域，不改动本周计划；计划文字可继续手工编辑。自动刷新只针对本周总结。

## 跨设备和权限边界

- Apple Reminders 通过 Apple/iCloud 同步；Vault 需通过 Obsidian Sync、iCloud 或其他方式同步。两种同步各自有延迟。
- Reminders 的手机端完成变更先进入 Apple Reminders；Obsidian/Agent 看到更新，需等 Vault 同步到 Mac 且 WorkTrace 轮询运行。
- 插件是桌面端插件；EventKit 桥接只在 Mac 上运行，移动端不能直接调用桥接程序。移动端可操作 Apple 提醒事项。
- 周目录的自动创建依赖 Obsidian 正在运行；若要求应用关闭时也准点执行，需要独立 macOS 自动化，本插件不包含该能力。
- 桥接程序列出 Reminders 清单供用户选择；新建提醒时使用所选清单的 EventKit 标识，不按名称猜测账户，也不创建/写入其他清单。同步已有提醒时保留其现有清单位置。
- WorkTrace 不会删除提醒，也不会把工作进度详情同步到 Reminders；本地工作记录不依赖提醒事项备注的同步。
- 如果手动填路径，指向包内的可执行文件，或直接填 `.app` 包路径；不要把 `.app` 文件夹当作可执行程序运行。
- macOS 权限授予给 `WorkTraceBridge`。首次编译/签名变更后，系统可能再次要求授权。
- Reminders 内容及 Vault 中的工作信息可能包含敏感资料。只有向信任的 Agent 授予必要 Vault 范围，并确认其数据处理政策后，才让其汇总工作记录。

## MVP 限制 / 后续工作

- 当前只同步父任务的完成状态、标题和截止日期；子任务只存在于 Obsidian，不单独同步为提醒。提醒优先级、重复规则和完整备注尚未实现。
- 紧急程度仅保存在 Obsidian 任务记录和界面中，不同步到 Apple 提醒事项。
- 只有新建提醒使用当前选择的清单；更改目标清单不会自动移动已存在提醒。
- 进度日志和结果目前以 Obsidian Markdown 为权威来源；Reminders 只放简短标题、截止日期和通知。
- 周报总结是规则化分类和去重，不是 AI 生成；真正理解语义、把多条记录提炼成连贯结论需要接入模型。自动刷新只更新总结区域，不覆盖计划。
- 每日提醒只在 Obsidian 运行时调度；若当天设定时间时 Obsidian 未运行，会在当天重新打开后补发。若整天都没有打开 Obsidian，则不会发系统级后台提醒。
- 系统通知需要在 WorkTrace 设置中启用并授予权限。按钮切换为禁用时，WorkTrace 改用 Obsidian 内通知，但不会撤销 macOS 的系统权限；如需撤销权限，请在 macOS 系统设置的通知权限中关闭 Obsidian。
- 桥接程序可在设置 → **WorkTrace Bridge updates** 中检查并更新；更新前会提示确认，下载只接受 `zjysnow/WorkTrace` 的最新 ARM64 helper Release，并校验 GitHub API 提供的 SHA-256 与 app bundle 签名。旧 helper 未带版本标记时会显示为 unknown，并提供更新到当前 Release 的选项。
- 桥接程序更新由用户在设置中手动检查并确认；更新器只允许更新插件旁的内置 `WorkTraceBridge.app`，配置了自定义 helper 路径时需先清空该路径。
- 需在真实 Obsidian Vault 和用户明确授权的测试 Reminders 清单中手动验收端到端行为；构建/单测不会访问个人提醒事项。
- Agent/MCP 集成、用户自定义模板、重复事项和提醒字段的双端冲突处理尚未实现。
