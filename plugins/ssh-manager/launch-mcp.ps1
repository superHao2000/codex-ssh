param(
  [switch]$ResolveOnly
)

# MCP clients may omit PATHEXT from their inherited environment.
# Windows PowerShell needs it to recognize and execute native programs.
if (-not $env:PATHEXT) { $env:PATHEXT = ".COM;.EXE;.BAT;.CMD" }
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$OutputEncoding = [Console]::OutputEncoding

$minimumNodeVersion = [version]"22.12.0"
$nodeCandidates = @()

if ($env:NODE_REPL_NODE_PATH -and (Test-Path -LiteralPath $env:NODE_REPL_NODE_PATH -PathType Leaf)) {
  $nodeCandidates += $env:NODE_REPL_NODE_PATH
}

if ($env:LOCALAPPDATA) {
  $cuaRuntimeRoot = Join-Path $env:LOCALAPPDATA "OpenAI\Codex\runtimes\cua_node"
  if (Test-Path -LiteralPath $cuaRuntimeRoot -PathType Container) {
    $nodeCandidates += Get-ChildItem -LiteralPath $cuaRuntimeRoot -Directory -ErrorAction SilentlyContinue |
      Sort-Object LastWriteTime -Descending |
      ForEach-Object { Join-Path $_.FullName "bin\node.exe" } |
      Where-Object { Test-Path -LiteralPath $_ -PathType Leaf }
  }

  $primaryRuntimeNode = Join-Path $env:LOCALAPPDATA "OpenAI\Codex\runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"
  if (Test-Path -LiteralPath $primaryRuntimeNode -PathType Leaf) {
    $nodeCandidates += $primaryRuntimeNode
  }
}

if ($env:USERPROFILE) {
  $cachedRuntimeNode = Join-Path $env:USERPROFILE ".cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"
  if (Test-Path -LiteralPath $cachedRuntimeNode -PathType Leaf) {
    $nodeCandidates += $cachedRuntimeNode
  }
}

function Get-CompatibleNode([string]$candidatePath) {
  try {
    $versionOutput = & $candidatePath -p "process.versions.node" 2>$null
    $probeExitCode = $LASTEXITCODE
    $versionText = ($versionOutput -join "").Trim()
    if ($probeExitCode -ne 0 -or $versionText -notmatch "^\d+\.\d+\.\d+$") {
      return $null
    }

    $candidateVersion = [version]$versionText
    if ($candidateVersion -lt $minimumNodeVersion) {
      return $null
    }

    return [PSCustomObject]@{
      Path = $candidatePath
      Version = $candidateVersion
    }
  } catch {
    return $null
  }
}

$resolvedRuntime = $null
foreach ($candidate in ($nodeCandidates | Select-Object -Unique)) {
  $resolvedRuntime = Get-CompatibleNode $candidate
  if ($resolvedRuntime) { break }
}
$runtimeSource = "Codex-managed"

if (-not $resolvedRuntime) {
  $userNodeCandidates = @()
  $userNodeCandidates += Get-Command node.exe -CommandType Application -All -ErrorAction SilentlyContinue |
    ForEach-Object { $_.Source }
  if ($env:ProgramFiles) {
    $userNodeCandidates += Join-Path $env:ProgramFiles "nodejs\node.exe"
  }
  if ($env:LOCALAPPDATA) {
    $userNodeCandidates += Join-Path $env:LOCALAPPDATA "Programs\nodejs\node.exe"
  }
  if ($env:APPDATA) {
    $userNodeCandidates += Join-Path $env:APPDATA "nvm\current\node.exe"
  }

  foreach ($candidate in ($userNodeCandidates | Select-Object -Unique)) {
    if (-not $candidate -or -not (Test-Path -LiteralPath $candidate -PathType Leaf)) {
      continue
    }
    $resolvedRuntime = Get-CompatibleNode $candidate
    if ($resolvedRuntime) { break }
  }
  $runtimeSource = "user-installed"
}

if (-not $resolvedRuntime) {
  [Console]::Error.WriteLine("Codex SSH could not find Codex-managed or user-installed Node.js 22.12.0 or newer.")
  exit 1
}

if ($ResolveOnly) {
  [Console]::Out.WriteLine($resolvedRuntime.Path)
  exit 0
}

$serverEntrypoint = Join-Path $PSScriptRoot "dist\server\index.js"
if (-not (Test-Path -LiteralPath $serverEntrypoint -PathType Leaf)) {
  [Console]::Error.WriteLine("Codex SSH server entrypoint was not found: $serverEntrypoint")
  exit 1
}

[Console]::Error.WriteLine("Codex SSH is using $runtimeSource Node.js $($resolvedRuntime.Version)")
& $resolvedRuntime.Path $serverEntrypoint
exit $LASTEXITCODE
