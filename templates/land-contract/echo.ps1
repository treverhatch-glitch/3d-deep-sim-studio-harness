# Land contract echo: paste into the land script (PowerShell). See README.md in this folder.
# The array lists the hint names this script reads. Leave it empty until the script reads a hint;
# add a name only when the script reads it.
$LandContractHonours = @()

# Prints "[land-contract] honours v1: NAME_A, NAME_B", names sorted (ordinal); the line prints even when the list is empty.
function Write-LandContractEcho {
    $names = [string[]]@($LandContractHonours | Where-Object { $_ } | Sort-Object -Unique -CaseSensitive)
    [Array]::Sort($names, [StringComparer]::Ordinal)
    Write-Output ("[land-contract] honours v1: " + ($names -join ', '))
}

Write-LandContractEcho
