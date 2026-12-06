# 삼성헬스 개인정보 다운로드(privacy.samsung.com) zip 풀기
#
# privacy.samsung.com 에서 받은 zip 은 AES-256 으로 잠겨 있어 탐색기의 '압축 풀기'로는
# 열리지 않는다. Windows 에 기본으로 들어 있는 tar(bsdtar)는 AES 를 풀 수 있으므로 그걸 쓴다.
# 비밀번호는 신청 건마다 다를 수 있다 — 다운로드 창의 '파일 비밀번호 보내기'로 받는다.
#
#   powershell -ExecutionPolicy Bypass -File tools\unzip-samsung-health.ps1
#   powershell -ExecutionPolicy Bypass -File tools\unzip-samsung-health.ps1 "Samsung Health\261206"
#
# 폴더를 주지 않으면 'Samsung Health' 아래 가장 최근 날짜 폴더(예: 261206)를 쓴다.
# zip 이름에 따라 cloud · health · analytics 폴더로 푼다. 이미 제대로 풀린 것은 건너뛴다.
# 비밀번호는 이 스크립트가 받지 않는다 — tar 가 직접 묻고, 화면에 보이지 않게 입력받는다.

param([string]$Folder)

$ErrorActionPreference = 'Stop'
$tar = Join-Path $env:SystemRoot 'System32\tar.exe'
if (-not (Test-Path $tar)) { Write-Host "Windows tar 를 찾지 못했습니다: $tar" -ForegroundColor Red; exit 1 }

if (-not $Folder) {
  $base = Join-Path (Split-Path $PSScriptRoot -Parent) 'Samsung Health'
  $latest = Get-ChildItem $base -Directory | Where-Object { $_.Name -match '^\d{6}$' } | Sort-Object Name | Select-Object -Last 1
  if (-not $latest) { Write-Host "'$base' 아래에 날짜 폴더(예: 261206)가 없습니다." -ForegroundColor Red; exit 1 }
  $Folder = $latest.FullName
}
$Folder = (Resolve-Path $Folder).Path
Write-Host "폴더: $Folder"

function Get-TargetName([string]$zipName) {
  if ($zipName -like 'samsungcloud_*') { return 'cloud' }
  if ($zipName -like 'SamsungHealthAnalytics_*') { return 'analytics' }
  if ($zipName -like 'samsunghealth_*') { return 'health' }
  return [IO.Path]::GetFileNameWithoutExtension($zipName)
}

# 비밀번호가 틀려도 tar 가 0 으로만 채운 파일을 남기므로, 가장 큰 파일 앞부분에 내용이 있는지 본다.
function Test-RealContent([string]$dir) {
  $f = Get-ChildItem $dir -Recurse -File -ErrorAction SilentlyContinue | Where-Object { $_.Length -gt 0 } |
       Sort-Object Length -Descending | Select-Object -First 1
  if (-not $f) { return $false }
  $buf = New-Object byte[] ([Math]::Min(4096, $f.Length))
  $s = [IO.File]::OpenRead($f.FullName)
  try { [void]$s.Read($buf, 0, $buf.Length) } finally { $s.Close() }
  foreach ($b in $buf) { if ($b -ne 0) { return $true } }
  return $false
}

$zips = Get-ChildItem $Folder -File -Filter '*.zip' | Sort-Object Name
if (-not $zips) { Write-Host 'zip 파일이 없습니다.' -ForegroundColor Yellow; exit 0 }

$failed = @()
foreach ($zip in $zips) {
  $dest = Join-Path $Folder (Get-TargetName $zip.Name)
  Write-Host ''
  Write-Host "== $($zip.Name)  →  $(Split-Path $dest -Leaf)\" -ForegroundColor Cyan
  if ((Test-Path $dest) -and (Test-RealContent $dest)) { Write-Host '   이미 풀려 있습니다. 건너뜁니다.' -ForegroundColor DarkGray; continue }

  $ok = $false
  for ($try = 1; $try -le 3 -and -not $ok; $try++) {
    $partial = "$dest.partial"
    if (Test-Path $partial) { Remove-Item $partial -Recurse -Force }
    New-Item -ItemType Directory -Path $partial | Out-Null
    Write-Host "   비밀번호를 입력하세요 ($try/3, 입력해도 화면에 보이지 않습니다)"
    & $tar -xf $zip.FullName -C $partial
    if ($LASTEXITCODE -eq 0 -and (Test-RealContent $partial)) {
      if (Test-Path $dest) { Remove-Item $dest -Recurse -Force }
      Rename-Item $partial (Split-Path $dest -Leaf)
      $n = (Get-ChildItem $dest -Recurse -File).Count
      Write-Host "   풀었습니다 — 파일 $n 개" -ForegroundColor Green
      $ok = $true
    } else {
      Remove-Item $partial -Recurse -Force
      Write-Host '   비밀번호가 맞지 않거나 풀지 못했습니다.' -ForegroundColor Yellow
    }
  }
  if (-not $ok) { $failed += $zip.Name }
}

Write-Host ''
if ($failed) {
  Write-Host "못 푼 파일: $($failed -join ', ')" -ForegroundColor Red
  Write-Host "privacy.samsung.com 다운로드 창의 '파일 비밀번호 보내기'로 그 신청 건의 비밀번호를 다시 받으세요."
  exit 1
}
Write-Host '모두 풀었습니다.' -ForegroundColor Green
