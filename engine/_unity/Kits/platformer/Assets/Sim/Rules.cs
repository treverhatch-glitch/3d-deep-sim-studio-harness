// The rules of a side-scrolling platformer: run, jump, collect, reach the door. A jump forgives the player the way good ones do: it may
// start a moment after the ledge (coyote time) or a moment before the landing (buffer), and a short press is a low jump.
// Places are in units of 256 to a tile; the hero's Y is the feet. The map is text, one letter a tile (Level.cs).
using System;
using System.Collections.Generic;

namespace Studio.Sim
{
    public sealed partial class Tuning
    {
        [Knob(10, 80, 1)] public int RunSpeed = 34;
        [Knob(1, 20, 1)] public int RunUp = 4;
        [Knob(1, 20, 1)] public int Brake = 5;
        [Knob(30, 140, 1)] public int JumpSpeed = 76;
        [Knob(1, 20, 1)] public int RiseGravity = 4;
        [Knob(1, 20, 1)] public int FallGravity = 6;
        [Knob(20, 200, 1)] public int FallMax = 100;
        [Knob(0, 20, 1)] public int CoyoteTicks = 6;
        [Knob(0, 20, 1)] public int BufferTicks = 7;
        [Knob(0, 60, 1)] public int WalkerSpeed = 7;
        [Knob(1, 9, 1, AtStart = true)] public int Lives = 3;
        [Knob(20, 600, 5, AtStart = true)] public int TimeLimit = 150;
        [Knob(40, 400, 5, AtStart = true)] public int LevelLength = 120;
        [Knob(1, 5, 1, AtStart = true)] public int GapMax = 3;
        [Knob(0, 100, 5, AtStart = true)] public int Danger = 45;
    }

    /// <summary>A coin or a walker. On: it is still there.</summary>
    public sealed class Thing
    {
        public string Id = "";
        public string Kind = "";
        public int X;
        public int Y;
        public int VX;
        public bool On = true;

        public Thing Clone() => (Thing)MemberwiseClone();
    }

    public sealed partial class SimState
    {
        public List<string> Map = new List<string>(); // rows, the highest first; never changed, so copies share it
        public List<Thing> Things = new List<Thing>();
        public int X, Y, VX, VY;
        public int MoveX;
        public int Facing = 1;
        public bool JumpHeld;
        public bool Grounded;
        public bool Sprung; // rising from a spring: letting go of jump does not cut it short
        public int SinceGround;
        public int SincePress = 1000;
        public int Lives;
        public int Safe; // ticks in which nothing hurts, after a fall
        public int SafeX, SafeY; // where a fall starts again
        public int Coins, CoinsInLevel;
        public int Jumps, Stomps, Falls, Flags, Springs; // counters: the view hears an event when one goes up

        partial void CloneGame(SimState copy)
        {
            copy.Things = new List<Thing>(Things.Count);
            foreach (var t in Things) copy.Things.Add(t.Clone());
        }
    }

    public static partial class Sim
    {
        public const int TicksPerSecond = 60;
        public const int CurrentSchemaVersion = 2;
        public const int ScenarioTicks = 9000;

        const int HalfWidth = 80, Tall = 220;
        const int WalkerHalf = 100, WalkerTall = 180;
        const int SafeTicks = 90;
        public const int GateTall = 5; // tiles: nobody jumps over the end

        /// <summary>One thing a player does (space, or the lower button of a gamepad) and how often it was done: what the shared tests press.</summary>
        public static SimAction Sample => SimAction.Of("jump");
        public static int Sampled(SimState s) => s.Jumps;

        static void Begin(SimState s, string level)
        {
            s.Lives = s.Tuning.Lives;
            Level.Fill(s, level == "" ? Level.Make(s) : Level.Read(level));
        }

        static bool Ask(SimState s, SimAction a)
        {
            switch (a.Type)
            {
                case "move":
                    s.MoveX = Math.Sign(a.X);
                    if (s.MoveX != 0) s.Facing = s.MoveX;
                    return true;
                case "jump":
                    s.JumpHeld = true;
                    s.SincePress = 0;
                    return true;
                case "release":
                    s.JumpHeld = false;
                    return true;
                default: return false;
            }
        }

        static void Rules(SimState s)
        {
            var t = s.Tuning;
            if (s.Safe > 0) s.Safe--;
            s.VX = Grid.Toward(s.VX, s.MoveX * t.RunSpeed, s.MoveX == 0 ? t.Brake : t.RunUp);
            if (s.SincePress <= t.BufferTicks && s.SinceGround <= t.CoyoteTicks)
            {
                s.VY = t.JumpSpeed;
                s.Grounded = false;
                s.SinceGround = 1000;
                s.SincePress = 1000;
                s.Jumps++;
            }
            if (s.VY <= 0) s.Sprung = false;
            if (!s.JumpHeld && !s.Sprung && s.VY > t.JumpSpeed / 3) s.VY = t.JumpSpeed / 3;
            s.VY = Math.Max(-t.FallMax, s.VY - (s.VY > 0 ? t.RiseGravity : t.FallGravity));
            MoveSideways(s);
            int from = s.Y;
            MoveUpright(s);
            if (s.Y < from) Bounce(s);
            s.SinceGround = s.Grounded ? 0 : Math.Min(1000, s.SinceGround + 1);
            s.SincePress = Math.Min(1000, s.SincePress + 1);
            Meet(s);
            Look(s);
            if (s.Tick >= t.TimeLimit * TicksPerSecond && !s.Won) s.Lost = true;
        }

        static void MoveSideways(SimState s)
        {
            if (s.VX == 0) return;
            int side = s.VX > 0 ? HalfWidth : -HalfWidth;
            int to = s.X + s.VX, tile = Grid.Tile(to + side);
            for (int y = s.Y + 1; ; y += Grid.One)
            {
                if (y > s.Y + Tall) y = s.Y + Tall;
                if (Level.Solid(s, tile, Grid.Tile(y)))
                {
                    s.X = s.VX > 0 ? tile * Grid.One - HalfWidth - 1 : (tile + 1) * Grid.One + HalfWidth;
                    s.VX = 0;
                    return;
                }
                if (y == s.Y + Tall) break;
            }
            s.X = to;
        }

        static void MoveUpright(SimState s)
        {
            int to = s.Y + s.VY, left = Grid.Tile(s.X - HalfWidth), right = Grid.Tile(s.X + HalfWidth);
            s.Grounded = false;
            if (s.VY > 0)
            {
                int head = Grid.Tile(to + Tall);
                for (int x = left; x <= right; x++)
                    if (Level.Solid(s, x, head)) { to = head * Grid.One - Tall - 1; s.VY = 0; break; }
            }
            else
            {
                int floor = Grid.Tile(to);
                for (int x = left; x <= right; x++)
                {
                    int top = (floor + 1) * Grid.One;
                    if (!Level.Solid(s, x, floor) && !(Level.At(s, x, floor) == Level.Shelf && s.Y >= top)) continue;
                    to = top;
                    s.VY = 0;
                    s.Grounded = true;
                    break;
                }
            }
            s.Y = to;
        }

        /// <summary>A hero that came down on a spring is thrown up.</summary>
        static void Bounce(SimState s)
        {
            int foot = Grid.Tile(s.Y);
            if (Level.At(s, Grid.Tile(s.X - HalfWidth / 2), foot) != Level.Spring && Level.At(s, Grid.Tile(s.X + HalfWidth / 2), foot) != Level.Spring) return;
            s.VY = s.Tuning.JumpSpeed * 3 / 2;
            s.Sprung = true;
            s.Grounded = false;
            s.SinceGround = 1000; // no jump from the air right after
            s.Springs++;
        }

        /// <summary>Coins, walkers, spikes and the pit.</summary>
        static void Meet(SimState s)
        {
            for (int i = 0; i < s.Things.Count; i++)
            {
                var o = s.Things[i];
                if (!o.On) continue;
                if (o.Kind == "coin")
                {
                    if (Math.Abs(o.X - s.X) > 150 || Math.Abs(o.Y - (s.Y + Tall / 2)) > 200) continue;
                    o.On = false;
                    s.Coins++;
                    continue;
                }
                Walk(s, o);
                if (s.Safe > 0 || Math.Abs(o.X - s.X) > HalfWidth + WalkerHalf || s.Y > o.Y + WalkerTall || s.Y + Tall < o.Y) continue;
                if (s.VY < 0 && s.Y > o.Y + WalkerTall / 3)
                {
                    o.On = false;
                    s.Stomps++;
                    s.VY = s.Tuning.JumpSpeed * 3 / 4;
                }
                else Fall(s);
            }
            int foot = Grid.Tile(s.Y + 20);
            bool spiked = Level.At(s, Grid.Tile(s.X - HalfWidth / 2), foot) == Level.Spike || Level.At(s, Grid.Tile(s.X + HalfWidth / 2), foot) == Level.Spike;
            if (s.Y < -Grid.One * 2 || (spiked && s.Safe == 0)) Fall(s);
        }

        static void Walk(SimState s, Thing o)
        {
            int to = o.X + Math.Sign(o.VX) * s.Tuning.WalkerSpeed, tile = Grid.Tile(to + Math.Sign(o.VX) * WalkerHalf), y = Grid.Tile(o.Y + 1);
            if (Level.Solid(s, tile, y) || !Level.Solid(s, tile, y - 1) || Level.At(s, tile, y) == Level.Spike) o.VX = -o.VX;
            else o.X = to;
        }

        static void Fall(SimState s)
        {
            s.Falls++;
            s.Lives--;
            if (s.Lives <= 0) { s.Lives = 0; s.Lost = true; return; }
            s.X = s.SafeX;
            s.Y = s.SafeY;
            s.VX = s.VY = 0;
            s.Safe = SafeTicks;
            s.SinceGround = 1000;
        }

        /// <summary>The flag and the door.</summary>
        static void Look(SimState s)
        {
            char here = Level.At(s, Grid.Tile(s.X), Grid.Tile(s.Y + 60));
            for (int down = 0; down < GateTall; down++) if (Level.At(s, Grid.Tile(s.X), Grid.Tile(s.Y + 60) - down) == Level.Door) s.Won = true;
            if (here != Level.Flag || !s.Grounded || Grid.Tile(s.SafeX) == Grid.Tile(s.X)) return;
            s.SafeX = s.X;
            s.SafeY = s.Y;
            s.Flags++;
        }

        public static List<string> Invariants(SimState s)
        {
            var found = new List<string>();
            if (s.Won && s.Lost) found.Add("WON_AND_LOST");
            if (s.Lives < 0 || s.Lives > s.Tuning.Lives) found.Add($"LIVES: {s.Lives}");
            if (s.Coins > s.CoinsInLevel) found.Add($"COINS: {s.Coins} of {s.CoinsInLevel}");
            if (Level.Solid(s, Grid.Tile(s.X), Grid.Tile(s.Y + Tall / 2))) found.Add($"IN_A_WALL: {s.X},{s.Y}");
            return found;
        }

        /// <summary>The player that wins: it runs right, jumps for a gap, a wall, spikes or a walker, and brakes in the air before a pit it did not jump for.</summary>
        public static SimAction[] ExpandPolicy(SimState s, int tick)
        {
            int want = !s.Grounded && s.VY < 0 && !Level.Pit(s, Grid.Tile(s.X)) && Level.Pit(s, Grid.Tile(s.X + HalfWidth + 150)) ? 0 : 1;
            if (s.MoveX != want) return new[] { SimAction.Of("move", want) };
            if (s.JumpHeld && s.VY <= 0) return new[] { SimAction.Of("release") };
            if (s.JumpHeld || !s.Grounded || !JumpNow(s)) return Array.Empty<SimAction>();
            return new[] { SimAction.Of("jump") };
        }

        static bool JumpNow(SimState s)
        {
            int col = Grid.Tile(s.X), y = Grid.Tile(s.Y + 1), into = s.X - col * Grid.One;
            foreach (var o in s.Things)
                if (o.On && o.Kind == "walker" && o.X > s.X && o.X - s.X < 2 * Grid.One + 60 && Math.Abs(o.Y - s.Y) < 2 * Grid.One) return true;
            for (int d = 1; d <= 2; d++)
            {
                int x = col + d, far = d * Grid.One - into;
                if (Level.Solid(s, x, y) || Level.At(s, x, y) == Level.Spike) return far < 1 * Grid.One + 100;
                bool ground = Level.Solid(s, x, y - 1) || Level.At(s, x, y - 1) == Level.Shelf;
                if (!ground && Level.Pit(s, x)) return far < 120;
            }
            return false;
        }
    }
}
