<#
.SYNOPSIS
  Shows a new single-use pairing code and QR code for the mobile app (valid 5 minutes).
#>
[CmdletBinding()]
param()
. "$PSScriptRoot\common.ps1"
if (-not (Test-Gateway)) { Write-Fail 'Local AI Studio is not running. Start it with .\scripts\start.ps1'; exit 1 }
# Single quotes only: Windows PowerShell 5.1 strips double quotes from native-command arguments.
$code = @'
import httpx, qrcode, sys
from studio import localauth
r = httpx.post('http://127.0.0.1:%PORT%/api/v1/auth/pairing-code', timeout=10,
               headers={localauth.HEADER: localauth.read_token() or ''})
r.raise_for_status()
d = r.json()
for u in d['urls']:
    print('Server URL  :', u)
print('Pairing code:', d['code'], ' (valid 5 minutes, single use)')
qr = qrcode.QRCode(border=1)
qr.add_data(d['qr_uri'])
qr.print_ascii(invert=True)
'@.Replace('%PORT%', "$ApiPort")
Invoke-Backend -c $code
