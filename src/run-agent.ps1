# run-agent.ps1: starts one approved sub-agent inside its pane's PowerShell.
#
# agent-terminal copies this file to <project>\.agent-terminal\run-agent.ps1
# before every launch, so edits to that copy never run. It is started as:
#   powershell.exe -NoLogo -NoExit -ExecutionPolicy RemoteSigned -File run-agent.ps1 -TaskFile <task file>
# When claude exits, this script runs the request's check (if it has one, and
# claude exited normally), then ends, and -NoExit leaves a normal PowerShell
# prompt in the pane.
#
# The task never goes through PowerShell's parser or a shell: it is read from
# the task file as data and handed to claude as exactly one argument.

param([Parameter(Mandatory = $true)][string]$TaskFile)

$ErrorActionPreference = 'Stop'
$exitCode = $null
$folderChanged = $false
$checkResult = 'none'   # none (no check), skipped, passed, failed:<code>, timeout or error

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
    if ($job.check) { $checkResult = 'skipped' }   # until it runs

    # The argument list: the task (none when you reopen it: it just carries
    # on), then normal ("manual") permission mode, which asks you before each
    # command, and before each edit outside its own paths.
    $argList = @()
    if ([string]$job.task) { $argList += [string]$job.task }
    $argList += @('--permission-mode', 'manual')
    if ($job.model) { $argList += @('--model', [string]$job.model) }
    # Its Claude Code session: a new one with the ID mtos chose, or, when it is
    # reopened, that same conversation again. (mtos keeps the ID outside the
    # project, so it can't be swapped for another conversation.)
    $sessionId = [string]$job.sessionId
    if ($sessionId -notmatch '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') { throw 'the task file has no valid session ID' }
    if ($job.resume -eq $true) { $argList += @('--resume', $sessionId) } else { $argList += @('--session-id', $sessionId) }
    # It is asked to end its last message with a done line when its task is
    # finished: mtos reads that in its transcript, and runs the check then.
    if ([string]$job.appendPrompt) { $argList += @('--append-system-prompt', [string]$job.appendPrompt) }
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
    } else {
        # A sub-agent that edits: its edits inside the paths you approved go
        # through without asking (allow rules), and the app's own folder in the
        # project can't be edited at all (deny rules, which beat allow rules).
        # Every command still asks. Each rule is one argument; both flags take
        # a list, so they go last.
        $deny = @($job.denyEdits | Where-Object { $_ })
        $allow = @($job.allowEdits | Where-Object { $_ })
        if ($deny.Count -gt 0) { $argList += @('--disallowedTools') + [string[]]$deny }
        if ($allow.Count -gt 0) { $argList += @('--allowedTools') + [string[]]$allow }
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

    if ($job.resume -eq $true) { Write-Host "Reopening sub-agent $($job.name): its conversation continues where it left off..." -ForegroundColor DarkGray }
    else { Write-Host "Starting sub-agent $($job.name)..." -ForegroundColor DarkGray }
    $proc = [Diagnostics.Process]::Start($start)
    $proc.WaitForExit()
    $exitCode = $proc.ExitCode

    # The check: a command that proves the work is done, such as npm test. It
    # runs only if claude exited normally, from the project's top folder, in
    # Command Prompt (cmd.exe /d: without its AutoRun settings; /s /c: run the
    # text between the outer quotes exactly as written). You saw and approved
    # this exact command. If it runs too long, it and everything it started
    # are ended.
    if ($job.check -and $exitCode -eq 0) {
        Write-Host ''
        Write-Host "Running its check: $($job.check)" -ForegroundColor DarkGray
        if ($endNonce) { [Console]::Write([char]27 + ']7717;check-start;' + $endNonce + [char]7) }
        try {
            $check = New-Object System.Diagnostics.ProcessStartInfo
            $check.FileName = Join-Path $env:SystemRoot 'System32\cmd.exe'
            $check.Arguments = '/d /s /c "' + [string]$job.check + '"'
            $check.UseShellExecute = $false
            $check.WorkingDirectory = [string]$job.checkFolder
            $seconds = [int]$job.checkTimeoutSeconds
            if ($seconds -le 0) { $seconds = 600 }
            $checkProc = [Diagnostics.Process]::Start($check)
            if ($checkProc.WaitForExit($seconds * 1000)) {
                $checkProc.WaitForExit()   # and let its output finish
                $checkResult = if ($checkProc.ExitCode -eq 0) { 'passed' } else { "failed:$($checkProc.ExitCode)" }
            } else {
                $checkResult = 'timeout'
                # taskkill /T ends the check and everything it started.
                $kill = New-Object System.Diagnostics.ProcessStartInfo
                $kill.FileName = Join-Path $env:SystemRoot 'System32\taskkill.exe'
                $kill.Arguments = "/T /F /PID $($checkProc.Id)"
                $kill.UseShellExecute = $false
                $kill.CreateNoWindow = $true
                $kill.RedirectStandardOutput = $true
                $kill.RedirectStandardError = $true
                [void][Diagnostics.Process]::Start($kill).WaitForExit(10000)
                Write-Host "The check took longer than $seconds seconds, so it was stopped." -ForegroundColor Red
            }
        } catch {
            $checkResult = 'error'
            Write-Host "Could not run the check: $($_.Exception.Message)" -ForegroundColor Red
        }
    }
} catch {
    Write-Host "Could not run the sub-agent: $($_.Exception.Message)" -ForegroundColor Red
} finally {
    $how = if ($null -eq $exitCode) { 'it did not start' } else { "exit code $exitCode" }
    switch -Regex ($checkResult) {
        '^passed$'  { $how += '; check passed' }
        '^failed:'  { $how += "; check failed with exit code $($checkResult.Substring(7))" }
        '^timeout$' { $how += '; check took too long' }
        '^error$'   { $how += '; check could not run' }
        '^skipped$' { $how += '; check not run' }
    }
    Write-Host ''
    Write-Host "-- agent ended ($how). This is a normal PowerShell now: type exit or click x to close it. --" -ForegroundColor DarkGray
    # A hidden signal for the app (an escape sequence the terminal doesn't show):
    # the sub-agent has ended, so its paths are free again, and how it went.
    $code = if ($folderChanged) { 'folder-changed' } elseif ($null -eq $exitCode) { 'none' } else { [string]$exitCode }
    if ($endNonce) { [Console]::Write([char]27 + ']7717;agent-ended;' + $endNonce + ';' + $code + ';' + $checkResult + [char]7) }
}
