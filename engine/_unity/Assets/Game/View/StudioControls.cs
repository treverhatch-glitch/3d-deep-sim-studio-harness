// The game's keys, buttons and sticks, each with a name and a word for the player. A kit lists them once; the tip at the start, the
// tests (ControlsTests) and the harness's check of the Game Bible's controls read the same list.
using System;
using System.Collections.Generic;
using UnityEngine;
using UnityEngine.InputSystem;

namespace Studio.Game
{
    public sealed class StudioControls : IDisposable
    {
        readonly Dictionary<string, InputAction> all = new Dictionary<string, InputAction>();
        readonly List<string> words = new List<string>();

        /// <summary>True while a menu is open: then only what is always awake answers.</summary>
        public Func<bool> Asleep = () => false;

        /// <summary>A button: Press("jump", "Space or A: jump", Jump, "&lt;Keyboard&gt;/space", "&lt;Gamepad&gt;/buttonSouth").</summary>
        public void Press(string name, string says, Action down, Action up, params string[] on)
        {
            var a = new InputAction(name, InputActionType.Button);
            foreach (var path in on) a.AddBinding(path);
            if (down != null) a.started += _ => { if (!Asleep()) down(); };
            if (up != null) a.canceled += _ => up();
            Add(name, says, a);
        }

        /// <summary>A button that also answers in a menu: pause, a choice by its number.</summary>
        public void Always(string name, string says, Action down, params string[] on)
        {
            Press(name, says, null, null, on);
            all[name].started += _ => down();
        }

        /// <summary>A direction from WASD, the arrows and the left stick (or the right one, or the mouse).</summary>
        public void Direction(string name, string says, bool keys, params string[] sticks)
        {
            var a = new InputAction(name, InputActionType.Value, null, null, null, "Vector2");
            if (keys)
                foreach (var set in new[] { new[] { "w", "s", "a", "d" }, new[] { "upArrow", "downArrow", "leftArrow", "rightArrow" } })
                    a.AddCompositeBinding("2DVector").With("Up", "<Keyboard>/" + set[0]).With("Down", "<Keyboard>/" + set[1])
                        .With("Left", "<Keyboard>/" + set[2]).With("Right", "<Keyboard>/" + set[3]);
            foreach (var path in sticks) a.AddBinding(path);
            Add(name, says, a);
        }

        void Add(string name, string says, InputAction a)
        {
            all[name] = a;
            if (says != "") words.Add(says);
            a.Enable();
        }

        public Vector2 Read(string name) => all[name].ReadValue<Vector2>();
        public bool Held(string name) => all[name].IsPressed();
        public IEnumerable<string> Names => all.Keys;
        public string Words => string.Join("     ", words);

        public void Dispose()
        {
            foreach (var a in all.Values) { a.Disable(); a.Dispose(); }
            all.Clear();
        }
    }
}
