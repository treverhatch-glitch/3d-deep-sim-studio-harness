#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using UnityEditor;

/// <summary>Every IStudioValidator in the loaded editor assemblies.</summary>
public static class StudioValidatorRegistry
{
    /// <summary>The validators by id, in id order. Throws when two share an id or one has none.</summary>
    public static SortedDictionary<string, IStudioValidator> All()
    {
        var found = new SortedDictionary<string, IStudioValidator>(StringComparer.Ordinal);
        foreach (var type in TypeCache.GetTypesDerivedFrom<IStudioValidator>())
        {
            if (type.IsAbstract || type.IsInterface) continue;
            var v = (IStudioValidator)Activator.CreateInstance(type);
            if (string.IsNullOrEmpty(v.Id)) throw new InvalidOperationException(type.FullName + " has no validator id");
            if (found.ContainsKey(v.Id))
                throw new InvalidOperationException("two validators have the id " + v.Id + ": " + found[v.Id].GetType().FullName + ", " + type.FullName);
            found.Add(v.Id, v);
        }
        return found;
    }
}
#endif
