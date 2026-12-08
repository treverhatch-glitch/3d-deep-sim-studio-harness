// The harness's early red (STUDIO_EARLY_RED, docs/NATIVE-ENGINE.md): one line per finished test, appended while the run
// goes on, to the file named by $STUDIO_TEST_LINES ("[studio-test] FAIL <full name>" or "[studio-test] PASS <full name>").
// Unity's own result file comes only at the end. A FAIL line is written once, when a test has finished failed (a test
// the runner retries reports once, with its last result). Unset variable: nothing is written. UNTESTED on a real editor
// by the harness: this uses the Unity Test Framework's run callback (ITestRunCallback, TestRunCallbackAttribute).
using System;
using System.IO;
using NUnit.Framework.Interfaces;
using UnityEngine.TestRunner;

[assembly: TestRunCallback(typeof(Studio.Game.Tests.StudioTestLines))]

namespace Studio.Game.Tests
{
    public class StudioTestLines : ITestRunCallback
    {
        static readonly string Lines = Environment.GetEnvironmentVariable("STUDIO_TEST_LINES");

        public void RunStarted(ITest testsToRun) { }

        public void RunFinished(ITestResult testResults) { }

        public void TestStarted(ITest test) { }

        public void TestFinished(ITestResult result)
        {
            if (string.IsNullOrEmpty(Lines) || result.Test.IsSuite) return;
            var status = result.ResultState.Status;
            if (status != TestStatus.Passed && status != TestStatus.Failed) return;
            try { File.AppendAllText(Lines, $"[studio-test] {(status == TestStatus.Failed ? "FAIL" : "PASS")} {result.FullName}\n"); }
            catch (IOException) { /* a help for the harness, never a condition of the run */ }
        }
    }
}
