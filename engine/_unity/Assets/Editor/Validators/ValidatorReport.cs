#if UNITY_EDITOR
using System;

/// <summary>The answer to one batch: a result per validator that was asked for.</summary>
[Serializable]
public sealed class ValidatorReport
{
    public ValidatorResult[] results = new ValidatorResult[0];

    public bool AllOk { get { return results.Length > 0 && Array.TrueForAll(results, r => r.ok); } }
}
#endif
