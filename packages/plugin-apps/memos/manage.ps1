# Standalone Windows entry point. The Moon settings page calls this same script.
[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [ValidateSet('status', 'install', 'upgrade', 'uninstall')]
    [string]$Action = 'status',
    [switch]$Json
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$release = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'release.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if (-not $env:LOCALAPPDATA -or $env:OS -ne 'Windows_NT') { throw '需要 Windows 用户环境。' }
$directory = Join-Path $env:LOCALAPPDATA 'Programs\memos-cli'
$binary = Join-Path $directory 'memos-cli.exe'
$pathMarker = Join-Path $directory '.memos-path'
$package = Join-Path $PSScriptRoot 'memos-cli.exe'

function Get-MemosVersion {
    if (-not (Test-Path -LiteralPath $binary -PathType Leaf)) { return '' }
    $info = & $binary --version
    if ($LASTEXITCODE -eq 0 -and "$info" -match '^memos-cli v(\d+\.\d+\.\d+)(?:\s|$)') {
        return $Matches[1]
    }
    throw "安装位置已有无法识别的程序，未做更改。请检查 $binary"
}

function Get-MemosPathDirectory([string]$Entry) {
    return [Environment]::ExpandEnvironmentVariables($Entry.Trim().Trim('"')).TrimEnd('\')
}

# Preserve user-defined PATH entries and unexpanded %variables%.
function Set-MemosPath([bool]$Add) {
    $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
    try {
        $raw = $key.GetValue('Path', $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
        $kind = if ($null -eq $raw) { [Microsoft.Win32.RegistryValueKind]::ExpandString } else { $key.GetValueKind('Path') }
        $entries = [System.Collections.Generic.List[string]]::new()
        if ($raw) { $entries.AddRange([string[]]($raw -split ';')) }
        if ($Add) {
            foreach ($item in ($entries.ToArray() + ([Environment]::GetEnvironmentVariable('Path', 'Machine') -split ';'))) {
                if ((Get-MemosPathDirectory $item) -eq $directory) { return }
            }
            $entries.Add($directory)
            [System.IO.File]::WriteAllText($pathMarker, $directory)
        } else {
            if (-not (Test-Path -LiteralPath $pathMarker -PathType Leaf)) { return }
            # Remove only the exact entry this installer added, never a pre-existing one.
            $index = $entries.LastIndexOf($directory)
            if ($index -ge 0) { $entries.RemoveAt($index) }
        }
        $key.SetValue('Path', ($entries -join ';'), $kind)
        if (-not $Add) { Remove-Item -LiteralPath $pathMarker -Force }
    } finally {
        $key.Dispose()
    }

    # Let Explorer propagate the change to new processes. Existing shells keep their environment.
    if (-not ('Memos.EnvironmentChange' -as [type])) {
        Add-Type -Namespace Memos -Name EnvironmentChange -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll", CharSet=System.Runtime.InteropServices.CharSet.Unicode)]
public static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint msg, UIntPtr wParam, string lParam, uint flags, uint timeout, out UIntPtr result);
'@
    }
    $result = [UIntPtr]::Zero
    [void][Memos.EnvironmentChange]::SendMessageTimeout([IntPtr]65535, 0x1a, [UIntPtr]::Zero, 'Environment', 2, 1000, [ref]$result)
}

function Invoke-MemosInstaller([string]$Command) {
    $source = $package
    $temporary = $null
    try {
        # Running directly from the source checkout needs neither Node.js nor Moon.
        if (-not (Test-Path -LiteralPath $source -PathType Leaf) -or $source -eq $binary) {
            $temporary = Join-Path ([IO.Path]::GetTempPath()) ("memos-" + [guid]::NewGuid() + '.exe')
            $source = $temporary
            if ($Command -eq 'uninstall') {
                Copy-Item -LiteralPath $binary -Destination $source
            } else {
                $url = "https://github.com/ANIAN0/memos-cli/releases/download/v$($release.version)/memos-cli-windows-amd64.exe"
                Invoke-WebRequest -Uri $url -UseBasicParsing -OutFile $source -TimeoutSec 120
            }
        }
        if ($source -eq $package -or $Command -eq 'install') {
            if ((Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash -ne $release.sha256) {
                throw 'memos-cli 发布文件校验失败，已停止。'
            }
        }
        # Run from outside the install directory. The CLI can replace/remove the target synchronously.
        & $source $Command --dir $directory | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'memos-cli 维护失败，请关闭正在使用它的程序后重试。' }
    } finally {
        if ($temporary) { Remove-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue }
    }
}

$current = Get-MemosVersion
switch ($Action) {
    'uninstall' {
        if ($current) { Invoke-MemosInstaller 'uninstall' }
        Set-MemosPath $false
    }
    { $_ -in 'install', 'upgrade' } {
        if (-not $current -or [version]$current -lt [version]$release.version) {
            # The native "update" command selects latest. Use the pinned release for upgrades.
            Invoke-MemosInstaller 'install'
            if ((Get-MemosVersion) -ne $release.version) { throw '未确认安装版本，请重试。' }
        }
        Set-MemosPath $true
    }
}

if ($Action -ne 'status') { $current = Get-MemosVersion }
$paths = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
$onPath = $false
$conflict = ''
foreach ($item in ($paths -split ';')) {
    $folder = Get-MemosPathDirectory $item
    if ($folder -eq $directory) { $onPath = $true; break }
    if (-not $conflict -and $folder -match '^[A-Za-z]:\\' -and [IO.File]::Exists("$folder\memos-cli.exe")) {
        $conflict = $folder
    }
}
$state = [pscustomobject]@{
    installed = [bool]$current
    version = [string]$current
    available = $release.version
    canUpgrade = [bool]($current -and [version]$current -lt [version]$release.version)
    onPath = $onPath
    conflict = $conflict
    executable = $binary
}
if ($Json) { $state | ConvertTo-Json -Compress } else { $state }
