# 命令架（Command Shelf）

把 VSCode 命令收藏成条目：右键即用，可增删、可绑快捷键。

## 用法

1. 在编辑器或资源管理器里右键 → **命令架…**
2. 列表里回车运行；右侧按钮依次是 运行 / 编辑 / 绑定快捷键 / 删除
3. 列表底部：**新增命令…**、**导入 / 导出…**

新增时可以从中文精选列表里挑（转到定义、转到声明、查找引用、格式化文档…），也可以搜索全量命令 ID，或手动输入。

## 存储

- 全局：`<globalStorage>/command-shelf.json`，所有项目可见
- 工作区：`<workspace>/.vscode/command-shelf.json`，只在当前文件夹可见，可随仓库提交

```jsonc
{
  "version": 1,
  "commands": [
    {
      "id": "cc_1733900000000_a1b2",
      "name": "转到定义",
      "command": "editor.action.revealDefinition",
      "args": [],
      "group": "导航"
    }
  ]
}
```

## 快捷键

每条命令都会注册为 `commandShelf.dyn.<id>`，标题是 `命令架: <名字>`。
点条目上的键盘按钮会打开 VSCode 原生快捷键设置并定位到该命令，冲突处理交给 VSCode。

## 设置

| 设置 | 默认 | 说明 |
| --- | --- | --- |
| `commandShelf.confirmDelete` | `true` | 删除前弹确认 |
| `commandShelf.showInExplorer` | `true` | 资源管理器右键显示入口 |

## 开发

```bash
npm install
npm run compile      # tsc
npm test             # store smoke test
npm run package      # 生成 .vsix
```

F5 启动扩展宿主调试。
