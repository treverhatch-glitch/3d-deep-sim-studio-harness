// Is a test run a pass? Decided without an engine type, so that plain .NET can test it (tools/EditorTests).
public static class StudioTestVerdict
{
    /// <summary>null for a pass, else why not. Only tests that ran and passed are a pass: a filter that matches nothing ends as Passed too.</summary>
    public static string Why(int passed, int failed, int skipped, string status) =>
        failed > 0 || status == "Failed" ? failed + " test(s) failed"
        : passed == 0 ? "no test ran (" + skipped + " skipped): the filter matches nothing"
        : status != "Passed" ? "the run ended " + status : null;
}
