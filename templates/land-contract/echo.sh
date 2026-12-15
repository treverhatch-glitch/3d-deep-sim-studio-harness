# Land contract echo: paste into the land script (shell). See README.md in this folder.
# The array lists the hint names this script reads. Leave it empty until the script reads a hint;
# add a name only when the script reads it.
LAND_CONTRACT_HONOURS=()

# Prints "[land-contract] honours v1: NAME_A, NAME_B" with the names sorted; prints the line even when the list is empty.
land_contract_echo() {
  local names
  names=$(printf '%s\n' "${LAND_CONTRACT_HONOURS[@]}" | sed '/^$/d' | LC_ALL=C sort -u | paste -sd, - | sed 's/,/, /g')
  echo "[land-contract] honours v1: ${names}"
}

land_contract_echo
