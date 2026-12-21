$ErrorActionPreference = 'Stop'
$binary = Join-Path $PSScriptRoot 'clients/codex/plugins/kuromimi/kuromimi-mcp.exe'
if (!(Test-Path $binary -PathType Leaf)) { $binary = Join-Path $PSScriptRoot 'clients/antigravity/plugins/kuromimi/kuromimi-mcp.exe' }
$OutputEncoding = New-Object Text.UTF8Encoding($false)
& $binary --cli @args
exit $LASTEXITCODE
