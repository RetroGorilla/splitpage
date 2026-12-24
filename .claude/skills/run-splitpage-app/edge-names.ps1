# why: Edge leaves a name per profile folder in Windows' table of 16,384 global atoms after it ends, and a full table
# stops other programs copying to the clipboard. The name is the folder's letters and digits, cut in the middle.
function Get-EdgeProfileName([string]$Leaf) {
  $id = ($Leaf + '.Default') -replace '[^A-Za-z0-9.]', ''
  if ($id.Length -gt 31) { $id = $id.Substring(0, 15) + $id.Substring($id.Length - 16) }
  return "MSEdge.$id"
}

function Remove-EdgeProfileName([string]$Leaf) {
  if ($env:OS -ne 'Windows_NT' -or $Leaf -notlike 'splitpage-edge-*') { return }
  if (-not ('Splitpage.Atoms' -as [type])) {
    Add-Type -Namespace Splitpage -Name Atoms -MemberDefinition @'
[DllImport("kernel32.dll", CharSet=CharSet.Unicode)] public static extern ushort GlobalFindAtomW(string name);
[DllImport("kernel32.dll")] public static extern ushort GlobalDeleteAtom(ushort atom);
'@
  }
  $name = Get-EdgeProfileName $Leaf
  # why: the table counts each registration, so one delete does not always free the name
  for ($i = 0; $i -lt 1000; $i++) {
    $atom = [Splitpage.Atoms]::GlobalFindAtomW($name)
    if (-not $atom) { return }
    $null = [Splitpage.Atoms]::GlobalDeleteAtom($atom)
  }
  throw "$name is still in the atom table"
}
