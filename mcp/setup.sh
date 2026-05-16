#!/bin/bash
set -e

echo ""
echo "Canvas MCP Setup"
echo "================"

# ── 1. Check Python ──
if ! command -v python3 &>/dev/null; then
  echo "Python 3 not found. Opening download page..."
  open "https://python.org/downloads"
  echo "Install Python, then run this command again."
  exit 1
fi
echo "✓ Python $(python3 --version | cut -d' ' -f2) found"

# ── 2. Find canvas-export ZIP in Downloads ──
ZIP_FILE=$(ls "$HOME/Downloads"/canvas-export*.zip 2>/dev/null | head -1)
if [ -z "$ZIP_FILE" ]; then
  echo "✗ No canvas-export*.zip found in ~/Downloads"
  echo "  Download your Canvas data using the Chrome extension first."
  exit 1
fi
echo "✓ Found: $(basename $ZIP_FILE)"

# ── 3. Extract server.py ──
SERVER_DIR="$HOME/.canvas-mcp"
mkdir -p "$SERVER_DIR"

if unzip -p "$ZIP_FILE" "canvas-mcp/server.py" > "$SERVER_DIR/server.py" 2>/dev/null && [ -s "$SERVER_DIR/server.py" ]; then
  echo "✓ Extracted server.py from ZIP"
else
  echo "  Downloading server.py from builderslab.nl..."
  curl -sSL "https://builderslab.nl/canvas-mcp/server.py" -o "$SERVER_DIR/server.py"
  echo "✓ Downloaded server.py"
fi

# ── 4. Extract canvas data ──
CANVAS_DIR="$HOME/canvas-study"
mkdir -p "$CANVAS_DIR"
echo "  Extracting canvas data to ~/canvas-study (this may take a minute)..."
unzip -o "$ZIP_FILE" -d "$CANVAS_DIR" -x "canvas-mcp/*" 2>/dev/null | awk 'NR % 50 == 0 { printf "  ... %d files extracted\n", NR }' || true
echo "✓ Canvas data ready"

# ── 5. Install mcp package ──
echo "  Installing mcp Python package..."
pip3 install mcp --quiet --break-system-packages 2>/dev/null || pip3 install mcp --quiet 2>/dev/null || true
echo "✓ mcp package installed"

# ── 6. Configure Cursor ──
CURSOR_CONFIG="$HOME/.cursor/mcp.json"
mkdir -p "$(dirname "$CURSOR_CONFIG")"

python3 - <<PYEOF
import json, os
path = os.path.expanduser("$CURSOR_CONFIG")
config = {}
if os.path.exists(path):
    try:
        with open(path) as f:
            config = json.load(f)
    except:
        pass
if "mcpServers" not in config:
    config["mcpServers"] = {}
config["mcpServers"]["canvas-study"] = {
    "command": "python3",
    "args": [os.path.expanduser("~/.canvas-mcp/server.py")],
    "env": {"CANVAS_STUDY_DIR": os.path.expanduser("~/canvas-study")}
}
with open(path, "w") as f:
    json.dump(config, f, indent=2)
PYEOF
echo "✓ Cursor configured"

echo ""
echo "All done! Restart Cursor to activate the Canvas MCP."
echo ""
