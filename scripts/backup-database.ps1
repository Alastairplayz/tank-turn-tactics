param(
    [Parameter(Mandatory)][string]$ToolsConfig,
    [Parameter(Mandatory)][string]$Destination
)

$ErrorActionPreference = 'Stop'
$config = (Resolve-Path -LiteralPath $ToolsConfig).Path
$directory = (Resolve-Path -LiteralPath $Destination).Path
$stamp = (Get-Date).ToUniversalTime().ToString('yyyyMMddTHHmmssZ')
$archive = Join-Path $directory ("balance-of-power-$stamp.archive.gz")
$partial = "$archive.partial"
if (Test-Path -LiteralPath $archive) { throw 'A backup already exists for this timestamp.' }
& mongodump --config $config --archive=$partial --gzip
if ($LASTEXITCODE -ne 0) { throw 'Database dump failed. The partial output is not a backup.' }
if ((Get-Item -LiteralPath $partial).Length -eq 0) { throw 'Database dump was empty.' }
Move-Item -LiteralPath $partial -Destination $archive
Get-FileHash -LiteralPath $archive -Algorithm SHA256
