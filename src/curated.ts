export interface CuratedCommand {
  command: string;
  title: string;
  group: string;
}

export const CURATED: CuratedCommand[] = [
  { command: 'editor.action.revealDefinition', title: '转到定义', group: '导航' },
  { command: 'editor.action.peekDefinition', title: '速览定义', group: '导航' },
  { command: 'editor.action.revealDeclaration', title: '转到声明', group: '导航' },
  { command: 'editor.action.peekDeclaration', title: '速览声明', group: '导航' },
  { command: 'editor.action.goToImplementation', title: '转到实现', group: '导航' },
  { command: 'editor.action.peekImplementation', title: '速览实现', group: '导航' },
  { command: 'editor.action.goToTypeDefinition', title: '转到类型定义', group: '导航' },
  { command: 'editor.action.findReferences', title: '查找引用', group: '导航' },
  { command: 'editor.action.goToLocations', title: '转到位置', group: '导航' },
  { command: 'workbench.action.gotoLine', title: '转到行', group: '导航' },
  { command: 'workbench.action.findInFiles', title: '全局搜索', group: '导航' },

  { command: 'editor.action.rename', title: '重命名符号', group: '编辑' },
  { command: 'editor.action.quickFix', title: '快速修复', group: '编辑' },
  { command: 'editor.action.triggerSuggest', title: '触发建议', group: '编辑' },
  { command: 'editor.action.commentLine', title: '切换行注释', group: '编辑' },
  { command: 'editor.action.blockComment', title: '切换块注释', group: '编辑' },
  { command: 'editor.action.copyLinesDownAction', title: '向下复制行', group: '编辑' },
  { command: 'editor.action.copyLinesUpAction', title: '向上复制行', group: '编辑' },
  { command: 'editor.action.moveLinesUpAction', title: '上移行', group: '编辑' },
  { command: 'editor.action.moveLinesDownAction', title: '下移行', group: '编辑' },
  { command: 'editor.action.deleteLines', title: '删除行', group: '编辑' },
  { command: 'editor.action.insertLineAfter', title: '下方插入行', group: '编辑' },
  { command: 'editor.action.joinLines', title: '合并行', group: '编辑' },
  { command: 'editor.action.transformToUppercase', title: '转为大写', group: '编辑' },
  { command: 'editor.action.transformToLowercase', title: '转为小写', group: '编辑' },
  { command: 'editor.action.sortLinesAscending', title: '行升序排序', group: '编辑' },
  { command: 'editor.action.indentLines', title: '增加缩进', group: '编辑' },
  { command: 'editor.action.outdentLines', title: '减少缩进', group: '编辑' },
  { command: 'editor.action.addSelectionToNextFindMatch', title: '选中下一个相同项', group: '编辑' },

  { command: 'editor.action.formatDocument', title: '格式化文档', group: '格式' },
  { command: 'editor.action.organizeImports', title: '组织导入', group: '格式' },
  { command: 'editor.action.toggleWordWrap', title: '切换自动换行', group: '格式' },
  { command: 'editor.foldAll', title: '全部折叠', group: '格式' },
  { command: 'editor.unfoldAll', title: '全部展开', group: '格式' },

  { command: 'workbench.action.files.saveAll', title: '保存全部', group: '工作区' },
  { command: 'workbench.action.splitEditor', title: '拆分编辑器', group: '工作区' },
  { command: 'workbench.action.terminal.new', title: '新建终端', group: '工作区' },
  { command: 'workbench.action.showCommands', title: '命令面板', group: '工作区' },
  { command: 'workbench.action.reopenClosedEditor', title: '重新打开关闭的编辑器', group: '工作区' },
];
