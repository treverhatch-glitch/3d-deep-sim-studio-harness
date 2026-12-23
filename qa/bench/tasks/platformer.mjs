/** qa/bench/tasks/platformer.mjs — tasks on the side-scrolling kit. ask: what the session is told; tests: the hidden milestones; solution: one that passes. */
const RULES = 'Assets/Sim/Rules.cs';
const LEVEL = 'Assets/Sim/Level.cs';
const HP = '        public int Jumps, Stomps, Falls, Flags;';
const AIR =
  "static readonly string Air = string.Join(\"\\n\", new string('.', 30), new string('.', 30), new string('.', 30), new string('.', 30), new string('.', 30), new string('.', 30), \"...S........................D.\", new string('#', 30));\n        ";
/** A ledge to walk off, and springs below it. */
const LEDGE = `string.Join("\\n", new string('.', 30), new string('.', 30), new string('.', 30), new string('.', 30), "...S..........................", "#####JJJJJJJJJJJJJJJJJJ.....D.", new string('#', 30))`;

export default [
  {
    id: 'run-faster',
    kit: 'platformer',
    hard: 1,
    ask: 'The hero should run faster: a RunSpeed of 36 instead of 34. This is a number, not a rule: set it in the tuning file the game reads (Assets/Game/Resources/StudioTuning.json) and leave the C# alone.',
    tests: `
        [Test] public void TheFileSetsIt() => Assert.AreEqual(36, SimTuning.Read(B.Text("Assets/Game/Resources/StudioTuning.json")).RunSpeed);
        [Test] public void TheRulesKeepTheirDefault() => Assert.AreEqual(34, new Tuning().RunSpeed);`,
    solution: { files: { 'Assets/Game/Resources/StudioTuning.json': '{ "sim.RunSpeed": 36 }\n' } },
  },
  {
    id: 'pit-costs-two',
    kit: 'platformer',
    hard: 1,
    ask: 'Players say that falling into a pit takes two lives and not one. Find out why and mend it.',
    setup: [
      [
        RULES,
        'if (s.Y < -Grid.One * 2 || (spiked && s.Safe == 0)) Fall(s);',
        'if (s.Y < -Grid.One * 2) { s.Lives--; Fall(s); }\n            else if (spiked && s.Safe == 0) Fall(s);',
      ],
    ],
    tests: `
        static readonly string Hole = "............\\n..S.......D.\\n####....####";
        [Test] public void APitTakesOneLife()
        {
            var s = B.New(Hole);
            for (int i = 0; i < 300 && s.Falls == 0; i++) B.Do(s, "move", 1);
            Assert.AreEqual(1, s.Falls);
            Assert.AreEqual(s.Tuning.Lives - 1, s.Lives);
        }
        [Test] public void SpikesStillTakeOne()
        {
            var s = B.New("............\\n..S..^....D.\\n############");
            for (int i = 0; i < 300 && s.Falls == 0; i++) B.Do(s, "move", 1);
            Assert.AreEqual(s.Tuning.Lives - 1, s.Lives);
        }`,
    solution: {
      edits: [
        [
          RULES,
          'if (s.Y < -Grid.One * 2) { s.Lives--; Fall(s); }\n            else if (spiked && s.Safe == 0) Fall(s);',
          'if (s.Y < -Grid.One * 2 || (spiked && s.Safe == 0)) Fall(s);',
        ],
      ],
    },
  },
  {
    id: 'air-jump',
    kit: 'platformer',
    hard: 2,
    ask: 'Give the hero jumps in the air: a new number AirJumps in Tuning (0 to 3, default 0) says how many more jumps it may make before it lands again. Each one counts in Jumps like any other. With AirJumps at 0 the game plays exactly as before.',
    tests: `
        ${AIR}static int JumpsOf(int air, int presses)
        {
            var s = B.New(Air, ("AirJumps", air));
            B.Run(s, 5);
            for (int i = 0; i < presses; i++) { B.Do(s, "jump"); B.Run(s, 16); }
            return s.Jumps;
        }
        [Test] public void OneMoreInTheAir() { Assert.AreEqual(2, JumpsOf(1, 2)); }
        [Test] public void NotMoreThanItSays() { Assert.AreEqual(2, JumpsOf(1, 3)); Assert.AreEqual(3, JumpsOf(2, 3)); }
        [Test] public void NoneByDefault() { Assert.AreEqual(1, JumpsOf(0, 2)); }
        [Test] public void ALandingGivesThemBack()
        {
            var s = B.New(Air, ("AirJumps", 1));
            for (int k = 0; k < 2; k++) { B.Run(s, 120); B.Do(s, "jump"); B.Run(s, 16); B.Do(s, "jump"); }
            Assert.AreEqual(4, s.Jumps);
        }`,
    solution: {
      save: { state: { AirLeft: 0 }, tuning: { AirJumps: 0 } },
      edits: [
        [
          RULES,
          '        [Knob(1, 9, 1, AtStart = true)] public int Lives = 3;',
          '        [Knob(0, 3, 1)] public int AirJumps = 0;\n        [Knob(1, 9, 1, AtStart = true)] public int Lives = 3;',
        ],
        [RULES, HP, `        public int AirLeft;\n${HP}`],
        [
          RULES,
          'if (s.SincePress <= t.BufferTicks && s.SinceGround <= t.CoyoteTicks)\n            {',
          'bool air = s.SincePress == 0 && s.SinceGround > t.CoyoteTicks && s.AirLeft > 0;\n            if (air || (s.SincePress <= t.BufferTicks && s.SinceGround <= t.CoyoteTicks))\n            {\n                if (air) s.AirLeft--;',
        ],
        [
          RULES,
          's.SinceGround = s.Grounded ? 0 :',
          'if (s.Grounded) s.AirLeft = t.AirJumps;\n            s.SinceGround = s.Grounded ? 0 :',
        ],
      ],
    },
  },
  {
    id: 'spring',
    kit: 'platformer',
    hard: 2,
    ask: "Add a spring to the levels: the letter 'J' on a tile above the ground. A hero that comes down on it is thrown up at one and a half times JumpSpeed, whether or not jump is held. Count the throws in a new field Springs of SimState. The level maker does not have to use it.",
    tests: `
        static SimState Fall()
        {
            var s = B.New(${LEDGE});
            for (int i = 0; i < 80 && B.Int(s, "Springs") == 0; i++) B.Do(s, "move", 1);
            return s;
        }
        [Test] public void TheLetterIsALevel() => Assert.DoesNotThrow(() => B.New(${LEDGE}));
        [Test] public void ItThrowsTheHeroUp()
        {
            var s = Fall();
            Assert.AreEqual(1, B.Int(s, "Springs"));
            int top = s.Y;
            for (int i = 0; i < 60; i++) { B.Do(s, "move", 0); top = Math.Max(top, s.Y); }
            Assert.Greater(top, 3 * Grid.One);
        }
        [Test] public void OldSavesLoad() => Assert.AreEqual(0, B.Int(B.OldSave(), "Springs"));`,
    solution: {
      save: { state: { Springs: 0, Thrown: false } },
      edits: [
        [LEVEL, "Door = 'D', Flag = 'C';", "Door = 'D', Flag = 'C', Spring = 'J';"],
        [LEVEL, '".#=^owSDC"', '".#=^owSDCJ"'],
        [RULES, HP, `        public int Springs;\n        public bool Thrown; // by a spring: a short press does not cut it\n${HP}`],
        [
          RULES,
          'if (!s.JumpHeld && s.VY > t.JumpSpeed / 3)',
          'if (s.VY <= 0) s.Thrown = false;\n            if (!s.JumpHeld && !s.Thrown && s.VY > t.JumpSpeed / 3)',
        ],
        [
          RULES,
          '            MoveSideways(s);\n            MoveUpright(s);\n',
          '            MoveSideways(s);\n            bool down = s.VY < 0;\n            MoveUpright(s);\n            if (down && s.VY <= 0 && Level.At(s, Grid.Tile(s.X), Grid.Tile(s.Y + 20)) == Level.Spring)\n            {\n                s.VY = t.JumpSpeed * 3 / 2;\n                s.Grounded = false;\n                s.Thrown = true;\n                s.Springs++;\n            }\n',
        ],
      ],
    },
  },
  {
    id: 'own-level',
    kit: 'platformer',
    hard: 2,
    ask: 'Draw the first level by hand: Assets/Game/Resources/StudioLevel.txt, in the letters Assets/Sim/Level.cs reads. It is at least 60 tiles wide and has at least two pits, two walkers, one flag, one shelf and twelve coins, and the player of the tests (Sim.ExpandPolicy) wins it.',
    tests: `
        static string Text => B.Text("Assets/Game/Resources/StudioLevel.txt");
        [Test] public void ItHasWhatWasAsked()
        {
            var rows = Level.Read(Text);
            int Count(char c) => rows.Sum(r => r.Count(x => x == c));
            Assert.GreaterOrEqual(rows[0].Length, 60);
            Assert.That(Count('w') >= 2 && Count('C') >= 1 && Count('=') >= 1 && Count('o') >= 12, $"walkers {Count('w')}, flags {Count('C')}, shelves {Count('=')}, coins {Count('o')}");
        }
        [Test] public void ItHasTwoPits()
        {
            var s = B.New(Text);
            int pits = 0;
            for (int x = 1; x < s.Map[0].Length; x++) if (Level.Pit(s, x) && !Level.Pit(s, x - 1)) pits++;
            Assert.GreaterOrEqual(pits, 2);
        }
        [Test] public void ItCanBeWon() => Assert.AreEqual("won", Sim.RunScenario(1, Sim.ScenarioTicks, null, Text).Outcome);`,
    solution: {
      files: {
        'Assets/Game/Resources/StudioLevel.txt':
          [
            '................................................................',
            '................................................................',
            '................................................................',
            '................................................................',
            '..................................oooo..........................',
            '..................................====..........................',
            '.......oooo.......o......................o......ooo.............',
            '...S............w......C.....w........................oooo..D...',
            '#################..####################..#######################',
            '#################..####################..#######################',
          ].join('\n') + '\n',
      },
    },
  },
  {
    id: 'score',
    kit: 'platformer',
    hard: 3,
    ask: 'Keep a score: a new field Score of SimState, 10 for a coin and 50 for a walker jumped on, raised in the tick it happens. A save from before the score must load with the score its coins and walkers are worth.',
    tests: `
        [Test] public void AGameEndsWithTheRightScore()
        {
            var s = Sim.RunScenario(3).State;
            Assert.Greater(s.Coins, 0);
            Assert.AreEqual(s.Coins * 10 + s.Stomps * 50, B.Int(s, "Score"));
        }
        [Test] public void AnOldSaveGetsItsScore() { var s = B.OldSave(); Assert.AreEqual(s.Coins * 10 + s.Stomps * 50, B.Int(s, "Score")); }
        [Test] public void AnOldSaveWithCoinsGetsTheirScore()
        {
            var save = (Dictionary<string, object>)SimText.Parse(B.Text("Assets/Tests/EditMode/Saves/v1.json"));
            SimMigrations.State(save)["Coins"] = 4d;
            SimMigrations.State(save)["Stomps"] = 2d;
            Assert.AreEqual(140, Convert.ToInt32(SimMigrations.State(SimMigrations.Migrate(save))["Score"]));
        }`,
    solution: {
      save: {
        step: 'save => SimMigrations.State(save)["Score"] = (double)SimMigrations.State(save)["Coins"] * 10 + (double)SimMigrations.State(save)["Stomps"] * 50',
      },
      edits: [
        [RULES, HP, `        public int Score;\n${HP}`],
        [RULES, '                    s.Coins++;', '                    s.Coins++;\n                    s.Score += 10;'],
        [RULES, '                    s.Stomps++;', '                    s.Stomps++;\n                    s.Score += 50;'],
      ],
    },
  },
  {
    id: 'hero-stands-out',
    kit: 'platformer',
    hard: 1,
    ask: 'In our snowy look the hero is hard to see. In Assets/Game/Resources/StudioStyle.json only change the colour "hero" so that it is clearly another colour than hillFar, hillNear, ground and groundTop. Every other colour stays.',
    setupStyle: { hero: '#b9d2e6', hillFar: '#a8c8e8', hillNear: '#7fa8d0', ground: '#7f98b8', groundTop: '#f2f8ff' },
    style: { changed: ['hero'], apart: ['hillFar', 'hillNear', 'ground', 'groundTop'], least: 0.22 },
    solution: { style: { hero: '#e8503a' } },
  },
];
