param([Parameter(Mandatory)][string]$Address,[int]$Port=18766)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$dir=$PSScriptRoot
$exe=Join-Path $dir 'kuromimi-sync.exe'
$net=Get-NetIPAddress -IPAddress $Address -AddressFamily IPv4
$id=[Security.Principal.WindowsIdentity]::GetCurrent()
$name='KuroMimi-Sync'
if(Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue){throw "Service already installed"}
$principal=New-ScheduledTaskPrincipal -UserId $id.Name -LogonType S4U -RunLevel Limited
$settings=New-ScheduledTaskSettingsSet -StartWhenAvailable -RestartCount 30 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$action=New-ScheduledTaskAction -Execute $exe -Argument "-listen $($Address):$Port" -WorkingDirectory $dir
$trigger=New-ScheduledTaskTrigger -AtStartup
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Principal $principal -Settings $settings | Out-Null
New-NetFirewallRule -Name $name -DisplayName $name -Program $exe -Direction Inbound -Protocol TCP -LocalPort $Port -LocalAddress $Address -RemoteAddress LocalSubnet -Action Allow | Out-Null
Start-ScheduledTask -TaskName $name
Start-Sleep -Seconds 2
(Get-ScheduledTask -TaskName $name).State
(Get-ScheduledTaskInfo -TaskName $name).LastTaskResult
if ((Get-ScheduledTask -TaskName $name).State -ne 'Running') {throw "Sync did not start"}
$ca=Get-Content -Raw -LiteralPath (Join-Path $dir 'ca.pem')
@{address=$Address;port=$Port;ca=$ca} | ConvertTo-Json | Set-Content -Encoding UTF8 -LiteralPath (Join-Path $dir 'service.json')
