# send-request.ps1: sends one sub-agent request from the Proctor to mtos.
#
# The Proctor writes its request as a draft:
#   <project>\.agent-terminal\drafts\<name>.json
# and runs (the app puts this script's path in AGENT_TERMINAL_SEND):
#   powershell -NoProfile -ExecutionPolicy RemoteSigned -File $env:AGENT_TERMINAL_SEND -Name <name>
#
# This script signs the draft with the Proctor's key and writes the signed
# request to <project>\.agent-terminal\requests\<name>.json, then deletes the
# draft. The key itself is never written, printed or put on a command line:
# the file holds only a signature, HMAC-SHA256(key, nonce + "\n" + body), which
# proves the request came from whoever holds the key and fits no other request.
#
# The script lives in the app's own folder, outside the project, so a
# sub-agent can't quietly change it to leak the key.

param([Parameter(Mandatory = $true)][string]$Name)

$ErrorActionPreference = 'Stop'

try {
    if ($Name -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$') {
        throw 'the name must be 1 to 60 letters, digits, dots, dashes or underscores, without .json'
    }
    if ($Name.EndsWith('.json')) { $Name = $Name.Substring(0, $Name.Length - 5) }
    $key = $env:AGENT_TERMINAL_KEY
    $project = $env:AGENT_TERMINAL_PROJECT
    if (-not $key) { throw 'this is not an mtos pane (no AGENT_TERMINAL_KEY)' }
    if ($env:AGENT_TERMINAL_ROLE -ne 'proctor') { throw 'only the Proctor can send requests (in Terminal mode there is no Proctor)' }
    if (-not $project) {
        throw 'no project is open in mtos, so sub-agents are off. Open a project to use sub-agents: click the house at the top left of mtos and pick one'
    }

    $appFolder = Join-Path $project '.agent-terminal'
    $draft = Join-Path (Join-Path $appFolder 'drafts') "$Name.json"
    if (-not (Test-Path -LiteralPath $draft -PathType Leaf)) { throw "there is no draft at .agent-terminal\drafts\$Name.json" }

    # The draft, as text (a byte-order mark, if any, is dropped).
    $body = [IO.File]::ReadAllText($draft, (New-Object Text.UTF8Encoding $false))
    if ($body.Length -gt 0 -and $body[0] -eq [char]0xFEFF) { $body = $body.Substring(1) }
    try { $parsed = $body | ConvertFrom-Json } catch { throw 'the draft is not valid JSON' }
    if ($null -ne $parsed.PSObject.Properties['key']) {
        # Someone put the key in the draft: delete it at once, never send it.
        Remove-Item -LiteralPath $draft -Force
        throw 'the draft contained a "key". It has been deleted. Never write the key anywhere; this script signs the request for you'
    }

    # A fresh random nonce, and the signature.
    $bytes = New-Object byte[] 16
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $nonce = ([BitConverter]::ToString($bytes) -replace '-', '').ToLowerInvariant()
    $hmac = New-Object Security.Cryptography.HMACSHA256 (, [Text.Encoding]::UTF8.GetBytes($key))
    $hash = $hmac.ComputeHash([Text.Encoding]::UTF8.GetBytes($nonce + "`n" + $body))
    $sig = ([BitConverter]::ToString($hash) -replace '-', '').ToLowerInvariant()

    # Write it whole under a temporary name, then rename it: the app only
    # looks at files ending in .json, so it never reads half a request.
    $requests = Join-Path $appFolder 'requests'
    [void](New-Item -ItemType Directory -Force -Path $requests)
    $target = Join-Path $requests "$Name.json"
    $json = New-Object PSObject -Property ([ordered]@{ body = $body; nonce = $nonce; sig = $sig }) | ConvertTo-Json -Compress
    [IO.File]::WriteAllText("$target.tmp", $json, (New-Object Text.UTF8Encoding $false))
    Move-Item -LiteralPath "$target.tmp" -Destination $target -Force
    Remove-Item -LiteralPath $draft -Force

    Write-Output "Sent .agent-terminal/requests/$Name.json. The outcome will be in .agent-terminal/results/$Name.json, and when the sub-agent ends, a summary in .agent-terminal/results/$Name.summary.md."
    exit 0
} catch {
    Write-Output "Not sent: $($_.Exception.Message)"
    exit 1
}
