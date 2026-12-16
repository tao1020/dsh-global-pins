# Global pinned conversations and main-line titles

在 DeepSeek Harness 侧栏跨工作区置顶会话，用 `Cmd/Ctrl+F` 搜索标题和聊天正文，并自动把会话标题整理成不带编号的 `[项目]主线任务`。停用插件即可恢复原侧栏和内置会话标题。插件使用公开的 `sidebar.workspaces` 插槽和 `sessionTitle` 服务，不改动宿主文件。

## 安装与升级

从 [GitHub Releases](https://github.com/tao1020/dsh-global-pins/releases/latest) 复制已发布版本的 `.tgz` 地址，在 DSH 中安装。当前版本为 v1.5.0，可通过该地址下载。使用本地链接的开发者不必重装，更新后请完全退出并重新启动 DSH，让客户端和宿主使用相同版本。

## 整理会话

- 置顶和最近都是快捷入口。会话始终保留在原工作区，两处的置顶、归档和别名状态一致。把会话拖到置顶区即可置顶，点取消置顶不改变原组顺序。把置顶行拖回原工作区可指定插入位置，不支持跨工作区移动。
- 点击「⋯」选择手动排序、最近更新或固定优先。切换模式会保留手动顺序。按最近更新排序时拖动会切换到手动排序。固定优先模式下，拖动置顶行会把它放到固定区，其余置顶行仍按更新时间排序。置顶还可以按项目或自定义分组显示。
- 默认显示最近 7 个自然日，按今天、昨天和更早分组。可改为 1 天、3 个工作日、14 天或 30 天。工作日默认按周一到周五计算。最近不重复显示已置顶、已归档和空白会话。
- 点击工作区标题、箭头或数量即可折叠。全部收起和展开不影响顶部快捷入口。拖动工作区标题可以排序。进入「⋯ → 插件设置」管理固定、隐藏、恢复、只展开当前工作区、项目简称和颜色。多个工作区使用相同简称即可归入同一项目。
- 右键会话可以改名、设置别名、覆盖项目、分叉会话、标为已读或未读、复制 Session ID 或上下移动。在「全局置顶」和「最近会话」的右键菜单里还可以选择「导航到对应工作区」，会自动取消隐藏、展开并滚动到该工作区。会话分叉、阅读状态和权限由宿主同步；已归档会话不显示阅读状态入口。别名只影响本插件，清空后恢复原标题。旧式 `3-[项目]任务` 不会批量改写。鼠标悬停约 400 毫秒或用键盘聚焦，可查看原标题、工作区、时间及本地索引中已有的最近对话摘录。设置中可关闭预览。
- 通过右键多选、`Cmd/Ctrl` 点击或 `Shift` 连选，可以批量置顶、取消置顶、分组、归档或恢复。自定义分组用于置顶视图，分组本身不改变工作区或置顶状态。

**批量归档不会停止任务。** 确认后逐项执行，跳过正在运行的会话；宿主拒绝归档时会列出定时任务、后台任务、子代理等原因。单条归档仍保留宿主的单独确认：选择「归档并停止」会停止活动并删除该会话的定时任务，无法撤销。

## 搜索和隐私

在侧栏或会话顶部点击放大镜，也可按 `Cmd/Ctrl+F`。用空格分隔关键词，如「索引 重建」。可按标题、内容、工作区分类查看，展开筛选可限定项目、工作区、日期、置顶和归档状态。上下键选择，回车打开，Esc 关闭。正文命中支持查看相邻消息、复制和切换命中。拼音首字母和近似匹配只作辅助，多音字或错字不保证命中。

DSH 0.3.0-rc.1 的公开接口只能打开会话，不能将聊天区滚动到指定消息。请在搜索预览里逐条定位和查看高亮。

正文搜索先按范围筛选，再返回前 50 个会话。精确和拼音匹配都没有结果时，才会对至少 4 个字符的关键词尝试一次编辑距离内的近似匹配。

搜索在本机运行，不会把聊天记录或关键词发给外部模型。首次建索引时可先查标题，之后每 20 秒检查更新。**索引含明文，请勿分享或备份 `cache/global-pins-search`。** 索引排除工具调用、工具输出、推理和子代理会话。归档不等于删除索引。

设置保存到 `$DSH_HOME/global-pins/settings.json`，未设置 `DSH_HOME` 时使用 `~/.dsh/global-pins/settings.json`。首次使用会读取当前浏览器的旧排序。可以从插件设置导出或导入 JSON。文件包含别名、项目名、分组和会话标识，可能涉及隐私，建议只保存到自己的私有备份。插件本身不会上传任何文件。配置文件不是聊天记录，也不能代替宿主的置顶和归档数据。保存失败时可点「重试」。如果另一窗口已保存新设置，请先导出本地修改，再点「重新读取」核对磁盘版本。

## 自动会话标题

本插件已合并独立的 `@local/session-title-format`（会话主线标题）插件，不需要再安装两个插件；如果之前装过旧的独立标题插件，请先卸载它，避免重复注册标题提供方。安装时会禁用内置的自由标题提供方，标题形状固定为 `[项目]主线任务`，例如 `[cdc]测试kafkachangefeed`，不再带编号。

- 同一个项目里的局部追问、确认和修复不会替换主线标题；如果自动标题被写窄，而最早请求仍支持更宽的主线，下一次会自动恢复。
- 真正切换到另一个项目或工作流时，需要标题接受后至少 3 条确实支持新任务的新用户消息；只改项目名而任务不变会被拒绝。
- 手动改名后，该会话不再自动更新标题；继续旧会话时，下一次自动标题会去掉旧编号，历史标题事件和日志不会被改写。
- 标题模型只看到最早的请求、中间代表轮次、最近几轮和当前标题，输入有字节上限；工具输出和本地搜索索引不会发给标题模型。标题请求跟随当前会话的模型路由。
- `targetWords`、`targetCjkCharacters`、`maxInputBytes`、`maxOutputTokens`、`timeoutMs` 在本插件的 `cordis.patch.yml` 中配置。更详细的规则见 [docs/TITLES.md](docs/TITLES.md)；旧日志修复脚本见 `scripts/repair-session-logs.py`。

## Development

The bundle registers the public sidebar slot at priority -100. It is not a wrapper around private host components. The host owns session membership, activity checks and authorization. No build step, install script or external search service is required.

```sh
node --check client.js
node --check index.js
npm test
npm pack --dry-run
npx --yes prettier@3.6.2 --check '*.js' 'test/*.test.js' package.json 'locale/*.json'
```

Browser tests exercise hooks and event handlers, not actual desktop rendering, native picker permissions or system keyboard shortcuts. Use synthetic conversations for tests and do not include the private index in bug reports.
