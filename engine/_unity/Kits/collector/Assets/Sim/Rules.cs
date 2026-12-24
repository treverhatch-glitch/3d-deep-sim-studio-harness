// The rules of a third-person collector: an island of hills and trees, relics to find, wardens that chase whoever they see (or hear running), and a gate
// that opens when every relic is found. It must be reached before dark. Running is faster than a warden and costs breath.
// Places are in units of 256 to a metre; the island is a grid of heights, one a metre (Level.cs). Below zero is the sea.
using System;
using System.Collections.Generic;

namespace Studio.Sim
{
    public sealed partial class Tuning
    {
        [Knob(5, 80, 1)] public int WalkSpeed = 34;
        [Knob(5, 120, 1)] public int RunSpeed = 54;
        [Knob(1, 60, 1)] public int Grip = 9;
        [Knob(20, 200, 1)] public int JumpSpeed = 56;
        [Knob(1, 30, 1)] public int Gravity = 6;
        [Knob(30, 2000, 10)] public int Breath = 360;
        [Knob(1, 20, 1)] public int BreathBack = 2;
        [Knob(1, 9, 1, AtStart = true)] public int Hearts = 4;
        [Knob(20, 1200, 10, AtStart = true)] public int Daylight = 180;
        [Knob(1, 20, 1, AtStart = true)] public int Relics = 7;
        [Knob(0, 16, 1, AtStart = true)] public int Wardens = 4;
        [Knob(2, 60, 1)] public int WardenSpeed = 16;
        [Knob(2, 80, 1)] public int ChaseSpeed = 31;
        [Knob(1, 30, 1)] public int Sight = 8;
        [Knob(0, 30, 1)] public int Hearing = 0; // metres: a runner closer than this is noticed, in sight or not
        [Knob(20, 80, 2, AtStart = true)] public int Size = 48;
        [Knob(0, 100, 5, AtStart = true)] public int Hills = 55;
        [Knob(0, 100, 5, AtStart = true)] public int Trees = 45;
    }

    public sealed class Relic
    {
        public string Id = "";
        public int X, Z;
        public bool Found;
        public Relic Clone() => (Relic)MemberwiseClone();
    }

    public sealed class Warden
    {
        public string Id = "";
        public int X, Z, VX, VZ;
        public int AX, AZ, BX, BZ; // it walks from A to B and back
        public bool ToB = true;
        public int Chasing; // ticks it still remembers the player
        public Warden Clone() => (Warden)MemberwiseClone();
    }

    /// <summary>A tree or a rock: nobody walks through it.</summary>
    public sealed class Block
    {
        public string Kind = "tree";
        public int X, Z, R;
    }

    public sealed partial class SimState
    {
        public int Size; // tiles on a side; the middle of the island is 0, 0
        public List<int> Heights = new List<int>(); // a corner of a tile each, (Size + 1) squared; never changed, so copies share it
        public List<Block> Blocks = new List<Block>(); // never changed either
        public List<Relic> Relics = new List<Relic>();
        public List<Warden> Wardens = new List<Warden>();
        public int GateX, GateZ;
        public int X, Y, Z, VX, VY, VZ;
        public int MoveX, MoveZ; // what the player holds, in the world's own directions, at a length of 256
        public bool Running, Grounded = true, Winded;
        public int FaceX, FaceZ = 256;
        public int SincePress = 1000;
        public int Breath, Hearts, Safe;
        public int Found;
        public int Jumps, Hurts, Spotted; // counters: the view hears an event when one goes up

        partial void CloneGame(SimState copy)
        {
            copy.Relics = Relics.ConvertAll(r => r.Clone());
            copy.Wardens = Wardens.ConvertAll(w => w.Clone());
        }
    }

    public static partial class Sim
    {
        public const int TicksPerSecond = 30;
        public const int CurrentSchemaVersion = 2;
        public const int ScenarioTicks = 9000;

        public const int HeroRadius = 90, WardenRadius = 130;
        const int SafeTicks = 60, Memory = 75, StepUp = 150;

        /// <summary>One thing a player does (space, or the lower button of a gamepad) and how often it was done: what the shared tests press.</summary>
        public static SimAction Sample => SimAction.Of("jump");
        public static int Sampled(SimState s) => s.Jumps;

        static void Begin(SimState s, string level)
        {
            Level.Fill(s, level);
            s.Hearts = s.Tuning.Hearts;
            s.Breath = s.Tuning.Breath;
            s.Y = Level.Height(s, s.X, s.Z);
        }

        static bool Ask(SimState s, SimAction a)
        {
            switch (a.Type)
            {
                case "move":
                    s.MoveX = a.X;
                    s.MoveZ = a.Z;
                    if (Grid.Length(s.MoveX, s.MoveZ) > Grid.One) Grid.Scale(ref s.MoveX, ref s.MoveZ, Grid.One);
                    return true;
                case "run":
                    s.Running = a.X != 0;
                    return true;
                case "jump":
                    s.SincePress = 0;
                    return true;
                default: return false;
            }
        }

        static void Rules(SimState s)
        {
            if (s.Safe > 0) s.Safe--;
            bool runs = MoveHero(s);
            for (int i = 0; i < s.Wardens.Count; i++) MoveWarden(s, s.Wardens[i], runs);
            for (int i = 0; i < s.Relics.Count; i++)
            {
                var r = s.Relics[i];
                if (r.Found || Grid.Sq(r.X - s.X, r.Z - s.Z) > Grid.Sq(300, 0)) continue;
                r.Found = true;
                s.Found++;
            }
            if (s.Found == s.Relics.Count && Grid.Sq(s.GateX - s.X, s.GateZ - s.Z) < Grid.Sq(330, 0)) s.Won = true;
            else if (s.Tick >= s.Tuning.Daylight * TicksPerSecond) s.Lost = true;
        }

        static bool MoveHero(SimState s)
        {
            var t = s.Tuning;
            bool moving = s.MoveX != 0 || s.MoveZ != 0;
            if (moving)
            {
                s.FaceX = s.MoveX;
                s.FaceZ = s.MoveZ;
                Grid.Scale(ref s.FaceX, ref s.FaceZ, Grid.One);
            }
            // Out of breath, one walks until a third of it is back.
            bool runs = s.Running && moving && !s.Winded;
            s.Breath = Grid.Clamp(s.Breath + (runs ? -3 : t.BreathBack), 0, t.Breath);
            if (s.Breath == 0) s.Winded = true;
            else if (s.Breath > t.Breath / 3) s.Winded = false;
            int speed = runs ? t.RunSpeed : t.WalkSpeed;
            s.VX = Grid.Toward(s.VX, s.MoveX * speed / Grid.One, t.Grip);
            s.VZ = Grid.Toward(s.VZ, s.MoveZ * speed / Grid.One, t.Grip);
            Go(s, ref s.X, ref s.Z, s.VX, s.VZ, HeroRadius, s.Y);

            int ground = Level.Height(s, s.X, s.Z);
            s.SincePress = Math.Min(1000, s.SincePress + 1);
            if (s.Grounded && s.SincePress < 6)
            {
                s.VY = t.JumpSpeed;
                s.Grounded = false;
                s.SincePress = 1000;
                s.Jumps++;
            }
            if (s.Grounded) { s.Y = ground; return runs; }
            s.VY -= t.Gravity;
            s.Y += s.VY;
            if (s.Y > ground) return runs;
            s.Y = ground;
            s.VY = 0;
            s.Grounded = true;
            return runs;
        }

        /// <summary>One step over the ground: not into the sea, not up a cliff, not through a tree. Blocked one way, it slides the other.</summary>
        static void Go(SimState s, ref int x, ref int z, int vx, int vz, int radius, int feet)
        {
            if (Level.Free(s, x + vx, z + vz, feet + StepUp)) { x += vx; z += vz; }
            else if (Level.Free(s, x + vx, z, feet + StepUp)) x += vx;
            else if (Level.Free(s, x, z + vz, feet + StepUp)) z += vz;
            for (int i = 0; i < s.Blocks.Count; i++)
            {
                var b = s.Blocks[i];
                int px = x, pz = z;
                if (Grid.PushOut(ref px, ref pz, b.X, b.Z, b.R + radius) && Level.Free(s, px, pz, feet + StepUp)) { x = px; z = pz; }
            }
        }

        static void MoveWarden(SimState s, Warden w, bool runs)
        {
            var t = s.Tuning;
            long far = Grid.Sq(s.X - w.X, s.Z - w.Z);
            bool heard = runs && far < Grid.Sq(t.Hearing * Grid.One, 0);
            if (s.Safe == 0 && (heard || far < Grid.Sq(t.Sight * Grid.One, 0) && Sees(s, w)))
            {
                if (w.Chasing == 0) s.Spotted++;
                w.Chasing = Memory;
            }
            else if (w.Chasing > 0) w.Chasing--;
            int tx = w.Chasing > 0 ? s.X : w.ToB ? w.BX : w.AX, tz = w.Chasing > 0 ? s.Z : w.ToB ? w.BZ : w.AZ;
            if (w.Chasing == 0 && Grid.Sq(tx - w.X, tz - w.Z) < Grid.Sq(140, 0)) w.ToB = !w.ToB;
            int dx = tx - w.X, dz = tz - w.Z;
            Grid.Scale(ref dx, ref dz, w.Chasing > 0 ? t.ChaseSpeed : t.WardenSpeed);
            w.VX = Grid.Toward(w.VX, dx, 4);
            w.VZ = Grid.Toward(w.VZ, dz, 4);
            int ox = w.X, oz = w.Z;
            Go(s, ref w.X, ref w.Z, w.VX, w.VZ, WardenRadius, Level.Height(s, w.X, w.Z));
            if (w.Chasing == 0 && ox == w.X && oz == w.Z) w.ToB = !w.ToB; // it cannot go on: back
            if (s.Safe > 0 || far > Grid.Sq(HeroRadius + WardenRadius, 0) || s.Y > Level.Height(s, w.X, w.Z) + 400) return;
            s.Hurts++;
            s.Hearts--;
            s.Safe = SafeTicks;
            w.Chasing = 0;
            s.VX = dx * 3;
            s.VZ = dz * 3;
            if (s.Hearts <= 0) { s.Hearts = 0; s.Lost = true; }
        }

        /// <summary>Nothing in between: no tree, no hill.</summary>
        static bool Sees(SimState s, Warden w)
        {
            int from = Level.Height(s, w.X, w.Z) + 400, to = s.Y + 300;
            for (int i = 1; i < 12; i++)
            {
                int x = w.X + (s.X - w.X) * i / 12, z = w.Z + (s.Z - w.Z) * i / 12;
                if (Level.Height(s, x, z) > from + (to - from) * i / 12) return false;
                for (int k = 0; k < s.Blocks.Count; k++)
                    if (s.Blocks[k].Kind == "rock" && Grid.Sq(s.Blocks[k].X - x, s.Blocks[k].Z - z) < Grid.Sq(s.Blocks[k].R, 0)) return false;
            }
            return true;
        }

        public static List<string> Invariants(SimState s)
        {
            var found = new List<string>();
            if (s.Won && s.Lost) found.Add("WON_AND_LOST");
            if (s.Hearts < 0 || s.Hearts > s.Tuning.Hearts) found.Add($"HEARTS: {s.Hearts}");
            if (s.Breath < 0 || s.Breath > s.Tuning.Breath) found.Add($"BREATH: {s.Breath}");
            if (Level.Height(s, s.X, s.Z) < 0) found.Add($"IN_THE_SEA: {s.X},{s.Z}");
            if (s.Y < Level.Height(s, s.X, s.Z)) found.Add($"UNDER_THE_GROUND: {s.X},{s.Y},{s.Z}");
            if (s.Found > s.Relics.Count) found.Add($"RELICS: {s.Found} of {s.Relics.Count}");
            return found;
        }

        /// <summary>The player that wins: the shortest way over the tiles to the nearest relic, then to the gate, round the wardens, running when one is near.</summary>
        public static SimAction[] ExpandPolicy(SimState s, int tick)
        {
            if (tick % 6 != 1) return Array.Empty<SimAction>();
            Warden near = null;
            foreach (var w in s.Wardens)
                if (near == null || Grid.Sq(w.X - s.X, w.Z - s.Z) < Grid.Sq(near.X - s.X, near.Z - s.Z)) near = w;
            int far = near == null ? 100 * Grid.One : Grid.Length(near.X - s.X, near.Z - s.Z);
            bool chased = far < (near != null && near.Chasing > 0 ? 9 : 5) * Grid.One;
            Level.Way(s, out int tx, out int tz);
            int mx = tx - s.X, mz = tz - s.Z;
            Grid.Scale(ref mx, ref mz, Grid.One);
            if (far < 5 * Grid.One) Dodge(s, ref mx, ref mz);
            chased |= s.Breath > s.Tuning.Breath * (s.Running ? 1 : 2) / 3; // breath to spare is time saved
            var asked = new List<SimAction>();
            if (Grid.Length(mx - s.MoveX, mz - s.MoveZ) > 24) asked.Add(SimAction.Of("move", mx, mz));
            if (chased != s.Running) asked.Add(SimAction.Of("run", chased ? 1 : 0));
            return asked.ToArray();
        }

        /// <summary>Of eight ways to turn, the one that leaves most room to every warden and still goes on.</summary>
        static void Dodge(SimState s, ref int mx, ref int mz)
        {
            int bestX = mx, bestZ = mz;
            long best = long.MinValue;
            for (int k = 0; k < 8; k++)
            {
                int dx = (k % 4 == 2 ? 0 : k < 2 || k == 7 ? 1 : -1) * Grid.One, dz = (k % 4 == 0 ? 0 : k < 4 ? 1 : -1) * Grid.One;
                Grid.Scale(ref dx, ref dz, Grid.One);
                int x = s.X + dx * 3 / 2, z = s.Z + dz * 3 / 2;
                if (!Level.Free(s, x, z, s.Y + StepUp * 2)) continue;
                bool wood = false;
                foreach (var b in s.Blocks) wood |= Grid.Sq(b.X - x, b.Z - z) < Grid.Sq(b.R + HeroRadius, 0);
                if (wood) continue;
                long room = 0;
                foreach (var w in s.Wardens)
                {
                    int d = Math.Min(6 * Grid.One, Grid.Length(w.X + w.VX * 10 - x, w.Z + w.VZ * 10 - z));
                    room -= (long)(6 * Grid.One - d) * (6 * Grid.One - d) / 200;
                }
                long score = room + ((long)dx * mx + (long)dz * mz) / 60;
                if (score <= best) continue;
                best = score;
                bestX = dx;
                bestZ = dz;
            }
            mx = bestX;
            mz = bestZ;
        }
    }
}
