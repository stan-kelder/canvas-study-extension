# Canvas MCP Setup for Windows
$ErrorActionPreference = "Stop"

Write-Host ""
Write-Host "Canvas MCP Setup" -ForegroundColor Cyan
Write-Host "================"

# ── 1. Check/install Python ──
$python = Get-Command python -ErrorAction SilentlyContinue
if (-not $python) {
    Write-Host "Python not found. Installing via winget..." -ForegroundColor Yellow
    winget install Python.Python.3 --silent --accept-package-agreements --accept-source-agreements
    # Refresh PATH
    $env:PATH = [System.Environment]::GetEnvironmentVariable("PATH","Machine") + ";" + [System.Environment]::GetEnvironmentVariable("PATH","User")
    $python = Get-Command python -ErrorAction SilentlyContinue
    if (-not $python) {
        Write-Host "Please restart your terminal after Python installs, then run this script again." -ForegroundColor Red
        exit 1
    }
}
Write-Host "✓ Python found"

# ── 2. Find canvas-export ZIP ──
$ZipFile = Get-ChildItem "$env:USERPROFILE\Downloads\canvas-export*.zip" -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $ZipFile) {
    Write-Host "✗ No canvas-export*.zip found in Downloads" -ForegroundColor Red
    Write-Host "  Download your Canvas data using the Chrome extension first."
    exit 1
}
Write-Host "✓ Found: $($ZipFile.Name)"

# ── 3. Extract server.py ──
$ServerDir = "$env:USERPROFILE\.canvas-mcp"
New-Item -ItemType Directory -Force -Path $ServerDir | Out-Null

Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::OpenRead($ZipFile.FullName)
$entry = $zip.Entries | Where-Object { $_.FullName -eq "canvas-mcp/server.py" }

if ($entry) {
    [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, "$ServerDir\server.py", $true)
    Write-Host "✓ Extracted server.py from ZIP"
} else {
    Invoke-WebRequest "https://builderslab.nl/canvas-mcp/server.py" -OutFile "$ServerDir\server.py"
    Write-Host "✓ Downloaded server.py"
}
$zip.Dispose()

# ── 4. Extract canvas data ──
$CanvasDir = "$env:USERPROFILE\canvas-study"
New-Item -ItemType Directory -Force -Path $CanvasDir | Out-Null
Write-Host "  Extracting canvas data..."
Expand-Archive -Path $ZipFile.FullName -DestinationPath $CanvasDir -Force
Write-Host "✓ Canvas data ready"

# ── 5. Install mcp package ──
Write-Host "  Installing mcp Python package..."
python -m pip install mcp --quiet
Write-Host "✓ mcp package installed"

# ── 6. Configure Cursor ──
$CursorConfig = "$env:USERPROFILE\.cursor\mcp.json"
New-Item -ItemType Directory -Force -Path (Split-Path $CursorConfig) | Out-Null

$config = @{ mcpServers = @{} }
if (Test-Path $CursorConfig) {
    try { $config = Get-Content $CursorConfig -Raw | ConvertFrom-Json -AsHashtable } catch {}
}
if (-not $config.ContainsKey("mcpServers")) { $config["mcpServers"] = @{} }
$config["mcpServers"]["canvas-study"] = @{
    command = "python"
    args    = @("$ServerDir\server.py")
    env     = @{ CANVAS_STUDY_DIR = $CanvasDir }
}
$config | ConvertTo-Json -Depth 10 | Set-Content $CursorConfig
Write-Host "✓ Cursor configured"

Write-Host ""
Write-Host "All done! Restart Cursor to activate the Canvas MCP." -ForegroundColor Green
Write-Host ""
