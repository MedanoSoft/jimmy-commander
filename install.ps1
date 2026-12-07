# Installs the latest Jimmy Commander release on Windows:
#
#   irm https://raw.githubusercontent.com/jimmyalcala/jimmy-commander/main/install.ps1 | iex
#
$ErrorActionPreference = "Stop"
$release = Invoke-RestMethod "https://api.github.com/repos/jimmyalcala/jimmy-commander/releases/latest"
$asset = $release.assets | Where-Object { $_.name -like "*_x64-setup.exe" } | Select-Object -First 1
if (-not $asset) { throw "No Windows installer in the latest release." }
$setup = Join-Path $env:TEMP $asset.name
Write-Host "Downloading $($asset.name)"
Invoke-WebRequest $asset.browser_download_url -OutFile $setup
Write-Host "Installing"
# /S: install without asking questions.
Start-Process $setup -ArgumentList "/S" -Wait
Remove-Item $setup
Write-Host "Done. Jimmy Commander is in the Start menu."
