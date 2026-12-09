# VSCode Extensions

Personal VSCode extensions by RyanLin.

## Extensions

| Extension | Path | Description |
| --- | --- | --- |
| Command Shelf | `extensions/command-shelf` | Save VSCode commands as named entries; run them from the right-click menu, edit or delete them, and bind keyboard shortcuts. |
| cJSON Toolkit | `extensions/cjson-toolkit` | ESP32 cJSON toolkit: JSON → cJSON builder code, cJSON C code → JSON tree preview, and JSON key → accessor code generation. |

## Repo Layout

```text
extensions/
  <extension-name>/
    src/
    media/
    test/
    package.json
    README.md
```

Each extension is self-contained with its own `package.json`, source, tests, and build scripts. Build artifacts (`.vsix`, `out/`, `node_modules/`) are not committed.
