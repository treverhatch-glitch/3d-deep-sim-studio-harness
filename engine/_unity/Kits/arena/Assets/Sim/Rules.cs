// The rules of a top-down arena: waves come in from the edge, the weapon aims at the nearest foe by itself, and the player's part is
// where to stand, when to dash and which upgrade to take. Won when the last wave is down.
// Places are in units of 256 to a metre, the middle of the arena is 0, 0. Foes, shots and shards are pools of fixed size: a full screen
// makes no garbage.
using System;
using System.Collections.Generic;

namespace Studio.Sim
{
    public sealed partial class Tuning
    {
        [Knob(10, 120, 1)] public int Speed = 44;
        [Knob(1, 60, 1)] public int Grip = 12;
        [Knob(60, 400, 5)] public int DashSpeed = 190;
        [Knob(1, 30, 1)] public int DashTicks = 5;
        [Knob(5, 300, 5)] public int DashRest = 60;
        [Knob(1, 30, 1, AtStart = true)] public int Health = 6;
        [Knob(3, 90, 1)] public int FireEvery = 13;
        [Knob(20, 400, 5)] public int ShotSpeed = 150;
        [Knob(1, 50, 1)] public int ShotHurt = 2;
        [Knob(2, 30, 1)] public int Range = 11;
        [Knob(5, 100, 1)] public int GruntSpeed = 20;
        [Knob(5, 100, 1)] public int RunnerSpeed = 36;
        [Knob(5, 100, 1)] public int BruteSpeed = 13;
        [Knob(1, 20, 1, AtStart = true)] public int Waves = 6;
        [Knob(1, 60, 1, AtStart = true)] public int FirstWave = 6;
        [Knob(0, 30, 1, AtStart = true)] public int MoreEachWave = 4;
        [Knob(2, 90, 1)] public int SpawnEvery = 16;
        [Knob(1, 60, 1)] public int ShardsToLevel = 6;
    }

    public sealed class Foe
    {
        public bool On;
        public string Kind = "grunt";
        public int X, Z, VX, VZ;
        public int Hp;
        public int Struck; // ticks since a shot hit it, for the view's flash
        public Foe Clone() => (Foe)MemberwiseClone();
    }

    public sealed class Shot
    {
        public bool On;
        public int X, Z, VX, VZ, Left;
        public Shot Clone() => (Shot)MemberwiseClone();
    }

    public sealed class Shard
    {
        public bool On;
        public int X, Z;
        public Shard Clone() => (Shard)MemberwiseClone();
    }

    public sealed class Pillar
    {
        public int X, Z, R;
    }

    public sealed partial class SimState
    {
        public int Radius;
        public List<Pillar> Pillars = new List<Pillar>(); // never changed, so copies share it
        public List<Foe> Foes = new List<Foe>();
        public List<Shot> Shots = new List<Shot>();
        public List<Shard> Shards = new List<Shard>();
        public int X, Z, VX, VZ;
        public int MoveX, MoveZ; // what the player holds, at a length of 256
        public int FaceX, FaceZ = 256;
        public int Health, MaxHealth, Safe;
        public int Dashing, DashWait;
        public int FireWait, AimX, AimZ;
        public int Wave, ToSpawn, SpawnWait, Rest;
        public int Collected, Level = 1, Choices;
        public bool Choosing; // the world stands still until an upgrade is taken
        public string Offer1 = "", Offer2 = "", Offer3 = "";
        public int Harder, Faster, Wider, Swifter, Magnet; // upgrades taken, by kind
        public int Fired, Downed, Hurts, Dashes, Upgrades; // counters: the view hears an event when one goes up

        partial void CloneGame(SimState copy)
        {
            copy.Foes = Foes.ConvertAll(f => f.Clone());
            copy.Shots = Shots.ConvertAll(f => f.Clone());
            copy.Shards = Shards.ConvertAll(f => f.Clone());
        }
    }

    public static partial class Sim
    {
        public const int TicksPerSecond = 30;
        public const int CurrentSchemaVersion = 1;
        public const int ScenarioTicks = 12000;

        const int FoePool = 72, ShotPool = 72, ShardPool = 72;
        public const int HeroRadius = 100;
        const int SafeTicks = 30, RestTicks = 45;
        static readonly string[] Kinds = { "harder", "faster", "wider", "swifter", "magnet", "heal" };

        public static int RadiusOf(string kind) => kind == "brute" ? 210 : kind == "runner" ? 90 : 120;
        static int HpOf(SimState s, string kind) => kind == "brute" ? 14 + s.Wave * 2 : kind == "runner" ? 2 + s.Wave / 2 : kind == "splitter" ? 2 * (3 + s.Wave) : 3 + s.Wave;
        static int SpeedOf(SimState s, string kind) => kind == "brute" ? s.Tuning.BruteSpeed : kind == "runner" ? s.Tuning.RunnerSpeed : s.Tuning.GruntSpeed;

        /// <summary>One thing a player does (space, or the lower button of a gamepad) and how often it was done: what the shared tests press.</summary>
        public static SimAction Sample => SimAction.Of("dash");
        public static int Sampled(SimState s) => s.Dashes;

        static void Begin(SimState s, string level)
        {
            for (int i = 0; i < FoePool; i++) s.Foes.Add(new Foe());
            for (int i = 0; i < ShotPool; i++) s.Shots.Add(new Shot());
            for (int i = 0; i < ShardPool; i++) s.Shards.Add(new Shard());
            Studio.Sim.Level.Fill(s, level == "" ? Studio.Sim.Level.Make(s) : level);
            s.Health = s.MaxHealth = s.Tuning.Health;
            s.Rest = RestTicks;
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
                case "dash":
                    if (s.DashWait > 0 || s.Choosing) return false;
                    s.Dashing = s.Tuning.DashTicks;
                    s.DashWait = s.Tuning.DashRest;
                    s.Dashes++;
                    return true;
                case "choose": return Take(s, a.Kind);
                default: return false;
            }
        }

        static void Rules(SimState s)
        {
            if (s.Choosing) return;
            if (s.Safe > 0) s.Safe--;
            if (s.DashWait > 0) s.DashWait--;
            MoveHero(s);
            Spawn(s);
            MoveFoes(s);
            Fire(s);
            MoveShots(s);
            Collect(s);
        }

        static void MoveHero(SimState s)
        {
            var t = s.Tuning;
            if (s.MoveX != 0 || s.MoveZ != 0)
            {
                s.FaceX = s.MoveX;
                s.FaceZ = s.MoveZ;
                Grid.Scale(ref s.FaceX, ref s.FaceZ, Grid.One);
            }
            int speed = t.Speed + s.Swifter * 6;
            if (s.Dashing > 0)
            {
                s.Dashing--;
                s.VX = s.FaceX * t.DashSpeed / Grid.One;
                s.VZ = s.FaceZ * t.DashSpeed / Grid.One;
            }
            else
            {
                s.VX = Grid.Toward(s.VX, s.MoveX * speed / Grid.One, t.Grip);
                s.VZ = Grid.Toward(s.VZ, s.MoveZ * speed / Grid.One, t.Grip);
            }
            s.X += s.VX;
            s.Z += s.VZ;
            KeepIn(s, ref s.X, ref s.Z, HeroRadius);
        }

        /// <summary>Out of the pillars and inside the wall.</summary>
        static void KeepIn(SimState s, ref int x, ref int z, int radius)
        {
            for (int i = 0; i < s.Pillars.Count; i++) Grid.PushOut(ref x, ref z, s.Pillars[i].X, s.Pillars[i].Z, s.Pillars[i].R + radius);
            if (Grid.Length(x, z) > s.Radius - radius) Grid.Scale(ref x, ref z, s.Radius - radius);
        }

        static void Spawn(SimState s)
        {
            if (s.ToSpawn == 0)
            {
                if (Alive(s) > 0) return;
                if (s.Wave >= s.Tuning.Waves) { s.Won = true; return; }
                if (--s.Rest > 0) return;
                s.Wave++;
                s.ToSpawn = Math.Min(FoePool, s.Tuning.FirstWave + (s.Wave - 1) * s.Tuning.MoreEachWave);
                s.Rest = RestTicks;
                return;
            }
            if (--s.SpawnWait > 0) return;
            s.SpawnWait = Math.Max(3, s.Tuning.SpawnEvery - s.Wave);
            var foe = FreeFoe(s);
            if (foe == null) return;
            s.ToSpawn--;
            int chance = Roll(s, 1, 100);
            foe.Kind = s.Wave > 2 && chance <= 6 + s.Wave * 2 ? "brute" : s.Wave > 1 && chance <= 40 ? "runner" : s.Wave > 2 && chance > 90 ? "splitter" : "grunt";
            int x = Roll(s, -100, 100), z = Roll(s, -100, 100);
            if (x == 0 && z == 0) x = 1;
            Grid.Scale(ref x, ref z, s.Radius - RadiusOf(foe.Kind));
            // Never on top of the player: then from the other side.
            if (Grid.Sq(x - s.X, z - s.Z) < Grid.Sq(5 * Grid.One, 0)) { x = -x; z = -z; }
            foe.X = x;
            foe.Z = z;
            foe.VX = foe.VZ = 0;
            foe.Hp = HpOf(s, foe.Kind);
            foe.Struck = 100;
            foe.On = true;
        }

        public static int Alive(SimState s)
        {
            int n = 0;
            for (int i = 0; i < s.Foes.Count; i++) if (s.Foes[i].On) n++;
            return n;
        }

        static Foe FreeFoe(SimState s)
        {
            for (int i = 0; i < s.Foes.Count; i++) if (!s.Foes[i].On) return s.Foes[i];
            return null;
        }

        static void MoveFoes(SimState s)
        {
            for (int i = 0; i < s.Foes.Count; i++)
            {
                var f = s.Foes[i];
                if (!f.On) continue;
                f.Struck = Math.Min(100, f.Struck + 1);
                int radius = RadiusOf(f.Kind), speed = SpeedOf(s, f.Kind);
                int dx = s.X - f.X, dz = s.Z - f.Z, far = Grid.Length(dx, dz);
                Grid.Scale(ref dx, ref dz, speed);
                f.VX = Grid.Toward(f.VX, dx, 6);
                f.VZ = Grid.Toward(f.VZ, dz, 6);
                f.X += f.VX;
                f.Z += f.VZ;
                // Foes give way to each other, so a crowd is a ring and not a point.
                for (int j = 0; j < i; j++)
                {
                    var o = s.Foes[j];
                    if (o.On) Grid.PushOut(ref f.X, ref f.Z, o.X, o.Z, (radius + RadiusOf(o.Kind)) * 4 / 5);
                }
                Round(s, f, radius, speed);
                KeepIn(s, ref f.X, ref f.Z, radius);
                if (far > radius + HeroRadius || s.Safe > 0 || s.Dashing > 0) continue;
                s.Hurts++;
                s.Health -= f.Kind == "brute" ? 2 : 1;
                s.Safe = SafeTicks;
                if (s.Health <= 0) { s.Health = 0; s.Lost = true; }
            }
        }

        /// <summary>A foe against a pillar goes round it, on the side the player is.</summary>
        static void Round(SimState s, Foe f, int radius, int speed)
        {
            for (int i = 0; i < s.Pillars.Count; i++)
            {
                var p = s.Pillars[i];
                if (Grid.Sq(f.X - p.X, f.Z - p.Z) > Grid.Sq(p.R + radius + 8, 0)) continue;
                int nx = f.X - p.X, nz = f.Z - p.Z;
                Grid.Scale(ref nx, ref nz, speed);
                int side = (long)nx * (s.Z - p.Z) - (long)nz * (s.X - p.X) >= 0 ? 1 : -1;
                f.X -= nz * side;
                f.Z += nx * side;
            }
        }

        static void Fire(SimState s)
        {
            var t = s.Tuning;
            if (s.FireWait > 0) s.FireWait--;
            Foe near = null;
            long best = Grid.Sq(t.Range * Grid.One, 0);
            for (int i = 0; i < s.Foes.Count; i++)
            {
                var f = s.Foes[i];
                if (!f.On) continue;
                long d = Grid.Sq(f.X - s.X, f.Z - s.Z);
                if (d >= best) continue;
                best = d;
                near = f;
            }
            if (near == null) return;
            // Aim where it will be: the time a shot needs to get there.
            int time = Grid.Sqrt(best) / Math.Max(1, t.ShotSpeed);
            s.AimX = near.X + near.VX * time - s.X;
            s.AimZ = near.Z + near.VZ * time - s.Z;
            Grid.Scale(ref s.AimX, ref s.AimZ, Grid.One);
            if (s.FireWait > 0) return;
            s.FireWait = Math.Max(3, t.FireEvery - s.Faster * 2);
            s.Fired++;
            for (int k = -s.Wider; k <= s.Wider; k++)
            {
                Shot shot = null;
                for (int i = 0; i < s.Shots.Count && shot == null; i++) if (!s.Shots[i].On) shot = s.Shots[i];
                if (shot == null) return;
                // k steps to the side: a fan of shots about ten degrees apart.
                int ax = s.AimX - s.AimZ * k * 45 / Grid.One, az = s.AimZ + s.AimX * k * 45 / Grid.One;
                Grid.Scale(ref ax, ref az, t.ShotSpeed);
                shot.On = true;
                shot.X = s.X;
                shot.Z = s.Z;
                shot.VX = ax;
                shot.VZ = az;
                shot.Left = 60;
            }
        }

        static void MoveShots(SimState s)
        {
            for (int i = 0; i < s.Shots.Count; i++)
            {
                var b = s.Shots[i];
                if (!b.On) continue;
                b.X += b.VX;
                b.Z += b.VZ;
                if (--b.Left <= 0 || Grid.Length(b.X, b.Z) > s.Radius) { b.On = false; continue; }
                for (int k = 0; k < s.Pillars.Count && b.On; k++)
                    if (Grid.Sq(b.X - s.Pillars[k].X, b.Z - s.Pillars[k].Z) < Grid.Sq(s.Pillars[k].R, 0)) b.On = false;
                for (int k = 0; k < s.Foes.Count && b.On; k++)
                {
                    var f = s.Foes[k];
                    if (!f.On || Grid.Sq(b.X - f.X, b.Z - f.Z) > Grid.Sq(RadiusOf(f.Kind) + 60, 0)) continue;
                    b.On = false;
                    f.Hp -= s.Tuning.ShotHurt + s.Harder;
                    f.Struck = 0;
                    f.VX += b.VX / 6;
                    f.VZ += b.VZ / 6;
                    if (f.Hp <= 0) Down(s, f);
                }
            }
        }

        static void Down(SimState s, Foe f)
        {
            f.On = false;
            s.Downed++;
            for (int i = 0; i < s.Shards.Count; i++)
            {
                if (s.Shards[i].On) continue;
                s.Shards[i].On = true;
                s.Shards[i].X = f.X;
                s.Shards[i].Z = f.Z;
                break;
            }
            if (f.Kind == "splitter") Split(s, f);
        }

        /// <summary>Two runners stand up where a splitter went down, side by side. The first may take its slot.</summary>
        static void Split(SimState s, Foe fallen)
        {
            int x = fallen.X, z = fallen.Z, apart = RadiusOf("runner");
            for (int side = -1; side <= 1; side += 2)
            {
                var foe = FreeFoe(s);
                if (foe == null) return;
                foe.Kind = "runner";
                foe.X = x + side * apart;
                foe.Z = z;
                KeepIn(s, ref foe.X, ref foe.Z, apart);
                foe.VX = foe.VZ = 0;
                foe.Hp = HpOf(s, foe.Kind);
                foe.Struck = 100;
                foe.On = true;
            }
        }

        static void Collect(SimState s)
        {
            int reach = (2 + s.Magnet * 2) * Grid.One;
            for (int i = 0; i < s.Shards.Count; i++)
            {
                var g = s.Shards[i];
                if (!g.On) continue;
                long d = Grid.Sq(g.X - s.X, g.Z - s.Z);
                if (d > Grid.Sq(reach, 0)) continue;
                g.X = Grid.Toward(g.X, s.X, 90);
                g.Z = Grid.Toward(g.Z, s.Z, 90);
                if (d > Grid.Sq(HeroRadius + 60, 0)) continue;
                g.On = false;
                s.Collected++;
            }
            if (s.Collected < s.Level * s.Tuning.ShardsToLevel) return;
            s.Level++;
            Offer(s);
        }

        static void Offer(SimState s)
        {
            int a = Roll(s, 0, Kinds.Length - 1), b = Roll(s, 0, Kinds.Length - 2), c = Roll(s, 0, Kinds.Length - 3);
            if (b >= a) b++;
            for (int k = 0; k < Kinds.Length; k++)
            {
                if (k == a || k == b) continue;
                if (c-- == 0) { c = k; break; }
            }
            s.Offer1 = Kinds[a];
            s.Offer2 = Kinds[b];
            s.Offer3 = Kinds[c];
            s.Choosing = true;
            s.Choices++;
        }

        /// <summary>An upgrade by its name, or by its place: "1", "2", "3".</summary>
        static bool Take(SimState s, string kind)
        {
            if (kind == "1") kind = s.Offer1; else if (kind == "2") kind = s.Offer2; else if (kind == "3") kind = s.Offer3;
            if (!s.Choosing || kind == "" || (kind != s.Offer1 && kind != s.Offer2 && kind != s.Offer3)) return false;
            if (kind == "harder") s.Harder++;
            else if (kind == "faster") s.Faster++;
            else if (kind == "wider") s.Wider++;
            else if (kind == "swifter") s.Swifter++;
            else if (kind == "magnet") s.Magnet++;
            else s.Health = Math.Min(++s.MaxHealth, s.Health + 3);
            s.Offer1 = s.Offer2 = s.Offer3 = "";
            s.Choosing = false;
            s.Upgrades++;
            s.Safe = SafeTicks;
            return true;
        }

        public static List<string> Invariants(SimState s)
        {
            var found = new List<string>();
            if (s.Won && s.Lost) found.Add("WON_AND_LOST");
            if (s.Health < 0 || s.Health > s.MaxHealth) found.Add($"HEALTH: {s.Health} of {s.MaxHealth}");
            if (Grid.Length(s.X, s.Z) > s.Radius) found.Add($"OUTSIDE: {s.X},{s.Z}");
            foreach (var f in s.Foes) if (f.On && f.Hp <= 0) found.Add($"STANDING_AND_DOWN: {f.Kind}");
            if (s.Wave > s.Tuning.Waves) found.Add($"WAVE: {s.Wave}");
            return found;
        }

        static readonly string[] Wanted = { "wider", "faster", "harder", "heal", "swifter", "magnet" };

        /// <summary>The player that wins: it runs from the crowd in a circle, picks up shards when there is room, and dashes out when it is caught.</summary>
        public static SimAction[] ExpandPolicy(SimState s, int tick)
        {
            if (s.Choosing)
            {
                foreach (var w in Wanted)
                    if (w == s.Offer1 || w == s.Offer2 || w == s.Offer3)
                        if (w != "wider" || s.Wider < 2) return new[] { SimAction.Of("choose", 0, 0, w) };
                return new[] { SimAction.Of("choose", 0, 0, "1") };
            }
            if (tick % 3 != 0) return Array.Empty<SimAction>();
            long fx = 0, fz = 0;
            int nearest = int.MaxValue;
            foreach (var f in s.Foes)
            {
                if (!f.On) continue;
                int dx = s.X - f.X, dz = s.Z - f.Z, far = Math.Max(40, Grid.Length(dx, dz) - RadiusOf(f.Kind));
                nearest = Math.Min(nearest, far);
                if (far > 7 * Grid.One) continue;
                long push = 40000000L / ((long)far * far);
                fx += dx * push / 256;
                fz += dz * push / 256;
                fx += -dz * push / 512; // and round it, always the same way
                fz += dx * push / 512;
            }
            if (nearest > 3 * Grid.One)
            {
                Shard goal = null;
                long best = long.MaxValue;
                foreach (var g in s.Shards)
                {
                    long d = Grid.Sq(g.X - s.X, g.Z - s.Z);
                    if (g.On && d < best) { best = d; goal = g; }
                }
                if (goal != null)
                {
                    int gx = goal.X - s.X, gz = goal.Z - s.Z;
                    Grid.Scale(ref gx, ref gz, 400);
                    fx += gx;
                    fz += gz;
                }
            }
            // The wall is a corner to be caught in: keep off it.
            int out_ = Grid.Length(s.X, s.Z);
            if (out_ > s.Radius * 6 / 10)
            {
                fx -= (long)s.X * (out_ - s.Radius * 6 / 10) / 300;
                fz -= (long)s.Z * (out_ - s.Radius * 6 / 10) / 300;
            }
            int mx = (int)Math.Max(-100000, Math.Min(100000, fx)), mz = (int)Math.Max(-100000, Math.Min(100000, fz));
            if (Grid.Length(mx, mz) < 30) { mx = 0; mz = 0; }
            Grid.Scale(ref mx, ref mz, Grid.One);
            var asked = new List<SimAction>();
            if (Grid.Length(mx - s.MoveX, mz - s.MoveZ) > 50) asked.Add(SimAction.Of("move", mx, mz));
            if (nearest < 170 && s.DashWait == 0) asked.Add(SimAction.Of("dash"));
            return asked.ToArray();
        }
    }
}
