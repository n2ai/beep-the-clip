# Deploys the stack. Reads the shared secret from the backend env file so it is never typed or printed.
#
# Usage:  .\deploy.ps1 -BackendUrl https://your-tunnel.trycloudflare.com
# Needs a valid AWS session first:  aws login
param(
  [Parameter(Mandatory = $true)][string]$BackendUrl,
  [string]$EnvFile = "..\beep-the-clip-backend\.env.docker"
)

$ErrorActionPreference = "Stop"

if (-not $BackendUrl.StartsWith("https://")) {
  throw "BackendUrl must start with https:// (the Lambda sends a secret to it)."
}

$line = Get-Content $EnvFile | Where-Object { $_ -match '^\s*INTERNAL_API_TOKEN\s*=\s*\S' } | Select-Object -First 1
if (-not $line) { throw "INTERNAL_API_TOKEN not found in $EnvFile" }

$env:INTERNAL_API_TOKEN = ($line -split '=', 2)[1].Trim()
$env:BACKEND_URL = $BackendUrl

npx cdk deploy
