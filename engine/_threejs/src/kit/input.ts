/**
 * What the player does, from keys, touch and a gamepad at once: a direction and the names of the actions pressed since the last tick.
 * A direction is two whole numbers from -100 to 100, so the rules get the same input on every device.
 */
export interface Controls {
  /** Action name → the key codes that do it (KeyboardEvent.code: the place of the key, the same on every keyboard layout). */
  actions: Record<string, string[]>;
  /** Action name → gamepad button number (0 is the lower one of the four). */
  pad?: Record<string, number>;
}
export interface Read {
  x: number;
  z: number;
  pressed: string[];
  held: string[];
}
const MOVE: Record<string, [number, number]> = {
  KeyW: [0, -1], ArrowUp: [0, -1], KeyS: [0, 1], ArrowDown: [0, 1], KeyA: [-1, 0], ArrowLeft: [-1, 0], KeyD: [1, 0], ArrowRight: [1, 0],
};
const DEAD = 0.18;

/** A stick or a set of keys as two whole numbers, never longer than 100 together. */
export function direction(x: number, z: number): { x: number; z: number } {
  const len = Math.hypot(x, z);
  if (len < DEAD) return { x: 0, z: 0 };
  const k = 100 / Math.max(1, len);
  return { x: Math.round(x * k) || 0, z: Math.round(z * k) || 0 };
}

export function createInput(controls: Controls, on: { touch: boolean; gamepad: boolean }, ui: HTMLElement, say: (key: string) => string) {
  const keys = new Set<string>();
  const pressed = new Set<string>();
  const buttons = new Set<string>();
  const stick = { x: 0, z: 0 };
  const actionOf = (code: string) => Object.entries(controls.actions).find(([, codes]) => codes.includes(code))?.[0];
  const typing = (e: Event) => e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(e.target.tagName);

  addEventListener('keydown', (e) => {
    if (typing(e) || e.ctrlKey || e.metaKey || e.altKey) return;
    const action = actionOf(e.code);
    if (!action && !MOVE[e.code]) return;
    e.preventDefault();
    if (!e.repeat && action) pressed.add(action);
    keys.add(e.code);
  });
  addEventListener('keyup', (e) => keys.delete(e.code));
  // A key let go in another window is never heard here.
  addEventListener('blur', () => {
    keys.clear();
    buttons.clear();
  });

  if (on.touch && matchMedia('(pointer: coarse)').matches) addTouch(ui, stick, Object.keys(controls.actions).map((a): [string, string] => [a, say(`act.${a}`)]), pressed, buttons);

  const padWas = new Set<string>();
  const readPad = () => {
    const pad = on.gamepad ? navigator.getGamepads?.().find((p) => p?.connected) : null;
    if (!pad) return { x: 0, z: 0, held: [] as string[] };
    const held = Object.entries(controls.pad ?? {}).filter(([, b]) => pad.buttons[b]?.pressed).map(([a]) => a);
    for (const a of held) if (!padWas.has(a)) pressed.add(a);
    padWas.clear();
    for (const a of held) padWas.add(a);
    return { x: pad.axes[0] ?? 0, z: pad.axes[1] ?? 0, held };
  };

  return {
    /** Once a tick. An action pressed between two ticks is in exactly one of them. */
    read(): Read {
      const pad = readPad();
      let x = stick.x + pad.x;
      let z = stick.z + pad.z;
      for (const code of keys) {
        x += MOVE[code]?.[0] ?? 0;
        z += MOVE[code]?.[1] ?? 0;
      }
      const held = Object.keys(controls.actions)
        .filter((a) => pad.held.includes(a) || buttons.has(a) || controls.actions[a]?.some((c) => keys.has(c)));
      const now = [...pressed];
      pressed.clear();
      return { ...direction(x, z), pressed: now, held };
    },
    /** A button on the screen, or a test, does the action. */
    press: (action: string) => void pressed.add(action),
    clear: () => pressed.clear(),
  };
}
export type Input = ReturnType<typeof createInput>;

/** A stick under the left thumb, wherever it lands, and one round button an action under the right one. */
function addTouch(ui: HTMLElement, stick: { x: number; z: number }, actions: [string, string][], pressed: Set<string>, held: Set<string>) {
  const pad = Object.assign(document.createElement('div'), { className: 'kit-stick' });
  const knob = Object.assign(document.createElement('i'), { className: 'kit-knob' });
  pad.append(knob);
  let id = -1;
  let from = [0, 0];
  const move = (e: PointerEvent) => {
    if (e.pointerId !== id) return;
    const far = 56;
    let x = (e.clientX - (from[0] ?? 0)) / far;
    let z = (e.clientY - (from[1] ?? 0)) / far;
    const len = Math.max(1, Math.hypot(x, z));
    x /= len;
    z /= len;
    Object.assign(stick, { x, z });
    knob.style.transform = `translate(${(from[0] ?? 0) - 40 + x * 40}px, ${(from[1] ?? 0) - 40 + z * 40}px)`;
  };
  const end = (e: PointerEvent) => {
    if (e.pointerId !== id) return;
    id = -1;
    Object.assign(stick, { x: 0, z: 0 });
    pad.classList.remove('on');
  };
  pad.addEventListener('pointerdown', (e) => {
    if (id >= 0) return;
    id = e.pointerId;
    from = [e.clientX, e.clientY];
    pad.setPointerCapture(id);
    pad.classList.add('on');
    move(e);
  });
  pad.addEventListener('pointermove', move);
  pad.addEventListener('pointerup', end);
  pad.addEventListener('pointercancel', end);
  ui.append(pad);
  const row = Object.assign(document.createElement('div'), { className: 'kit-buttons' });
  for (const [action, label] of actions) {
    const b = Object.assign(document.createElement('button'), { className: 'kit-act', type: 'button', textContent: label });
    b.dataset.action = action;
    b.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      pressed.add(action);
      held.add(action);
    });
    for (const up of ['pointerup', 'pointercancel', 'pointerleave']) b.addEventListener(up, () => held.delete(action));
    row.append(b);
  }
  ui.append(row);
}
