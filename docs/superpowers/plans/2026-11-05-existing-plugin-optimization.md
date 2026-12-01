# 现有插件优化 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 修复现有工作流的正确性与恢复问题，统一重绘 UI，减少无效计算和重复请求。
**Architecture:** 保留原生 JS、Chrome MV3、模块消息与存储前缀；在任务所有者层修复状态，不引入新业务模块。
**Tech Stack:** JavaScript、CSS、Node内置测试、Playwright、Chromium。
**Spec:** ../specs/2026-11-05-existing-plugin-optimization.md

## Global Constraints
- 用户要求原目录落盘；无 Git，使用完整外部备份与逐文件差异审查。
- 新业务功能不实施；现有发布默认值不擅改，卡数据不落盘。
- 每项行为修复先复现失败，再修改；前端视觉用浏览器截图校验。

## Review Focus
- 停止发生在系列中间、网络响应丢失、popup与side panel同时打开。
- 切换iframe时文件/输入/在途任务保留；重载扩展时不假称恢复成功。
- 下载取消发生在await期间、SW重启后原下载仍运行。
- 页面绑卡返回业务ok:false、超时但页面未终止。
- 快速两次导入、下载被拒、隐藏diff页面与重复换列。

### Task 1: 上户任务正确性与并发责任
**Files:** 06/content.js、06/popup.js、bg/06.js、tools/verify-m06-*.mjs。
**Interfaces:** 保持现有__m:m06消息；必要的运行认领/节点存档归属同一owner，状态带runId与稳定节点键。
- [ ] 添加并观察部分停止/失败续建、在途重复提交、写操作未知结果的失败测试。
- [ ] 只完成全部节点才完成系列；保存已创建节点ID；不对未知创建POST盲重试；同run任务单飞，停止路由固定owner。
- [ ] 修复同户占位创意Promise缓存与扫描截断标记；保留现有并发配置。
- [ ] 跑创意、广告主、池与真实浏览器续建回归。

### Task 2: 下载/绑卡/列同步
**Files:** bg/03.js、bg/04.js、03/content.js、06/billing.js、07/popup.js、02/content.js、02/popup.js及专项工具。
- [ ] 用可控的原生下载和页面结果复现错误成功、超时重叠、取消竞态和恢复重复。
- [ ] 统一业务结果判定，页面任务互斥，超时不进入重叠动作；不改变卡数据存储。
- [ ] 通过downloadId核对恢复，await后核对取消，恢复和终态触发pump；向content正确发送状态。
- [ ] 列同步按任务owner隔离；运行专项回归与既有绑定/列同步测试。

### Task 3: 导出管线与共享控件
**Files:** 01/workbench.js、shared/js/ui.js及新的行为回归工具。
- [ ] 失败测试覆盖导入代次、下载失败不清规则、换列后监听释放。
- [ ] 下载返回Promise/结果；最后一次导入生效；diff按需计算；正确destroy监听/observer；保留全部导出逻辑。
- [ ] 跑导出逻辑、真文件与性能回归，报告可比指标。

### Task 4: 外壳和UI重绘
**Files:** ui/shell.js/css、ui/panel.js/css、shared/css/tokens.css与模块CSS/必要HTML。
- [ ] Playwright先复现切模块丢文件及04在400px溢出。
- [ ] 已打开模块按需保留iframe实例，active id兼容现有选择器；不持久化卡片输入。
- [ ] 重绘现有界面；400px弹窗及360/400/560/1440px布局截图，暗色、焦点及错误状态可读。
- [ ] 文件导入→切换→返回仍保留，所有原入口可达，浏览器无未捕获异常。

### Task 5: 独立审查与交付
- [ ] 各任务由另一审查者检查正确性和范围；修复可重复的回归。
- [ ] 跑静态、冒烟、guard、导出/上户/下载/列同步专项与Playwright。
- [ ] 版本统一升级，记录实际验证和未完成的线上验收；提供截图、变更文档和备份位置。
