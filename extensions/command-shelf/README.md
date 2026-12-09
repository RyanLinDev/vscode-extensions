# Command Shelf

A VSCode extension that saves VSCode commands as named entries: run them from the right-click menu, edit or delete them, and bind keyboard shortcuts.

## Usage

1. Right-click in the editor or Explorer and choose **Command Shelf…**
2. Press Enter in the list to run an entry; the right-side buttons are Run / Edit / Bind Key / Delete
3. At the bottom of the list: **Add command…** and **Import / Export…**

When adding a command, pick from a curated English list (Go to Definition, Go to Declaration, Find References, Format Document…), search the full command-ID list, or type an ID manually.

## Storage

- Global: `<globalStorage>/command-shelf.json`, available in every project
- Workspace: `<workspace>/.vscode/command-shelf.json`, visible only in that folder and safe to commit

```jsonc
{
  "version": 1,
  "commands": [
    {
      "id": "cc_1733900000000_a1b2",
      "name": "Go to Definition",
      "command": "editor.action.revealDefinition",
      "args": [],
      "group": "Navigation"
    }
  ]
}
```

## Keybindings

Each entry is registered as `commandShelf.dyn.<id>` with the title `Shelf: <name>`. The keyboard button opens the native Keyboard Shortcuts editor filtered to that command; VSCode handles conflict resolution.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `commandShelf.confirmDelete` | `true` | Show a confirmation before deleting |
| `commandShelf.showInExplorer` | `true` | Show the entry in the Explorer context menu |

## Development

```bash
npm install
npm run compile      # tsc
npm test             # store smoke test
npm run package      # build the .vsix
```

Press F5 to launch an Extension Development Host.
