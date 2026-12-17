$ErrorActionPreference = 'Stop'
$script = Join-Path $PSScriptRoot 'clients/codex/plugins/kuromimi/cli.py'
if (!(Test-Path $script)) { $script = Join-Path $PSScriptRoot 'clients/antigravity/plugins/kuromimi/cli.py' }
$OutputEncoding = New-Object Text.UTF8Encoding($false)
if (Get-Command py -ErrorAction SilentlyContinue) {
    & py -3 -X utf8 $script @args
} elseif (Get-Command python -ErrorAction SilentlyContinue) {
    & python -X utf8 $script @args
} else {
    throw 'Install Python 3.9+ first, then retry.'
}
exit $LASTEXITCODE
