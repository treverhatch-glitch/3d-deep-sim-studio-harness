// The writing on the screen: figures along the top, a bar, a message in the middle, a menu with buttons a mouse, a key or a gamepad can
// press. Built in code from a few calls, in the colours of the style, and it grows with the screen.
using System;
using System.Collections.Generic;
using UnityEngine;
using UnityEngine.EventSystems;
using UnityEngine.InputSystem.UI;
using UnityEngine.UI;

namespace Studio.Game
{
    public sealed class StudioHud
    {
        readonly Transform root;
        readonly Font font;
        readonly Dictionary<string, Text> figures = new Dictionary<string, Text>();
        readonly Dictionary<string, RectTransform> bars = new Dictionary<string, RectTransform>();
        readonly GameObject menu, corner;
        readonly Text title, note, tip, name;
        readonly List<Button> buttons = new List<Button>();
        float tipLeft, nameLeft;

        public StudioHud(List<GameObject> owned, Action pause)
        {
            if (UnityEngine.Object.FindAnyObjectByType<EventSystem>() == null)
            {
                var es = new GameObject("EventSystem");
                es.AddComponent<EventSystem>();
                es.AddComponent<InputSystemUIInputModule>();
                UnityEngine.Object.DontDestroyOnLoad(es);
                owned.Add(es);
            }
            var go = new GameObject("HUD");
            UnityEngine.Object.DontDestroyOnLoad(go);
            owned.Add(go);
            var canvas = go.AddComponent<Canvas>();
            canvas.renderMode = RenderMode.ScreenSpaceOverlay;
            var scaler = go.AddComponent<CanvasScaler>();
            // The same figures StudioUiScaleGuard asks of every canvas.
            scaler.uiScaleMode = CanvasScaler.ScaleMode.ScaleWithScreenSize;
            scaler.referenceResolution = new Vector2(1920, 1080);
            scaler.matchWidthOrHeight = 0.5f;
            go.AddComponent<GraphicRaycaster>();
            root = go.transform;
            font = Resources.Load<Font>("StudioFont");
            if (font == null) font = Resources.GetBuiltinResource<Font>("LegacyRuntime.ttf");

            tip = Label(root, "Tip", new Vector2(0.5f, 0f), new Vector2(0, 40), new Vector2(1500, 130), 28, TextAnchor.MiddleCenter);
            name = Label(root, "GameTitle", new Vector2(0.5f, 0.5f), new Vector2(0, 170), new Vector2(1700, 170), 96, TextAnchor.MiddleCenter);
            menu = Panel(root, "Menu", new Vector2(0.5f, 0.5f), Vector2.zero, new Vector2(720, 520), 0.82f).gameObject;
            title = Label(menu.transform, "Title", new Vector2(0.5f, 1f), new Vector2(0, -40), new Vector2(680, 90), 64, TextAnchor.MiddleCenter);
            note = Label(menu.transform, "Note", new Vector2(0.5f, 1f), new Vector2(0, -135), new Vector2(640, 150), 26, TextAnchor.UpperCenter);
            menu.SetActive(false);
            corner = Press(root, "Pause", "II", new Vector2(1, 0), new Vector2(-32, 32), new Vector2(72, 72), pause).gameObject;
        }

        Button Press(Transform parent, string name, string words, Vector2 corner, Vector2 at, Vector2 size, Action press)
        {
            var rt = Panel(parent, name, corner, at, size, 1f);
            rt.GetComponent<Image>().color = Color.white;
            var b = rt.gameObject.AddComponent<Button>();
            var look = b.colors;
            look.normalColor = StudioLook.Between("panel", "accent", 0.55f);
            look.highlightedColor = look.selectedColor = StudioLook.Of("accent");
            look.pressedColor = StudioLook.Between("accent", "ink", 0.4f);
            b.colors = look;
            b.onClick.AddListener(() => press());
            Label(rt, "Text", new Vector2(0.5f, 0.5f), Vector2.zero, size - new Vector2(16, 8), 30, TextAnchor.MiddleCenter).text = words;
            return b;
        }

        RectTransform Panel(Transform parent, string name, Vector2 corner, Vector2 at, Vector2 size, float dark)
        {
            var go = new GameObject(name, typeof(RectTransform), typeof(Image), typeof(StudioPlainImage));
            var rt = Set(go, parent, corner, at, size);
            var c = StudioLook.Of("panel");
            c.a = dark;
            go.GetComponent<Image>().color = c;
            return rt;
        }

        static RectTransform Set(GameObject go, Transform parent, Vector2 corner, Vector2 at, Vector2 size)
        {
            go.transform.SetParent(parent, false);
            var rt = (RectTransform)go.transform;
            rt.anchorMin = rt.anchorMax = rt.pivot = corner;
            rt.anchoredPosition = at;
            rt.sizeDelta = size;
            return rt;
        }

        Text Label(Transform parent, string name, Vector2 corner, Vector2 at, Vector2 size, int points, TextAnchor side)
        {
            var go = new GameObject(name, typeof(RectTransform), typeof(Text), typeof(Outline));
            Set(go, parent, corner, at, size);
            var t = go.GetComponent<Text>();
            t.font = font;
            t.fontSize = points;
            t.alignment = side;
            t.color = StudioLook.Of("ink");
            t.raycastTarget = false;
            t.horizontalOverflow = HorizontalWrapMode.Wrap;
            t.verticalOverflow = VerticalWrapMode.Overflow;
            // White words are read over a white cloud too.
            var edge = go.GetComponent<Outline>();
            edge.effectDistance = new Vector2(2, -2);
            edge.effectColor = new Color(0f, 0f, 0f, 0.7f);
            return t;
        }

        /// <summary>A figure at a corner of the screen: Figure("coins", corner, place).</summary>
        public void Figure(string name, Vector2 corner, Vector2 at, int points = 36)
        {
            var side = corner.x < 0.4f ? TextAnchor.UpperLeft : corner.x > 0.6f ? TextAnchor.UpperRight : TextAnchor.UpperCenter;
            figures[name] = Label(root, name, corner, at, new Vector2(700, points + 14), points, side);
        }

        public void Say(string name, string text)
        {
            if (figures.TryGetValue(name, out var t) && t.text != text) t.text = text;
        }

        public void Bar(string name, Vector2 corner, Vector2 at, Vector2 size, string colour)
        {
            var back = Panel(root, name, corner, at, size, 0.55f);
            var fill = Panel(back, name + "Fill", new Vector2(0, 0.5f), new Vector2(4, 0), new Vector2(size.x - 8, size.y - 8), 1f);
            fill.GetComponent<Image>().color = StudioLook.Of(colour);
            fill.GetComponent<Image>().raycastTarget = back.GetComponent<Image>().raycastTarget = false;
            bars[name] = fill;
        }

        public void Fill(string name, float share)
        {
            if (!bars.TryGetValue(name, out var fill)) return;
            float full = ((RectTransform)fill.parent).sizeDelta.x - 8f;
            fill.sizeDelta = new Vector2(full * Mathf.Clamp01(share), fill.sizeDelta.y);
        }

        /// <summary>A line at the foot of the screen for some seconds: how to move, what was found.</summary>
        public void Tip(string text, float seconds)
        {
            tip.text = text;
            tipLeft = seconds;
        }

        /// <summary>Large in the middle for some seconds: the name of the game as it starts.</summary>
        public void Announce(string text, float seconds)
        {
            name.text = text;
            nameLeft = seconds;
        }

        public void Move(float dt)
        {
            if (nameLeft > 0f)
            {
                nameLeft -= dt;
                var ink = name.color;
                ink.a = Mathf.Clamp01(nameLeft);
                name.color = ink;
                if (nameLeft <= 0f) name.text = "";
            }
            if (tipLeft <= 0f) return;
            tipLeft -= dt;
            var c = tip.color;
            c.a = Mathf.Clamp01(tipLeft * 2f);
            tip.color = c;
        }

        public bool MenuOpen => menu.activeSelf;
        public IReadOnlyList<Button> Buttons => buttons;

        /// <summary>A menu in the middle of the screen; the first button has the focus, so a gamepad can press it at once.</summary>
        public void Menu(string heading, string text, params (string label, Action press)[] choices)
        {
            title.text = heading;
            note.text = text;
            foreach (var b in buttons) if (b != null) UnityEngine.Object.Destroy(b.gameObject);
            buttons.Clear();
            ((RectTransform)menu.transform).sizeDelta = new Vector2(720, 320 + choices.Length * 84);
            for (int i = 0; i < choices.Length; i++)
                buttons.Add(Press(menu.transform, choices[i].label, choices[i].label, new Vector2(0.5f, 1f), new Vector2(0, -300 - i * 84), new Vector2(520, 68), choices[i].press));
            menu.SetActive(true);
            corner.SetActive(false);
            if (EventSystem.current != null && buttons.Count > 0) EventSystem.current.SetSelectedGameObject(buttons[0].gameObject);
        }

        public void CloseMenu()
        {
            menu.SetActive(false);
            corner.SetActive(true);
            if (EventSystem.current != null) EventSystem.current.SetSelectedGameObject(null);
        }
    }
}
