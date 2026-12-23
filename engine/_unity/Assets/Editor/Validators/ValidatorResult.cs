#if UNITY_EDITOR
using System;
using System.Collections.Generic;

/// <summary>One validator's verdict, as JsonUtility writes it (harness/engines/unity/validator-batch.mjs reads these names).</summary>
[Serializable]
public sealed class ValidatorResult
{
    public string id = "";
    public bool ok;
    public string[] problems = new string[0];
    public long ms;

    /// <summary>ok exactly when there is no problem.</summary>
    public static ValidatorResult Of(string id, List<string> problems)
    {
        return new ValidatorResult { id = id, ok = problems.Count == 0, problems = problems.ToArray() };
    }
}
#endif
