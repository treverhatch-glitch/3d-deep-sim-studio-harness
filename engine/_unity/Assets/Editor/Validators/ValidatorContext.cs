#if UNITY_EDITOR
using System;
using UnityEditor;
using UnityEngine;

/// <summary>What every validator of one batch shares, so the project is searched once.</summary>
public sealed class ValidatorContext
{
    string[] prefabs;

    /// <summary>The project folder (the one that holds Assets/).</summary>
    public string ProjectPath { get { return System.IO.Path.GetDirectoryName(Application.dataPath); } }

    /// <summary>The asset path of every prefab under Assets/.</summary>
    public string[] PrefabPaths
    {
        get
        {
            if (prefabs == null)
                prefabs = Array.ConvertAll(AssetDatabase.FindAssets("t:Prefab", new[] { "Assets" }), AssetDatabase.GUIDToAssetPath);
            return prefabs;
        }
    }
}
#endif
