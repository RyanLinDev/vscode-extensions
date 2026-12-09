export interface CuratedCommand {
  command: string;
  title: string;
  group: string;
}

export const CURATED: CuratedCommand[] = [
  { command: 'editor.action.revealDefinition', title: 'Go to Definition', group: 'Navigation' },
  { command: 'editor.action.peekDefinition', title: 'Peek Definition', group: 'Navigation' },
  { command: 'editor.action.revealDeclaration', title: 'Go to Declaration', group: 'Navigation' },
  { command: 'editor.action.peekDeclaration', title: 'Peek Declaration', group: 'Navigation' },
  { command: 'editor.action.goToImplementation', title: 'Go to Implementation', group: 'Navigation' },
  { command: 'editor.action.peekImplementation', title: 'Peek Implementation', group: 'Navigation' },
  { command: 'editor.action.goToTypeDefinition', title: 'Go to Type Definition', group: 'Navigation' },
  { command: 'editor.action.findReferences', title: 'Find References', group: 'Navigation' },
  { command: 'editor.action.goToLocations', title: 'Go to Locations', group: 'Navigation' },
  { command: 'workbench.action.gotoLine', title: 'Go to Line', group: 'Navigation' },
  { command: 'workbench.action.findInFiles', title: 'Search in Files', group: 'Navigation' },

  { command: 'editor.action.rename', title: 'Rename Symbol', group: 'Edit' },
  { command: 'editor.action.quickFix', title: 'Quick Fix', group: 'Edit' },
  { command: 'editor.action.triggerSuggest', title: 'Trigger Suggestions', group: 'Edit' },
  { command: 'editor.action.commentLine', title: 'Toggle Line Comment', group: 'Edit' },
  { command: 'editor.action.blockComment', title: 'Toggle Block Comment', group: 'Edit' },
  { command: 'editor.action.copyLinesDownAction', title: 'Copy Line Down', group: 'Edit' },
  { command: 'editor.action.copyLinesUpAction', title: 'Copy Line Up', group: 'Edit' },
  { command: 'editor.action.moveLinesUpAction', title: 'Move Line Up', group: 'Edit' },
  { command: 'editor.action.moveLinesDownAction', title: 'Move Line Down', group: 'Edit' },
  { command: 'editor.action.deleteLines', title: 'Delete Line', group: 'Edit' },
  { command: 'editor.action.insertLineAfter', title: 'Insert Line Below', group: 'Edit' },
  { command: 'editor.action.joinLines', title: 'Join Lines', group: 'Edit' },
  { command: 'editor.action.transformToUppercase', title: 'Transform to Uppercase', group: 'Edit' },
  { command: 'editor.action.transformToLowercase', title: 'Transform to Lowercase', group: 'Edit' },
  { command: 'editor.action.sortLinesAscending', title: 'Sort Lines Ascending', group: 'Edit' },
  { command: 'editor.action.indentLines', title: 'Indent Lines', group: 'Edit' },
  { command: 'editor.action.outdentLines', title: 'Outdent Lines', group: 'Edit' },
  { command: 'editor.action.addSelectionToNextFindMatch', title: 'Select Next Occurrence', group: 'Edit' },

  { command: 'editor.action.formatDocument', title: 'Format Document', group: 'Format' },
  { command: 'editor.action.organizeImports', title: 'Organize Imports', group: 'Format' },
  { command: 'editor.action.toggleWordWrap', title: 'Toggle Word Wrap', group: 'Format' },
  { command: 'editor.foldAll', title: 'Fold All', group: 'Format' },
  { command: 'editor.unfoldAll', title: 'Unfold All', group: 'Format' },

  { command: 'workbench.action.files.saveAll', title: 'Save All', group: 'Workspace' },
  { command: 'workbench.action.splitEditor', title: 'Split Editor', group: 'Workspace' },
  { command: 'workbench.action.terminal.new', title: 'New Terminal', group: 'Workspace' },
  { command: 'workbench.action.showCommands', title: 'Command Palette', group: 'Workspace' },
  { command: 'workbench.action.reopenClosedEditor', title: 'Reopen Closed Editor', group: 'Workspace' },
];
