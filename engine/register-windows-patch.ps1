param(
    [Parameter(Mandatory)][string]$WindowsRecipe
)
$ErrorActionPreference = 'Stop'
$recipe = (Resolve-Path -LiteralPath $WindowsRecipe).Path
function Assert-Revision([string]$dir, [string]$revision) {
    $actual = git -C $dir rev-parse HEAD
    if ($LASTEXITCODE -ne 0 -or $actual -ne $revision) {
        throw "Expected $revision in $dir, found $actual"
    }
}
Assert-Revision $recipe 'f69a7a568bc1d1a90ca8765514a41cd6dec4c14a'
Assert-Revision (Join-Path $recipe 'ungoogled-chromium') '13b89eae304123f0710f2d33fd0816a2f61d7ffc'
$patchDir = Join-Path $recipe 'patches'
$series = Join-Path $patchDir 'series'
$content = [IO.File]::ReadAllText($series)
foreach ($name in @('webgpu-private-adapter-info.patch', 'windows-icacls-encoding.patch', 'windows-installer-portable-7zip.patch')) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination (Join-Path $patchDir $name) -Force
    if ($name -notin ($content -split '\r?\n')) {
        $content = $content.TrimEnd([char[]]"`r`n") + "`n" + $name + "`n"
    }
}
[IO.File]::WriteAllText($series, $content, [Text.UTF8Encoding]::new($false))
