# 周迹（WorkTrace）

WorkTrace 是一个 macOS-only Obsidian 插件 MVP：在 Obsidian 中记录工作事项、进度与结果，并通过本机 EventKit 桥接程序与 Apple 提醒事项同步提醒和完成状态。

- **Obsidian 是工作记录主库**：事项标题、项目、截止日期、进度日志和结果保存在 Markdown 文件中。
- **Apple 提醒事项是跨设备待办与通知面板**：可以在 iPhone、iPad、Mac 等设备查看提醒并完成/重新打开。
- **AI Agent 可读取 Vault 中的 Markdown**：需另外配置 Agent 对 Vault 的访问；WorkTrace 不会自动授予 AI 权限，也不包含 MCP Server。

## 当前功能

- 在 Obsidian 创建事项，填写标题、项目和可选截止日期；在 `WorkTrace/Tasks/` 下生成独立 Markdown 笔记。
- 提供工作面板、完成/重新打开、编辑标题/项目/截止日期和追加进度日志。
- 可从 EventKit 读取并按账户显示可写 Apple 提醒事项清单（例如 `iCloud — 工作`、`Exchange — Tasks`）；用户必须显式选择一个目标清单，WorkTrace 只在所选清单中新建提醒，不会自动创建清单。
- 每个事项使用稳定 UUID，写入提醒备注中的 `[WorkTrace-ID: ...]` 标记进行关联。
- 完成状态双向同步。手机端在 Reminders 中完成或撤销后，Mac 上的插件会在下次轮询时更新 Obsidian；Obsidian 中改变状态则同步到 Reminders。
- 标题和截止日期以 Obsidian 为准；Reminders 中对这些字段的手动修改会在下一次同步时被 Obsidian 内容覆盖。
- 提醒从 Apple Reminders 删除后，Obsidian 工作笔记保留并显示缺失状态；用户可显式重建提醒。删除 Obsidian 笔记不会删除 Apple 提醒事项。
- 支持手动同步和可配置轮询（默认 5 分钟）。进度详情与结果保存在 Obsidian 的 `## Progress log` 和 `## Outcome` 区域。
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
6. 确认事项笔记文件夹和同步间隔。运行“Synchronize Apple Reminders”命令。

插件内也可使用命令面板：

- `Create work item`
- `Open work board`
- `Synchronize Apple Reminders`
- 在事项笔记中使用 `Add progress update to current work item`

## 笔记格式

每个事项是一个可供人和 AI 读取的 Markdown 文件，YAML 元数据保存关联 ID、同步基线和状态。正文大致如下：

```md
# 准备项目复盘

## Progress log

- Dec 8, 2026 at 3:00 PM — Created
- Dec 9, 2026 at 11:30 AM — 完成数据核对，发现两项待确认

## Outcome

在此记录最终结果、影响和结论。
```

事项 ID 和上次同步状态位于 frontmatter。建议正常通过面板或命令操作状态，不要手动改写 `worktraceId`、`lastSyncedCompleted` 等同步字段。可以直接编辑进度和结果正文。

## 跨设备和权限边界

- Apple Reminders 通过 Apple/iCloud 同步；Vault 需通过 Obsidian Sync、iCloud 或其他方式同步。两种同步各自有延迟。
- Reminders 的手机端完成变更先进入 Apple Reminders；Obsidian/Agent 看到更新，需等 Vault 同步到 Mac 且 WorkTrace 轮询运行。
- 插件是桌面端插件；EventKit 桥接只在 Mac 上运行，移动端不能直接调用桥接程序。移动端可操作 Apple 提醒事项。
- 桥接程序列出 Reminders 清单供用户选择；新建提醒时使用所选清单的 EventKit 标识，不按名称猜测账户，也不创建/写入其他清单。同步已有提醒时保留其现有清单位置。
- WorkTrace 不会删除提醒，也不会把工作进度详情同步到 Reminders；本地工作记录不依赖提醒事项备注的同步。
- 如果手动填路径，指向包内的可执行文件，或直接填 `.app` 包路径；不要把 `.app` 文件夹当作可执行程序运行。
- macOS 权限授予给 `WorkTraceBridge`。首次编译/签名变更后，系统可能再次要求授权。
- Reminders 内容及 Vault 中的工作信息可能包含敏感资料。只有向信任的 Agent 授予必要 Vault 范围，并确认其数据处理政策后，才让其汇总工作记录。

## MVP 限制 / 后续工作

- 当前只同步完成状态、标题和截止日期，不处理提醒优先级、重复规则、子任务或完整备注。
- 只有新建提醒使用当前选择的清单；更改目标清单不会自动移动已存在提醒。
- 进度日志和结果目前以 Obsidian Markdown 为权威来源；Reminders 只放简短标题、截止日期和通知。
- 需在真实 Obsidian Vault 和用户明确授权的测试 Reminders 清单中手动验收端到端行为；构建/单测不会访问个人提醒事项。
- Agent/MCP 集成、双端详细字段编辑冲突 UI 和同步历史尚未实现。
