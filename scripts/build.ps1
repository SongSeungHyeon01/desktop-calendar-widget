# 설치 파일(dist\Glass Calendar Setup x.y.z.exe)을 만듭니다.  실행: npm run dist
# 프로젝트 경로가 길면 NSIS가 260자 제한에 걸리므로, 잠깐 짧은 드라이브 문자로 연결해서 빌드합니다.
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$used = (Get-PSDrive -PSProvider FileSystem).Name
$letter = 'W', 'V', 'U', 'T', 'R', 'Q', 'P' | Where-Object { $used -notcontains $_ } | Select-Object -First 1
if (-not $letter) { throw '비어 있는 드라이브 문자가 없습니다.' }

subst "${letter}:" "$project"
try {
  Push-Location "${letter}:\"
  npx electron-builder --win nsis
  if ($LASTEXITCODE -ne 0) { throw "빌드 실패 (exit $LASTEXITCODE)" }
  Write-Host "`n완료: $project\dist 폴더의 'Glass Calendar Setup' 파일을 실행해 설치(덮어쓰기)하세요."
} finally {
  Pop-Location
  subst "${letter}:" /D
}
