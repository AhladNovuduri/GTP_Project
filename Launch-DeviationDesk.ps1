param([string]$NodePath, [switch]$Test)
$ErrorActionPreference = 'Stop'

if (-not $NodePath) {
    $installed = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($installed) { $NodePath = $installed.Source }
}
if (-not $NodePath) {
    $git = Get-Command git -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($git -and $git.Source -like '*CodexPrimaryRuntime*') {
        $runtime = Split-Path (Split-Path (Split-Path (Split-Path $git.Source)))
        $candidate = Join-Path $runtime 'node\bin\node.exe'
        if (Test-Path -LiteralPath $candidate -PathType Leaf) { $NodePath = $candidate }
    }
}
if (-not $NodePath) { throw 'Node.js 24 or later is required. Supply its executable with -NodePath.' }

Push-Location -LiteralPath $PSScriptRoot
try {
    if ($Test) {
        & $NodePath --test workflow.test.mjs server.test.mjs operations.test.mjs integrations.test.mjs
    } else {
        foreach ($role in @('INVESTIGATOR', 'QA', 'OPERATOR', 'SENSOR')) {
            $name = "DD_${role}_TOKEN"
            $value = [Environment]::GetEnvironmentVariable($name, 'Process')
            if (-not $value) {
                $value = [Guid]::NewGuid().ToString('N')
                [Environment]::SetEnvironmentVariable($name, $value, 'Process')
                Write-Host "$role access token  $value"
            }
        }
        if (-not $env:DD_DB) {
            $data = Join-Path $PSScriptRoot '.local'
            New-Item -Path $data -ItemType Directory -Force | Out-Null
            $env:DD_DB = Join-Path $data 'deviationdesk.sqlite'
        }
        & $NodePath start.mjs
    }
    if ($LASTEXITCODE -ne 0) { throw "Node exited with status $LASTEXITCODE." }
} finally {
    Pop-Location
}

