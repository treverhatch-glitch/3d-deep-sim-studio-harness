// A picture to a sprite prefab, and a sheet of frames to one that plays them. With Unity's 2D physics in the project the
// collider is a 2D box; without it, a 3D one.
using System.Linq;
using UnityEditor;
using UnityEditor.Animations;
using UnityEngine;

namespace Studio.Editor.Refinery
{
    static class SpritePrefab
    {
        internal static void Build(StudioRefinery.Job job)
        {
            if (!Import(job)) return;
            var sprite = AssetDatabase.LoadAssetAtPath<Sprite>(job.Order.source);
            if (sprite == null) { job.Problems.Add($"Unity made no sprite of {job.Order.source}"); return; }
            Show(job, sprite);
        }

        internal static void BuildSheet(StudioRefinery.Job job)
        {
            if (job.Order.fps <= 0f) { job.Problems.Add($"{job.Order.fps} frames a second is no speed"); return; }
            if (!Import(job)) return;
            var texture = AssetDatabase.LoadAssetAtPath<Texture2D>(job.Order.source);
            var frames = SheetFrames.Read(job, texture);
            if (frames == null) return;
            var show = Show(job, frames[0]);
            show.AddComponent<Animator>().runtimeAnimatorController = Player(job, Clip(job, frames));
        }

        static bool Import(StudioRefinery.Job job)
        {
            var importer = AssetImporter.GetAtPath(job.Order.source) as TextureImporter;
            if (importer == null) { job.Problems.Add($"Unity did not import {job.Order.source} as a texture"); return false; }
            if (job.Order.pixelsPerUnit <= 0f) { job.Problems.Add($"{job.Order.pixelsPerUnit} pixels per unit is no size"); return false; }
            importer.textureType = TextureImporterType.Sprite;
            importer.spriteImportMode = SpriteImportMode.Single;
            importer.spritePixelsPerUnit = job.Order.pixelsPerUnit;
            importer.alphaIsTransparency = true;
            importer.SaveAndReimport();
            return true;
        }

        static GameObject Show(StudioRefinery.Job job, Sprite sprite)
        {
            var renderer = job.Root.AddComponent<SpriteRenderer>();
            renderer.sprite = sprite;
#if STUDIO_PHYSICS_2D
            var box = job.Root.AddComponent<BoxCollider2D>();
            box.size = sprite.bounds.size;
            box.offset = sprite.bounds.center;
#else
            StudioRefinery.AddBox(job.Root);
#endif
            return job.Root;
        }

        static AnimationClip Clip(StudioRefinery.Job job, Sprite[] sprites)
        {
            var clip = new AnimationClip { frameRate = job.Order.fps };
            // The last frame is there twice, so that it too is shown for its whole time.
            var keys = Enumerable.Range(0, sprites.Length + 1)
                .Select(i => new ObjectReferenceKeyframe { time = i / job.Order.fps, value = sprites[Mathf.Min(i, sprites.Length - 1)] }).ToArray();
            AnimationUtility.SetObjectReferenceCurve(clip, EditorCurveBinding.PPtrCurve("", typeof(SpriteRenderer), "m_Sprite"), keys);
            var settings = AnimationUtility.GetAnimationClipSettings(clip);
            settings.loopTime = job.Order.loop;
            AnimationUtility.SetAnimationClipSettings(clip, settings);
            return StudioRefinery.Keep(job, clip, ".anim");
        }

        static AnimatorController Player(StudioRefinery.Job job, AnimationClip clip)
        {
            var at = job.At(".controller");
            job.Parts.Add(at);
            var controller = AssetDatabase.LoadAssetAtPath<AnimatorController>(at);
            if (controller == null) controller = AnimatorController.CreateAnimatorControllerAtPath(at);
            var machine = controller.layers[0].stateMachine;
            var state = machine.states.Select(s => s.state).FirstOrDefault(s => s.name == "Play") ?? machine.AddState("Play");
            state.motion = clip;
            machine.defaultState = state;
            EditorUtility.SetDirty(controller);
            return controller;
        }
    }
}
