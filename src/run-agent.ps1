# run-agent.ps1: starts one approved sub-agent inside its pane's PowerShell.
#
# agent-terminal copies this file to <project>\.agent-terminal\run-agent.ps1
# before every launch, so edits to that copy never run. It is started as:
#   powershell.exe -NoLogo -NoExit -ExecutionPolicy RemoteSigned -File run-agent.ps1 -TaskFile <task file>
# When claude exits, this script ends and -NoExit leaves a normal PowerShell
# prompt in the pane.
#
# The task never goes through PowerShell's parser or a shell: it is read from
# the task file as data and handed to claude as exactly one argument.

param([Parameter(Mandatory = $true)][string]$TaskFile)

$ErrorActionPreference = 'Stop'
$exitCode = $null
$folderChanged = $false

# Set by the app for this pane only. Removed again before claude starts, so the
# sub-agent can't read them (and so can't fake its own "ended" signal).
$endNonce = $env:AGENT_TERMINAL_END_NONCE
$taskHash = $env:AGENT_TERMINAL_TASK_SHA256
$claude = $env:AGENT_TERMINAL_CLAUDE
Remove-Item Env:AGENT_TERMINAL_END_NONCE, Env:AGENT_TERMINAL_TASK_SHA256, Env:AGENT_TERMINAL_CLAUDE -ErrorAction SilentlyContinue

# Windows hands a program one command-line string, not a list. This turns one
# argument into the quoted form that the program splits back into exactly the
# original text, whatever quotes, backslashes or spaces it holds. (PowerShell
# 5.1's own & operator gets this wrong: a task with a quote in it can turn into
# extra, real flags. So it is not used for claude.)
function ConvertTo-QuotedArgument([string]$Text) {
    $out = New-Object System.Text.StringBuilder
    [void]$out.Append('"')
    $backslashes = 0
    foreach ($ch in $Text.ToCharArray()) {
        if ($ch -eq [char]92) { $backslashes++; continue }             # a backslash: wait to see what follows
        if ($ch -eq [char]34) {                                          # a quote: double the backslashes, escape it
            [void]$out.Append([string][char]92 * ($backslashes * 2 + 1)).Append([char]34)
        } else {
            [void]$out.Append([string][char]92 * $backslashes).Append($ch)
        }
        $backslashes = 0
    }
    [void]$out.Append([string][char]92 * ($backslashes * 2)).Append([char]34)  # before the closing quote
    return $out.ToString()
}

try {
    if (-not $claude -or [IO.Path]::GetExtension($claude) -ne '.exe' -or -not (Test-Path -LiteralPath $claude -PathType Leaf)) {
        throw 'claude.exe was not found'
    }

    # The task file must be exactly what the app wrote.
    $bytes = [IO.File]::ReadAllBytes($TaskFile)
    $sha = [Security.Cryptography.SHA256]::Create()
    $hash = ([BitConverter]::ToString($sha.ComputeHash($bytes)) -replace '-', '').ToLowerInvariant()
    if (-not $taskHash -or $hash -ne $taskHash) { throw 'the task file changed after the app wrote it' }
    $job = [Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json

    # The argument list: the task, then normal ("manual") permission mode, which
    # asks you before each edit or command.
    $argList = @([string]$job.task, '--permission-mode', 'manual')
    if ($job.model) { $argList += @('--model', [string]$job.model) }
    if ($job.readOnly -eq $true) {
        # Read-only means it can only read and search files in its own folder:
        #   --restricted         no tools that run commands or code, file tools kept
        #                        inside its folder, and the allow rules in your
        #                        settings files don't apply to it;
        #   --strict-mcp-config  no MCP servers (none are given, so none load);
        #   --tools              the only built-in tools it gets: Read, Glob, Grep;
        #   --disallowedTools    and, to be doubly sure, these are refused by name.
        # --tools and --disallowedTools each take a list, so each gets exactly one
        # value and they go last.
        $argList += @('--restricted', '--strict-mcp-config',
            '--tools', 'Read,Glob,Grep',
            '--disallowedTools', 'Bash,PowerShell,Edit,Write,NotebookEdit,WebFetch,WebSearch')
    }

    # The last look at its folder, from inside it, right before claude starts.
    # While this PowerShell runs in a folder, Windows won't let that folder, or
    # any folder above it, be renamed or deleted, so where it is now is where
    # claude will start. It must be exactly the folder the app checked, with no
    # link (junction or symbolic link) anywhere in its path. The app checked it
    # a moment before starting this PowerShell; this closes that last moment.
    $here = (Get-Location).ProviderPath
    $problem = $null
    if (-not [string]::Equals($here.TrimEnd('\'), ([string]$job.folder).TrimEnd('\'), [StringComparison]::OrdinalIgnoreCase)) {
        $problem = "it is in $here, not in $($job.folder)"
    }
    $part = $here
    while (-not $problem -and $part) {
        $item = Get-Item -LiteralPath $part -Force
        if ($item.LinkType) { $problem = "$part is now a link ($($item.LinkType)) to $($item.Target -join ', ')" }
        $part = Split-Path -Parent $part
    }
    if ($problem) {
        $folderChanged = $true
        throw "its folder changed after you approved it: $problem. Nothing was started."
    }

    $start = New-Object System.Diagnostics.ProcessStartInfo
    $start.FileName = $claude
    $start.Arguments = ($argList | ForEach-Object { ConvertTo-QuotedArgument $_ }) -join ' '
    $start.UseShellExecute = $false          # run it in this console, not a new window
    $start.WorkingDirectory = (Get-Location).Path

    Write-Host "Starting sub-agent $($job.name)..." -ForegroundColor DarkGray
    $proc = [Diagnostics.Process]::Start($start)
    $proc.WaitForExit()
    $exitCode = $proc.ExitCode
} catch {
    Write-Host "Could not run the sub-agent: $($_.Exception.Message)" -ForegroundColor Red
} finally {
    $how = if ($null -eq $exitCode) { 'it did not start' } else { "exit code $exitCode" }
    Write-Host ''
    Write-Host "-- agent ended ($how). This is a normal PowerShell now: type exit or click x to close it. --" -ForegroundColor DarkGray
    # A hidden signal for the app (an escape sequence the terminal doesn't show):
    # the sub-agent has ended, so its paths are free again.
    $code = if ($folderChanged) { 'folder-changed' } elseif ($null -eq $exitCode) { 'none' } else { [string]$exitCode }
    if ($endNonce) { [Console]::Write([char]27 + ']7717;agent-ended;' + $endNonce + ';' + $code + [char]7) }
}
