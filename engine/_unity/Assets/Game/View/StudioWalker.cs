// A small figure of a few shapes that walks, runs, leaps and is hit: a stand-in with a life of its own until the game has a model. About
// 1.6 metres high, feet at 0, looking along z. A prefab Resources/Props/<kind> takes its place and brings its own animation.
using UnityEngine;

namespace Studio.Game
{
    public sealed class StudioWalker
    {
        public readonly Transform At;
        readonly Transform body, head, armL, armR, legL, legR;
        float step, land;
        bool wasUp;

        public StudioWalker(StudioProps props, string kind, string name, Material coat, Material skin, Material dark, Material hat, bool pack)
        {
            Transform b = null, h = null, al = null, ar = null, ll = null, lr = null;
            At = props.Thing(kind, name, at =>
            {
                b = props.Node("body", at);
                props.Part(b, "torso", StudioShapes.Box(0.12f), coat, new Vector3(0, 0.82f, 0), new Vector3(0.52f, 0.6f, 0.34f));
                props.Part(b, "belt", StudioShapes.Box(0.02f), dark, new Vector3(0, 0.58f, 0), new Vector3(0.54f, 0.1f, 0.36f));
                if (pack) props.Part(b, "pack", StudioShapes.Box(0.1f), hat, new Vector3(0, 0.86f, -0.27f), new Vector3(0.4f, 0.46f, 0.22f));
                h = props.Node("head", b);
                h.localPosition = new Vector3(0, 1.14f, 0);
                props.Part(h, "face", StudioShapes.Box(0.14f), skin, new Vector3(0, 0.2f, 0), new Vector3(0.44f, 0.42f, 0.42f));
                props.Part(h, "brim", StudioShapes.Cone(12, 0.92f), hat, new Vector3(0, 0.38f, 0), new Vector3(0.76f, 0.05f, 0.76f));
                props.Part(h, "crown", StudioShapes.Cone(10, 0.75f), hat, new Vector3(0, 0.42f, 0), new Vector3(0.48f, 0.22f, 0.48f));
                for (int k = -1; k <= 1; k += 2) props.Part(h, "eye", StudioShapes.Box(0.01f), dark, new Vector3(k * 0.1f, 0.2f, 0.21f), new Vector3(0.06f, 0.1f, 0.03f), default, false);
                Transform Limb(string part, float x, float y, float length, float thick, Material end)
                {
                    var t = props.Node(part, b);
                    t.localPosition = new Vector3(x, y, 0);
                    props.Part(t, "bone", StudioShapes.Box(0.04f), part.StartsWith("arm") ? coat : dark, new Vector3(0, -length / 2f, 0), new Vector3(thick, length, thick));
                    props.Part(t, "end", StudioShapes.Box(0.05f), end, new Vector3(0, -length, 0.03f), new Vector3(thick * 1.15f, thick, thick * 1.5f));
                    return t;
                }
                al = Limb("armL", -0.33f, 1.06f, 0.44f, 0.14f, skin);
                ar = Limb("armR", 0.33f, 1.06f, 0.44f, 0.14f, skin);
                ll = Limb("legL", -0.14f, 0.55f, 0.46f, 0.18f, dark);
                lr = Limb("legR", 0.14f, 0.55f, 0.46f, 0.18f, dark);
            });
            body = b; head = h; armL = al; armR = ar; legL = ll; legR = lr;
        }

        /// <summary>Once a frame. speed in metres a second, rise the speed upwards (0 on the ground).</summary>
        public void Move(float speed, float rise, bool up, float dt)
        {
            if (body == null) return;
            step += speed * dt * 2.6f;
            if (wasUp && !up) land = 0.16f;
            wasUp = up;
            land = Mathf.Max(0f, land - dt);
            float go = Mathf.Clamp01(speed / 4f), swing = Mathf.Sin(step) * Mathf.Lerp(18f, 48f, Mathf.Clamp01(speed / 7f)) * go;
            if (up) swing = 38f;
            legL.localRotation = Quaternion.Euler(swing, 0, 0);
            legR.localRotation = Quaternion.Euler(-swing, 0, 0);
            armL.localRotation = Quaternion.Euler(up ? -150f : -swing, 0, up ? -20f : -6f);
            armR.localRotation = Quaternion.Euler(up ? -150f : swing, 0, up ? 20f : 6f);
            float breathe = Mathf.Sin(Time.time * 2.4f) * 0.012f, tall = 1f + breathe * (1f - go) - land * 1.2f + Mathf.Clamp(rise * 0.02f, -0.06f, 0.12f);
            body.localScale = new Vector3(2f - tall, tall, 2f - tall);
            body.localPosition = new Vector3(0, up ? 0 : Mathf.Abs(Mathf.Sin(step)) * 0.07f * go, 0);
            body.localRotation = Quaternion.Euler(Mathf.Clamp(speed * 1.8f, 0, 14f), 0, Mathf.Sin(step) * 2.5f * go);
            head.localRotation = Quaternion.Euler(-Mathf.Clamp(speed * 1.2f, 0, 9f), Mathf.Sin(Time.time * 0.7f) * 12f * (1f - go), 0);
        }
    }
}
