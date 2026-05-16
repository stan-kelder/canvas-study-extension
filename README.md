# Canvas Data Exporter (Chrome extension)

Pulls courses, pages, assignments, and files out of any Canvas LMS instance and packages them into a ZIP that the [Canvas Study MCP server](../canvas-mcp/) can index.

## Install

1. Open Chrome → `chrome://extensions`
2. Toggle **Developer mode** on (top-right)
3. Click **Load unpacked**
4. Select this folder: `tools/canvas-extension/`
5. The extension icon appears in your toolbar

## Use

1. Log into your Canvas instance in the same browser (cookies are how it auths).
2. Click the extension icon.
3. Enter your Canvas URL (e.g. `https://canvas.tilburguniversity.edu`) → **Fetch Courses**.
4. Tick the courses you want.
5. Click **Download ZIP**.
6. Unzip somewhere stable, e.g. `~/canvas-study/`.

## What it produces

```
canvas-export.zip
└── <course-slug>/
    ├── metadata.json    # Canvas API: assignments, modules, announcements, due dates
    └── files/
        └── <downloaded files>
```

This layout matches what the MCP server expects — see [`../canvas-mcp/AGENTS.md`](../canvas-mcp/AGENTS.md).

## Permissions explained

| Permission | Why |
|------------|-----|
| `cookies` | Reuse your Canvas login session |
| `downloads` | Save the ZIP to disk |
| `tabs` / `activeTab` | Detect the active Canvas tab for URL hints |
| `host_permissions: instructure.com, canvas.*` | Make API calls to Canvas |

No data leaves your machine. Everything is fetched from Canvas and written locally.

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| "Fetch failed" | Confirm you're logged into Canvas in the same Chrome profile |
| Empty course list | Some Canvas tenants block self-service API; try a different course view |
| Some files skipped | Canvas restricts files behind quizzes/SCORM — those won't export |

## Next step

After unzipping, point the MCP server at the unzip folder. See [`../canvas-mcp/README.md`](../canvas-mcp/README.md).
