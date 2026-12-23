/** qa/bench/tasks/arena.mjs — tasks on the arena kit (qa/bench/tasks/platformer.mjs says how a task is written). */
const RULES = 'Assets/Sim/Rules.cs';
const FLAT =
  'static SimState Empty(params (string, int)[] tuning)\n        {\n            var s = B.New("radius 1400", tuning);\n            s.Rest = 100000;\n            return s;\n        }\n        static Foe Stand(SimState s, string kind, int x, int z, int hp = 5)\n        {\n            var f = s.Foes.First(o => !o.On);\n            f.On = true; f.Kind = kind; f.X = x; f.Z = z; f.VX = f.VZ = 0; f.Hp = hp; f.Struck = 100;\n            return f;\n        }\n        ';
const COUNTERS = '        public int Fired, Downed, Hurts, Dashes, Upgrades;';

export default [
  {
    id: 'heal-too-much',
    kit: 'arena',
    hard: 1,
    ask: 'The heal upgrade can leave the player with more health than the bar can show, and the game then stops with a HEALTH finding. Mend the rule, not the check.',
    setup: [[RULES, 'else s.Health = Math.Min(++s.MaxHealth, s.Health + 3);', 'else { s.MaxHealth++; s.Health += 3; }']],
    tests: `
        static SimState Healed(int health)
        {
            var s = B.New("radius 1400");
            s.Health = health;
            s.Choosing = true;
            s.Offer1 = "heal"; s.Offer2 = "harder"; s.Offer3 = "faster";
            B.Do(s, "choose", 0, 0, "heal");
            return s;
        }
        [Test] public void NeverMoreThanTheBar() { var s = Healed(6); Assert.AreEqual(7, s.MaxHealth); Assert.AreEqual(7, s.Health); Assert.IsEmpty(Sim.Invariants(s)); }
        [Test] public void AHurtPlayerGetsThree() { var s = Healed(2); Assert.AreEqual(5, s.Health); Assert.AreEqual(7, s.MaxHealth); }
        [Test] public void TheCheckIsStillThere() { var s = B.New("radius 1400"); s.Health = 99; Assert.IsNotEmpty(Sim.Invariants(s)); }`,
    solution: { edits: [[RULES, 'else { s.MaxHealth++; s.Health += 3; }', 'else s.Health = Math.Min(++s.MaxHealth, s.Health + 3);']] },
  },
  {
    id: 'dash-hurts',
    kit: 'arena',
    hard: 2,
    ask: 'A dash should be a weapon too: a new number DashHurt in Tuning (0 to 20, default 0) is taken from every foe the player dashes through, once for each dash. A foe that has none left goes down like one that was shot. At 0 nothing changes.',
    tests: `
        ${FLAT}static SimState Through(int hurt, int hp)
        {
            var s = Empty(("DashHurt", hurt), ("Range", 2), ("FireEvery", 90));
            s.FireWait = 80;
            Stand(s, "grunt", 420, 0, hp);
            s.FaceX = 256; s.FaceZ = 0;
            B.Do(s, "dash");
            B.Run(s, 6);
            return s;
        }
        [Test] public void ItTakesThatMuchOnce() => Assert.AreEqual(6, Through(4, 10).Foes[0].Hp);
        [Test] public void AFoeWithNoneLeftGoesDown() { var s = Through(4, 3); Assert.IsFalse(s.Foes[0].On); Assert.AreEqual(1, s.Downed); Assert.AreEqual(1, s.Shards.Count(g => g.On) + s.Collected); }
        [Test] public void NothingByDefault() => Assert.AreEqual(10, Through(0, 10).Foes[0].Hp);`,
    solution: {
      save: { tuning: { DashHurt: 0 }, foes: { Dashed: 0 } },
      edits: [
        [
          RULES,
          '        [Knob(1, 30, 1, AtStart = true)] public int Health = 6;',
          '        [Knob(0, 20, 1)] public int DashHurt = 0;\n        [Knob(1, 30, 1, AtStart = true)] public int Health = 6;',
        ],
        [RULES, '        public Foe Clone()', '        public int Dashed; // the dash that hurt it last\n        public Foe Clone()'],
        [
          RULES,
          '                int radius = RadiusOf(f.Kind), speed = SpeedOf(s, f.Kind);',
          '                int radius = RadiusOf(f.Kind), speed = SpeedOf(s, f.Kind);\n                if (s.Tuning.DashHurt > 0 && s.Dashing > 0 && f.Dashed != s.Dashes && Grid.Sq(s.X - f.X, s.Z - f.Z) < Grid.Sq(radius + HeroRadius, 0))\n                {\n                    f.Dashed = s.Dashes;\n                    f.Struck = 0;\n                    f.Hp -= s.Tuning.DashHurt;\n                    if (f.Hp <= 0) { Down(s, f); continue; }\n                }',
        ],
        [RULES, '            foe.Struck = 100;', '            foe.Struck = 100;\n            foe.Dashed = 0;'],
      ],
    },
  },
  {
    id: 'shield',
    kit: 'arena',
    hard: 2,
    ask: 'Add an upgrade "shield". Taking it adds one to a new field Shields of SimState. A hit that would cost health takes one shield instead, and gives the same moment of safety. It is offered by chance like the others.',
    tests: `
        ${FLAT}[Test] public void ItCanBeTaken()
        {
            var s = Empty();
            s.Choosing = true; s.Offer1 = "shield"; s.Offer2 = "harder"; s.Offer3 = "faster";
            B.Do(s, "choose", 0, 0, "1");
            Assert.AreEqual(1, B.Int(s, "Shields"));
        }
        [Test] public void ItTakesTheHit()
        {
            var s = Empty();
            B.Set(s, "Shields", 1);
            Stand(s, "brute", 150, 0, 500);
            B.Run(s, 2);
            Assert.AreEqual(s.MaxHealth, s.Health);
            Assert.AreEqual(0, B.Int(s, "Shields"));
            Assert.Greater(s.Safe, 0);
            B.Run(s, 60);
            Assert.Less(s.Health, s.MaxHealth, "the second hit counts");
        }
        [Test] public void ItIsOffered()
        {
            for (uint seed = 1; seed < 9; seed++)
            {
                var s = Sim.CreateInitialState(seed);
                for (int t = 1; t < Sim.ScenarioTicks && Sim.Outcome(s) == ""; t++) { Sim.Advance(s, Sim.ExpandPolicy(s, t)); if (s.Offer1 == "shield" || s.Offer2 == "shield" || s.Offer3 == "shield") return; }
            }
            Assert.Fail("in eight games nobody was offered a shield");
        }`,
    solution: {
      save: { state: { Shields: 0 } },
      edits: [
        [RULES, '"magnet", "heal" };\n\n', '"magnet", "heal", "shield" };\n\n'],
        [RULES, COUNTERS, `        public int Shields;\n${COUNTERS}`],
        [
          RULES,
          '            else if (kind == "magnet") s.Magnet++;',
          '            else if (kind == "magnet") s.Magnet++;\n            else if (kind == "shield") s.Shields++;',
        ],
        [
          RULES,
          '                s.Hurts++;\n                s.Health -= f.Kind == "brute" ? 2 : 1;\n                s.Safe = SafeTicks;',
          '                s.Safe = SafeTicks;\n                if (s.Shields > 0) { s.Shields--; continue; }\n                s.Hurts++;\n                s.Health -= f.Kind == "brute" ? 2 : 1;',
        ],
        [
          RULES,
          'Wanted = { "wider", "faster", "harder", "heal", "swifter", "magnet" }',
          'Wanted = { "wider", "faster", "harder", "heal", "shield", "swifter", "magnet" }',
        ],
      ],
    },
  },
  {
    id: 'splitter',
    kit: 'arena',
    hard: 3,
    ask: 'Add a fourth kind of foe, "splitter": as big and as quick as a grunt, twice its health. When it goes down, two runners stand up where it was. From the third wave on about one foe in ten is one. The game must still be winnable.',
    tests: `
        ${FLAT}[Test] public void TwoRunnersStandUp()
        {
            var s = Empty();
            Stand(s, "splitter", 900, 0, 1);
            for (int i = 0; i < 90 && s.Downed == 0; i++) B.Run(s, 1);
            Assert.AreEqual(1, s.Downed);
            Assert.AreEqual(2, s.Foes.Count(f => f.On && f.Kind == "runner"));
            Assert.IsEmpty(Sim.Invariants(s));
        }
        [Test] public void AGruntDoesNot()
        {
            var s = Empty();
            Stand(s, "grunt", 900, 0, 1);
            for (int i = 0; i < 90 && s.Downed == 0; i++) B.Run(s, 1);
            Assert.AreEqual(0, s.Foes.Count(f => f.On));
        }
        [Test] public void TheyComeFromTheThirdWave()
        {
            bool seen = false;
            for (uint seed = 1; seed < 9; seed++)
            {
                var s = Sim.CreateInitialState(seed);
                for (int t = 1; t < Sim.ScenarioTicks && Sim.Outcome(s) == ""; t++)
                {
                    Sim.Advance(s, Sim.ExpandPolicy(s, t));
                    bool now = s.Foes.Any(f => f.On && f.Kind == "splitter");
                    if (now) Assert.GreaterOrEqual(s.Wave, 3);
                    seen |= now;
                }
            }
            Assert.IsTrue(seen);
        }`,
    solution: {
      edits: [
        [
          RULES,
          'static int HpOf(SimState s, string kind) => kind == "brute" ?',
          'static int HpOf(SimState s, string kind) => kind == "splitter" ? 2 * (3 + s.Wave) : kind == "brute" ?',
        ],
        [
          RULES,
          's.Wave > 1 && chance <= 40 ? "runner" : "grunt";',
          's.Wave > 1 && chance <= 40 ? "runner" : s.Wave > 2 && chance > 90 ? "splitter" : "grunt";',
        ],
        [
          RULES,
          '            f.On = false;\n            s.Downed++;\n',
          '            f.On = false;\n            s.Downed++;\n            for (int k = -1; k <= 1 && f.Kind == "splitter"; k += 2)\n            {\n                var r = FreeFoe(s, f);\n                if (r == null) break;\n                r.On = true;\n                r.Kind = "runner";\n                r.X = f.X;\n                r.Z = f.Z + k * 95;\n                r.VX = r.VZ = 0;\n                r.Hp = HpOf(s, "runner");\n                r.Struck = 100;\n            }\n',
        ],
        [
          RULES,
          '        static Foe FreeFoe(SimState s)\n        {\n            for (int i = 0; i < s.Foes.Count; i++) if (!s.Foes[i].On) return s.Foes[i];',
          '        static Foe FreeFoe(SimState s, Foe not = null)\n        {\n            for (int i = 0; i < s.Foes.Count; i++) if (!s.Foes[i].On && s.Foes[i] != not) return s.Foes[i];',
        ],
      ],
    },
  },
  {
    id: 'boss',
    kit: 'arena',
    hard: 3,
    ask: 'The last wave needs a boss: its first foe is of a new kind "boss", as big as two brutes side by side at most and slower than a brute, with 80 health, and a touch costs 2. There is one of it in a game. It counts for the wave like any foe, and the game must still be winnable.',
    tests: `
        [Test] public void OneBossInTheLastWaveOnly()
        {
            for (uint seed = 1; seed < 5; seed++)
            {
                var s = Sim.CreateInitialState(seed);
                int came = 0;
                bool there = false;
                for (int t = 1; t < Sim.ScenarioTicks && Sim.Outcome(s) == ""; t++)
                {
                    Sim.Advance(s, Sim.ExpandPolicy(s, t));
                    var boss = s.Foes.FirstOrDefault(f => f.On && f.Kind == "boss");
                    if (boss != null && !there) { came++; Assert.AreEqual(s.Tuning.Waves, s.Wave); Assert.GreaterOrEqual(boss.Hp, 70); }
                    there = boss != null;
                }
                Assert.AreEqual(1, came, $"seed {seed}");
            }
        }
        [Test] public void ItIsBigAndSlow()
        {
            Assert.That(Sim.RadiusOf("boss"), Is.InRange(Sim.RadiusOf("brute") + 1, Sim.RadiusOf("brute") * 2));
            var s = B.New("radius 1400");
            s.Rest = 100000;
            var f = s.Foes[0];
            f.On = true; f.Kind = "boss"; f.X = 3000; f.Hp = 80;
            B.Run(s, 40);
            Assert.Less(Math.Abs(f.VX), s.Tuning.BruteSpeed);
            Assert.Greater(Math.Abs(f.VX), 0);
        }`,
    solution: {
      edits: [
        [RULES, 'RadiusOf(string kind) => kind == "brute" ?', 'RadiusOf(string kind) => kind == "boss" ? 330 : kind == "brute" ?'],
        [
          RULES,
          'static int HpOf(SimState s, string kind) => kind == "brute" ?',
          'static int HpOf(SimState s, string kind) => kind == "boss" ? 80 : kind == "brute" ?',
        ],
        [
          RULES,
          'static int SpeedOf(SimState s, string kind) => kind == "brute" ?',
          'static int SpeedOf(SimState s, string kind) => kind == "boss" ? Math.Max(1, s.Tuning.BruteSpeed * 3 / 4) : kind == "brute" ?',
        ],
        [
          RULES,
          '            s.ToSpawn--;\n',
          '            bool first = s.Wave == s.Tuning.Waves && s.ToSpawn == Math.Min(FoePool, s.Tuning.FirstWave + (s.Wave - 1) * s.Tuning.MoreEachWave);\n            s.ToSpawn--;\n',
        ],
        [RULES, 'foe.Kind = s.Wave > 2', 'foe.Kind = first ? "boss" : s.Wave > 2'],
        [RULES, 's.Health -= f.Kind == "brute" ? 2 : 1;', 's.Health -= f.Kind == "brute" || f.Kind == "boss" ? 2 : 1;'],
      ],
    },
  },
  {
    id: 'garbage',
    kit: 'arena',
    hard: 2,
    ask: 'The game hitches: ticks make garbage. The test TheWorstTickAllocatesNothing shows it. Find where and mend it; the game itself must stay the same, tick for tick.',
    setup: [
      [
        RULES,
        '            Foe near = null;\n            long best = Grid.Sq(t.Range * Grid.One, 0);\n            for (int i = 0; i < s.Foes.Count; i++)\n            {\n                var f = s.Foes[i];\n                if (!f.On) continue;\n',
        '            Foe near = null;\n            long best = Grid.Sq(t.Range * Grid.One, 0);\n            foreach (var f in s.Foes.FindAll(o => o.On))\n            {\n',
      ],
    ],
    same: true,
    tests: `
        [Test] public void NoTickOfAWholeGameMakesGarbage()
        {
            var s = Sim.CreateInitialState(5);
            long worst = 0;
            for (int t = 1; t <= 1500 && Sim.Outcome(s) == ""; t++)
            {
                var asked = Sim.ExpandPolicy(s, t);
                if (asked.Length > 0) { Sim.Advance(s, asked); continue; }
                long before = GC.GetAllocatedBytesForCurrentThread();
                Sim.Advance(s);
                worst = Math.Max(worst, GC.GetAllocatedBytesForCurrentThread() - before);
            }
            Assert.AreEqual(0, worst);
        }`,
    solution: {
      edits: [
        [
          RULES,
          '            foreach (var f in s.Foes.FindAll(o => o.On))\n            {\n',
          '            for (int i = 0; i < s.Foes.Count; i++)\n            {\n                var f = s.Foes[i];\n                if (!f.On) continue;\n',
        ],
      ],
    },
  },
  {
    id: 'own-arena',
    kit: 'arena',
    hard: 2,
    ask: 'Lay out an arena by hand: Assets/Game/Resources/StudioLevel.txt, in the words Assets/Sim/Level.cs reads. Its radius is 1300 to 1600, it has five to eight pillars of at least three sizes, none closer than 260 centimetres to another or to the wall, and the player of the tests (Sim.ExpandPolicy) wins on seeds 1, 2 and 3.',
    tests: `
        static string Text => B.Text("Assets/Game/Resources/StudioLevel.txt");
        [Test] public void ItHasWhatWasAsked()
        {
            var s = B.New(Text);
            Assert.That(s.Radius, Is.InRange(1299 * Grid.One / 100, 1601 * Grid.One / 100));
            Assert.That(s.Pillars.Count, Is.InRange(5, 8));
            Assert.GreaterOrEqual(s.Pillars.Select(p => p.R).Distinct().Count(), 3);
        }
        [Test] public void ThereIsRoomToRun()
        {
            var s = B.New(Text);
            int room = 258 * Grid.One / 100;
            foreach (var p in s.Pillars)
            {
                Assert.LessOrEqual(Grid.Length(p.X, p.Z) + p.R + room, s.Radius, "too close to the wall");
                foreach (var o in s.Pillars) if (o != p) Assert.GreaterOrEqual(Grid.Length(p.X - o.X, p.Z - o.Z), p.R + o.R + room);
            }
        }
        [Test] public void ItCanBeWon() { for (uint seed = 1; seed < 4; seed++) Assert.AreEqual("won", Sim.RunScenario(seed, Sim.ScenarioTicks, null, Text).Outcome, $"seed {seed}"); }`,
    solution: {
      files: {
        'Assets/Game/Resources/StudioLevel.txt':
          'radius 1500\npillar 600 0 130\npillar -600 0 130\npillar 0 700 100\npillar 0 -700 100\npillar 760 760 80\npillar -760 -760 80\n',
      },
    },
  },
];
