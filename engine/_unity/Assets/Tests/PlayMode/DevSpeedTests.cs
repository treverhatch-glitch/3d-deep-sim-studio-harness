// The harness's dev speed helper (Assets/Game/StudioDevSpeed.cs) from a Play Mode test: a real-time wait set at normal
// speed goes through Seconds(), and a class pinned to normal speed (STUDIO_GAME_SPEED_1X) runs its clock at 1.
// The online engine job runs this at speed 1 (no variable set): Seconds() then returns the wait as given.
using System.Collections;
using NUnit.Framework;
using UnityEngine;
using UnityEngine.TestTools;

namespace Studio.Game.Tests
{
    public class DevSpeedTests
    {
        [SetUp]
        public void AtItsSpeed()
        {
            if (StudioDevSpeed.Pinned(GetType().FullName)) Time.timeScale = 1f;
        }

        [UnityTest]
        public IEnumerator WaitScalesWithTheSpeed()
        {
            float wait = StudioDevSpeed.Seconds(0.2f);
            Assert.That(StudioDevSpeed.Speed, Is.InRange(1f, 100f));
            Assert.That(wait, Is.LessThanOrEqualTo(0.2f));
            Assert.That(wait, Is.EqualTo(Mathf.Min(0.2f, 0.2f * StudioDevSpeed.Slip / StudioDevSpeed.Speed)).Within(1e-6f));
            float start = Time.realtimeSinceStartup;
            yield return new WaitForSecondsRealtime(wait);
            Assert.That(Time.realtimeSinceStartup - start, Is.GreaterThanOrEqualTo(wait * 0.9f));
        }
    }
}
