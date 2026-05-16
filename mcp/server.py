#!/usr/bin/env python3
"""Canvas Study MCP Server — indexes Canvas exports and points Claude to the right files."""

import os
from pathlib import Path

from mcp.server import Server
from mcp.server.stdio import stdio_server
from mcp.types import Tool, TextContent

CANVAS_DIR = Path(os.environ.get("CANVAS_STUDY_DIR", str(Path.home() / "canvas-study")))

SKIP_DIRS = {
    "node_modules", ".git", "__pycache__", ".venv", "venv", "env",
    ".next", ".cache", "dist", "build", ".tox", ".mypy_cache",
    ".pytest_cache", "site-packages", ".ipynb_checkpoints",
}

STUDY_EXTENSIONS = {
    ".pdf", ".pptx", ".ppt", ".docx", ".doc", ".xlsx", ".xls",
    ".ipynb", ".py", ".md", ".txt", ".csv", ".json", ".html",
    ".zip", ".r", ".rmd", ".tex", ".mp4", ".mp3", ".m4a",
    ".png", ".jpg", ".jpeg", ".svg", ".webp",
}


def _walk_files(directory):
    try:
        for entry in sorted(directory.iterdir()):
            if entry.is_dir():
                if entry.name in SKIP_DIRS:
                    continue
                yield from _walk_files(entry)
            elif entry.is_file():
                if entry.name == ".DS_Store":
                    continue
                if entry.suffix.lower() in STUDY_EXTENSIONS:
                    yield entry
    except PermissionError:
        pass


def find_all_courses():
    courses = []
    if not CANVAS_DIR.exists():
        return courses
    for d in sorted(CANVAS_DIR.iterdir()):
        if not d.is_dir():
            continue
        metadata = None
        files_dir = None
        for sub in d.rglob("metadata.json"):
            metadata = sub
            fd = sub.parent / "files"
            if fd.is_dir():
                files_dir = fd
            break
        all_files = list(_walk_files(d))
        if not all_files:
            continue
        courses.append({
            "name": d.name,
            "path": str(d),
            "metadata": str(metadata) if metadata else None,
            "files_dir": str(files_dir) if files_dir else None,
            "file_count": len(all_files),
            "files": [{"name": f.name, "path": str(f), "size": f.stat().st_size, "ext": f.suffix.lower()} for f in all_files],
        })
    return courses


def find_course(query):
    q = query.lower()
    courses = find_all_courses()
    for c in courses:
        if q in c["name"].lower():
            return c
    for c in courses:
        for f in c["files"]:
            if q in f["name"].lower():
                return c
    return None


def search_files(query, course_filter=None):
    q = query.lower()
    results = []
    for c in find_all_courses():
        if course_filter and course_filter.lower() not in c["name"].lower():
            continue
        for f in c["files"]:
            name_lower = f["name"].lower()
            if q in name_lower:
                score = 3
            elif any(w in name_lower for w in q.split()):
                score = 1
            else:
                continue
            results.append({"course": c["name"], "file": f, "score": score})
    results.sort(key=lambda r: -r["score"])
    return results


def format_size(b):
    if b < 1024:
        return f"{b} B"
    if b < 1048576:
        return f"{b/1024:.1f} KB"
    return f"{b/1048576:.1f} MB"


# ── MCP Server ──

app = Server("canvas-study")


@app.list_tools()
async def list_tools():
    return [
        Tool(
            name="list_courses",
            description="List all available Canvas courses with their file counts and paths. Use this first to see what's available.",
            inputSchema={"type": "object", "properties": {}},
        ),
        Tool(
            name="study_course",
            description="Get all files for a course. Returns file paths that Claude can read directly (PDFs, notebooks, slides). Use a keyword like 'finance' or 'leadership'.",
            inputSchema={
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "Course name or keyword"},
                },
                "required": ["query"],
            },
        ),
        Tool(
            name="find_files",
            description="Search for specific files across all courses by keyword. Returns file paths Claude can read.",
            inputSchema={
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "Search term (e.g. 'assignment', 'lecture', 'exam')"},
                    "course": {"type": "string", "description": "Optional: limit to a specific course"},
                },
                "required": ["query"],
            },
        ),
        Tool(
            name="get_metadata",
            description="Get Canvas metadata (assignments, modules, due dates) for a course.",
            inputSchema={
                "type": "object",
                "properties": {
                    "course": {"type": "string", "description": "Course name or keyword"},
                },
                "required": ["course"],
            },
        ),
    ]


@app.call_tool()
async def call_tool(name: str, arguments: dict):
    if name == "list_courses":
        courses = find_all_courses()
        if not courses:
            return [TextContent(type="text", text=f"No courses found in {CANVAS_DIR}")]
        lines = []
        for c in courses:
            lines.append(f"**{c['name']}**")
            lines.append(f"  Path: `{c['path']}`")
            lines.append(f"  Files: {c['file_count']}")
            if c["metadata"]:
                lines.append(f"  Metadata: `{c['metadata']}`")
            by_ext = {}
            for f in c["files"]:
                ext = f["ext"] or "other"
                by_ext[ext] = by_ext.get(ext, 0) + 1
            if by_ext:
                lines.append(f"  Types: {', '.join(f'{e}: {n}' for e, n in sorted(by_ext.items()))}")
            lines.append("")
        return [TextContent(type="text", text="\n".join(lines))]

    elif name == "study_course":
        course = find_course(arguments["query"])
        if not course:
            return [TextContent(type="text", text=f"No course matching '{arguments['query']}'. Use list_courses to see available courses.")]
        lines = [f"# {course['name']}", f"Path: `{course['path']}`", ""]
        if course["metadata"]:
            lines += [f"**Metadata** (assignments, modules, due dates):", f"  Read this file: `{course['metadata']}`", ""]
        by_ext = {}
        for f in course["files"]:
            ext = f["ext"] or "other"
            by_ext.setdefault(ext, []).append(f)
        for ext in sorted(by_ext):
            files = by_ext[ext]
            lines.append(f"**{ext.upper()} files** ({len(files)}):")
            for f in files:
                lines.append(f"  - `{f['path']}` ({format_size(f['size'])})")
            lines.append("")
        lines += ["---", "Ask Claude to read any file path above."]
        return [TextContent(type="text", text="\n".join(lines))]

    elif name == "find_files":
        results = search_files(arguments["query"], arguments.get("course"))
        if not results:
            return [TextContent(type="text", text=f"No files matching '{arguments['query']}'. Try broader terms or use list_courses.")]
        lines = [f"Found {len(results)} files matching '{arguments['query']}':", ""]
        for r in results[:20]:
            f = r["file"]
            lines += [f"- **{f['name']}** ({format_size(f['size'])})", f"  Course: {r['course']}", f"  Path: `{f['path']}`", ""]
        if len(results) > 20:
            lines.append(f"... and {len(results) - 20} more. Narrow your search.")
        return [TextContent(type="text", text="\n".join(lines))]

    elif name == "get_metadata":
        course = find_course(arguments["course"])
        if not course:
            return [TextContent(type="text", text=f"Course '{arguments['course']}' not found.")]
        if not course["metadata"]:
            return [TextContent(type="text", text=f"No metadata.json found for {course['name']}. Files at `{course['path']}`")]
        return [TextContent(type="text", text=f"Metadata for **{course['name']}**:\n\nRead: `{course['metadata']}`\n\nContains assignments, modules, due dates, and announcements.")]

    else:
        return [TextContent(type="text", text=f"Unknown tool: {name}")]


async def _main():
    async with stdio_server() as (read_stream, write_stream):
        await app.run(read_stream, write_stream, app.create_initialization_options())


if __name__ == "__main__":
    import asyncio
    asyncio.run(_main())
