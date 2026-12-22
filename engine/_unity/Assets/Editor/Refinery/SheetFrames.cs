// The frames of a packed sheet as sprites. Where they are comes from <sheet>.sprites.json, which the harness writes when it
// packs one (harness/pipelines/asset/sprite-sheet.mjs); its rectangles count from the top left, Unity's from the bottom left.
using System;
using System.IO;
using System.Linq;
using UnityEditor;
using UnityEngine;

namespace Studio.Editor.Refinery
{
    static class SheetFrames
    {
        [Serializable] sealed class Box { public float x = 0, y = 0, w = 0, h = 0; }
        [Serializable] sealed class Point { public float x = 0, y = 0; }
        [Serializable] sealed class Frame { public string name = ""; public Box rect = new Box(); public Point pivotUnit = new Point(); }
        [Serializable] sealed class Sheet { public int width = 0, height = 0; }
        [Serializable] sealed class Book { public Sheet sheet = new Sheet(); public float pixelsPerUnit = 100f; public Frame[] frames = new Frame[0]; }

        /// <summary>The sprites in order, saved together as &lt;id&gt;_frames.asset; null when they cannot be made (the job says why).</summary>
        internal static Sprite[] Read(StudioRefinery.Job job, Texture2D texture)
        {
            var file = Path.ChangeExtension(job.Order.source, null) + ".sprites.json";
            if (!File.Exists(file)) { job.Problems.Add($"{file} is not there: stamp the folder of frames, not a picture"); return null; }
            var book = JsonUtility.FromJson<Book>(File.ReadAllText(file));
            if (book.frames.Length < 2) { job.Problems.Add($"{file} has {book.frames.Length} frames: a sheet has two or more"); return null; }
            if (texture == null || texture.width != book.sheet.width || texture.height != book.sheet.height)
            {
                job.Problems.Add($"Unity has the sheet as {(texture == null ? "nothing" : texture.width + " by " + texture.height)}, and it was packed as {book.sheet.width} by {book.sheet.height}: raise its Max Size");
                return null;
            }
            var bad = book.frames.FirstOrDefault(f => f.rect.w <= 0 || f.rect.h <= 0 || f.rect.x < 0 || f.rect.y < 0
                || f.rect.x + f.rect.w > texture.width || f.rect.y + f.rect.h > texture.height);
            if (bad != null) { job.Problems.Add($"{file}: {bad.name} is not inside the sheet"); return null; }
            var sprites = book.frames.Select(f => Cut(f, texture, book.pixelsPerUnit)).ToArray();
            var at = job.At("_frames.asset");
            AssetDatabase.CreateAsset(sprites[0], at);
            foreach (var s in sprites.Skip(1)) AssetDatabase.AddObjectToAsset(s, at);
            AssetDatabase.SaveAssets();
            job.Parts.Add(at);
            return sprites;
        }

        static Sprite Cut(Frame f, Texture2D texture, float pixelsPerUnit)
        {
            var rect = new Rect(f.rect.x, texture.height - f.rect.y - f.rect.h, f.rect.w, f.rect.h);
            var sprite = Sprite.Create(texture, rect, new Vector2(f.pivotUnit.x, f.pivotUnit.y), pixelsPerUnit, 0, SpriteMeshType.FullRect);
            sprite.name = f.name;
            return sprite;
        }
    }
}
