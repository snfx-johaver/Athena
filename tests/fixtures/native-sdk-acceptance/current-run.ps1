param(
  [ValidateSet('plain', 'pinned', 'switch', 'file', 'read', 'deny', 'allow',
    'mcp-deny', 'mcp-allow', 'cancel', 'delegate', 'delegate-restart', 'read-control')]
  [string]$Case = 'plain',
  [ValidateSet('probe', 'adapter')][string]$Mode = 'probe',
  [string]$Candidate = 'cc2cce85',
  [ValidatePattern('^[a-z0-9-]+$')][string]$Fixture = 'current',
  [string]$Image = 'sha256:c9773327185f1ab31f9788f303a98940207af575f763aabbf7689b731c2da058'
)
$ErrorActionPreference = 'Stop'
if ($Case -notmatch '^[a-z0-9-]+$' -or $Image -notmatch '^sha256:[a-f0-9]{64}$') {
  throw 'Use an exact image digest and a lowercase case name.'
}
if ($Mode -eq 'probe' -and $Case -notin @('plain', 'read', 'cancel', 'delegate', 'deny')) {
  throw 'Use adapter mode for this scenario.'
}
$root = '/mnt/fast-cache/snfx-frost-rebuild-20261023-0156/native-sdk-acceptance'
if ($Candidate -notmatch '^[a-f0-9]{8,40}$') {
  throw 'Candidate must be a commit identifier for a frozen fixture copy.'
}
$candidatePath = "$root/candidates/$Candidate"
$script = @"
set -eu
docker run --rm --name nsa-current-$Case --network none \
  --user 1000:1000 --cap-drop ALL --security-opt no-new-privileges \
  --pids-limit 512 --memory 3g --cpus 2 \
  --tmpfs /tmp:rw,exec,size=512m,uid=1000,gid=1000 \
  -v $root/${Fixture}:/fx:ro -v $root/adapter:/sdk:ro \
  -v ${candidatePath}:/repo:ro -v $root/adapter/node_modules:/repo/node_modules:ro \
  -e HOME=/tmp -e CASE=$Case -e PROBE_MODE=$Mode -w /app --entrypoint bash $Image /fx/current-boot.sh
"@
$encoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($script.Replace("`r`n", "`n")))
ssh -o BatchMode=yes -p 2201 root@192.168.1.5 "echo $encoded | base64 -d | bash"
$status = $LASTEXITCODE
Write-Output "NATIVE_CURRENT_EXIT=$status"
exit $status
