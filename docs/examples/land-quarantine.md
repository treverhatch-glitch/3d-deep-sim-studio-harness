# A Unity land script that leaves quarantined tests out (`docs/examples/land-quarantine.md`)

`engines.<x>.quarantine` and `targetRed: "past"` work only when the land script leaves the quarantined tests out
(docs/ENGINE-TRACKS.md, "The quarantine list"). The harness tells every run three variables:

- `STUDIO_QUARANTINE`: the names joined by `;`. `STUDIO_QUARANTINE_FILE`: a file with one name per line.
- `STUDIO_UNITY_QUARANTINE_FILTER` (Unity only): the names as a ready `-testFilter` value, each prefixed `!`, joined by
  `;` with no spaces (`!A;!B`). Unity's manual says `!` negates a name. It is set only when names are quarantined and the
  run has no filter of its own. A run with a filter of its own (focus mode, a by-name retry) gets its quarantined names
  left out of that list by the harness, and no new variable. A name with `;`, `"` or a newline is never put in the
  filter: the train logs one warning and that test stays judged.

The land script adds, to the Edit Mode and Play Mode starts, `-testFilter "<value>"` when the variable is set and it
passes no `-testFilter` of its own, and prints `[quarantine] honoured`. A script with a `-testFilter` it cannot merge
prints `[quarantine] not honoured: <why>` and changes nothing; the harness then stops instead of landing past the red.
Whether a positive name and a negation can share one filter is not in Unity's manual; the online job `engine-unity-real`
records it (case `mixed`); until you have read that result, do not build a filter that mixes the two.

PowerShell (`$unityArgs` is the array the script passes to the editor):

```powershell
$qf = $env:STUDIO_UNITY_QUARANTINE_FILTER
if ($qf -and -not ($unityArgs -contains '-testFilter')) { $unityArgs += @('-testFilter', $qf); Write-Output '[quarantine] honoured' }
elseif ($qf) { Write-Output '[quarantine] not honoured: the script already passes its own -testFilter' }
```

bash (`unity_args` is the array):

```bash
if [ -n "${STUDIO_UNITY_QUARANTINE_FILTER:-}" ]; then
  case " ${unity_args[*]} " in
    *" -testFilter "*) echo "[quarantine] not honoured: the script already passes its own -testFilter" ;;
    *) unity_args+=(-testFilter "$STUDIO_UNITY_QUARANTINE_FILTER"); echo "[quarantine] honoured" ;;
  esac
fi
```

What is tested: the variables and the filter string (qa unit `330l`); the harness reading both lines; and, in the online
job `engine-unity-real`, a real editor run with `-testFilter "!<failing test>"` (case `quarantine`). Not tested: the
bash and PowerShell snippets themselves, which run in no check.
