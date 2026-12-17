$ErrorActionPreference = 'Stop'
$PublicKey = '__PUBLIC_KEY__'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$adminSid = New-Object Security.Principal.SecurityIdentifier('S-1-5-32-544')
$systemSid = New-Object Security.Principal.SecurityIdentifier('S-1-5-18')
$isAdmin = @($identity.Groups | ForEach-Object { $_.Value }) -contains $adminSid.Value

# These are the standard Windows OpenSSH locations. Custom sshd configuration
# may need a different location; the subsequent fresh key-login test catches this.
if ($isAdmin) {
    $directory = Join-Path $env:ProgramData 'ssh'
    $target = Join-Path $directory 'administrators_authorized_keys'
} else {
    $directory = Join-Path $env:USERPROFILE '.ssh'
    $target = Join-Path $directory 'authorized_keys'
}
New-Item -ItemType Directory -Force -Path $directory | Out-Null
if ((Test-Path -LiteralPath $target) -and
    ((Get-Item -LiteralPath $target).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'authorized_keys is a reparse point; refusing to change it.'
}
$existed = Test-Path -LiteralPath $target
$oldBytes = $null
$oldAcl = $null
$backup = $null
if ($existed) {
    $oldBytes = [IO.File]::ReadAllBytes($target)
    $oldAcl = Get-Acl -LiteralPath $target
    $backup = $target + '.kuromimi-backup-' + (Get-Date -Format 'yyyyMMdd-HHmmss-ffff')
    [IO.File]::WriteAllBytes($backup, $oldBytes)
    Set-Acl -LiteralPath $backup -AclObject $oldAcl
    $oldAcl.Sddl | Set-Content -LiteralPath ($backup + '.sddl')
}
try {
    $text = if ($existed) { [IO.File]::ReadAllText($target) } else { '' }
    $parts = $PublicKey -split '\s+'
    $alreadyAuthorized = @($text -split '\r?\n' | Where-Object {
        $line = $_ -split '\s+'
        $line.Length -ge 2 -and $line[0] -eq $parts[0] -and $line[1] -eq $parts[1]
    }).Count -gt 0
    if (-not $alreadyAuthorized) {
        if ($text.Length -gt 0 -and -not $text.EndsWith("`n")) { $text += "`r`n" }
        $text += $PublicKey + "`r`n"
    }
    [IO.File]::WriteAllText($target, $text, (New-Object Text.UTF8Encoding($false)))
    $acl = New-Object Security.AccessControl.FileSecurity
    $acl.SetAccessRuleProtection($true, $false)
    $owner = if ($isAdmin) { $adminSid } else { $identity.User }
    $acl.SetOwner($owner)
    $allowed = @($adminSid, $systemSid)
    if (-not $isAdmin) { $allowed += $identity.User }
    foreach ($sid in $allowed) {
        $rule = New-Object Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', 'Allow')
        $acl.AddAccessRule($rule)
    }
    Set-Acl -LiteralPath $target -AclObject $acl
} catch {
    if ($existed) {
        [IO.File]::WriteAllBytes($target, $oldBytes)
        Set-Acl -LiteralPath $target -AclObject $oldAcl
    } elseif (Test-Path -LiteralPath $target) {
        Remove-Item -LiteralPath $target
    }
    throw
}
@{ authorized_keys = $target; backup = $backup; administrator = $isAdmin } | ConvertTo-Json -Compress
