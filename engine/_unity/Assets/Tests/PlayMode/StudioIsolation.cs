// A Play Mode test that leaves more than MaxObjects objects behind fails under its own name, and what it left is removed,
// so the next test starts as it would alone. Another test assembly takes the same check with the same assembly attribute.
using System;
using System.Collections.Generic;
using System.Linq;
using NUnit.Framework;
using NUnit.Framework.Interfaces;
using UnityEngine;
using UnityEngine.SceneManagement;

[assembly: Studio.Game.Tests.StudioIsolation]

namespace Studio.Game.Tests
{
    [AttributeUsage(AttributeTargets.Assembly | AttributeTargets.Class)]
    public sealed class StudioIsolationAttribute : Attribute, ITestAction
    {
        public int MaxObjects = 500;
        HashSet<GameObject> before;
        HashSet<Scene> scenes;

        public ActionTargets Targets => ActionTargets.Test;

        static GameObject[] All() => UnityEngine.Object.FindObjectsByType<GameObject>(FindObjectsInactive.Include, FindObjectsSortMode.None);

        public void BeforeTest(ITest test)
        {
            before = new HashSet<GameObject>(All());
            scenes = new HashSet<Scene>(Enumerable.Range(0, SceneManager.sceneCount).Select(SceneManager.GetSceneAt));
        }

        public void AfterTest(ITest test)
        {
            // A scene the test loaded goes with the next scene load: only what it made in the scenes that were there counts.
            var left = All().Where(o => !before.Contains(o) && (scenes.Contains(o.scene) || o.scene.name == "DontDestroyOnLoad")).ToArray();
            foreach (var o in left) if (o != null) UnityEngine.Object.DestroyImmediate(o);
            Assert.LessOrEqual(left.Length, MaxObjects, $"[group-isolation] {test.FullName} left {left.Length} objects behind");
        }
    }
}
