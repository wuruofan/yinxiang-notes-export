# 印象笔记导出工具

## 项目概述

印象笔记 Web 导出工具，支持选择笔记本/笔记导出为 Markdown 与 ENEX（核心输出标准 Markdown）。

**技术栈：** 原生 JS + CSS，无框架

**关键文件：**
- `public/index.html` — 页面结构
- `public/js/app.js` — 入口初始化
- `public/js/modules/export.module.js` — 导出模块核心逻辑
- `server/services/markdown-exporter.js` — Markdown 导出
- `scripts/verify-*.js` — 验证脚本
- `public/js/modules/api.module.js` — API 封装

---

## 开发进度追踪

每次提交前检查 `PROGRESS.md` 是否需要更新：
- 完成任务项 → 标记完成
- 发现问题 → 记录到待改进
- 阶段切换 → 更新当前任务

跨设备恢复：阅读 `PROGRESS.md` + `README.md`。


---
