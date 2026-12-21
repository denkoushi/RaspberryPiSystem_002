import { innerPoint } from './fingerTarget';

export const FINGER_POINTER_ID = 9001;
export const DRAG_THRESHOLD_LIGHT = 16;
export const DRAG_THRESHOLD_BUTTON = 28;

let captured: Element | null = null;
let owners = 0;
let restore: (() => void) | undefined;

function pointer(type: string, mouse: MouseEventInit, pointerId = FINGER_POINTER_ID) {
  const init = { ...mouse, pointerId, pointerType: 'mouse', isPrimary: true };
  if (window.PointerEvent) return new PointerEvent(type, init);
  return Object.assign(new MouseEvent(type, mouse), { pointerId, pointerType: 'mouse', isPrimary: true });
}

export function getCapturedElement() {
  if (!captured?.isConnected) captured = null;
  return captured;
}

export function releaseVirtualCapture(dispatchLostEvent: boolean) {
  const receiver = getCapturedElement();
  captured = null;
  if (dispatchLostEvent) receiver?.dispatchEvent(pointer('lostpointercapture', { bubbles: true }));
}

export function installVirtualPointerCapture() {
  if (!owners) {
    const proto = Element.prototype;
    const original = {
      setPointerCapture: proto.setPointerCapture,
      releasePointerCapture: proto.releasePointerCapture,
      hasPointerCapture: proto.hasPointerCapture
    };
    const hooks: Pick<Element, keyof typeof original> & ThisType<Element> = {
      setPointerCapture(id) {
        if (id !== FINGER_POINTER_ID) return original.setPointerCapture?.call(this, id);
        captured = this.isConnected ? this : null;
      },
      releasePointerCapture(id) {
        if (id !== FINGER_POINTER_ID) return original.releasePointerCapture?.call(this, id);
        if (captured === this) releaseVirtualCapture(true);
      },
      hasPointerCapture(id) {
        if (id !== FINGER_POINTER_ID) return original.hasPointerCapture?.call(this, id) ?? false;
        return getCapturedElement() === this;
      }
    };
    const undo: (() => void)[] = [];
    try {
      for (const key of Object.keys(hooks) as (keyof typeof hooks)[]) {
        const descriptor = Object.getOwnPropertyDescriptor(proto, key);
        Object.defineProperty(proto, key, { configurable: true, writable: true, value: hooks[key] });
        undo.push(() => descriptor ? Object.defineProperty(proto, key, descriptor) : Reflect.deleteProperty(proto, key));
      }
    } catch (error) {
      undo.forEach((reset) => reset());
      throw error;
    }
    restore = () => undo.forEach((reset) => reset());
  }
  owners++;
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    if (--owners === 0) {
      captured = null;
      restore?.();
      restore = undefined;
    }
  };
}

function mouseInit(clientX: number, clientY: number, buttons: number, button = 0) {
  return { bubbles: true, cancelable: true, button, buttons, clientX, clientY };
}

function down(el: Element, x: number, y: number) {
  const mouse = mouseInit(x, y, 1);
  const pointerDown = el.dispatchEvent(pointer('pointerdown', mouse));
  const mouseDown = el.dispatchEvent(new MouseEvent('mousedown', mouse));
  if (pointerDown && mouseDown && el instanceof HTMLElement &&
      (el.tabIndex >= 0 || el.hasAttribute('tabindex') || el.isContentEditable)) {
    el.focus({ preventScroll: true });
  }
}

function up(el: Element, x: number, y: number, click: boolean) {
  const mouse = mouseInit(x, y, 0);
  el.dispatchEvent(pointer('pointerup', mouse));
  el.dispatchEvent(new MouseEvent('mouseup', mouse));
  if (click && el.isConnected) el.dispatchEvent(new MouseEvent('click', mouse));
}

function cancelPointer(el: Element, x: number, y: number) {
  const mouse = mouseInit(x, y, 0);
  el.dispatchEvent(pointer('pointercancel', mouse));
  if (el.isConnected) el.dispatchEvent(new MouseEvent('mouseup', mouse));
}

export function dispatchImmediateClick(target: HTMLElement) {
  const rect = target.getBoundingClientRect();
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  try {
    down(target, x, y);
    up(target, x, y, true);
  } finally {
    releaseVirtualCapture(true);
  }
}

function findScrollableAncestor(el: Element | null) {
  for (let node = el; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    const scrollable = /^(auto|scroll|overlay)$/;
    if ((node.scrollHeight > node.clientHeight && scrollable.test(style.overflowY || style.overflow)) ||
        (node.scrollWidth > node.clientWidth && scrollable.test(style.overflowX || style.overflow))) return node;
  }
  const root = document.scrollingElement;
  return root && (root.scrollHeight > root.clientHeight || root.scrollWidth > root.clientWidth) ? root : null;
}

function updateRange(input: HTMLInputElement, x: number) {
  const rect = input.getBoundingClientRect();
  if (!rect.width) return;
  const min = Number(input.min || 0);
  const max = Number(input.max || 100);
  const fraction = Math.min(1, Math.max(0, (x - rect.left) / rect.width));
  // range のネイティブ setter で React の値追跡を経由せず更新する。
  const step = input.step === 'any' ? 0 : Number(input.step) || 1;
  const delta = fraction * (max - min);
  const value = min + (step ? Math.round(delta / step) * step : delta);
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, String(value));
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

type State = {
  phase: 'idle' | 'pressed' | 'dragging';
  mode: 'none' | 'element' | 'range' | 'scroll';
  anchorX: number;
  anchorY: number;
};

export function createFingerInteraction() {
  const cleanup = installVirtualPointerCapture();
  const idle: State = { phase: 'idle', mode: 'none', anchorX: 0, anchorY: 0 };
  let state = idle;
  let element: Element | null = null;
  let range: HTMLInputElement | null = null;
  let scroll: Element | null = null;
  let clickable = false;
  let threshold = DRAG_THRESHOLD_LIGHT;
  let dispatchX = 0;
  let dispatchY = 0;
  let lastX = 0;
  let lastY = 0;

  function finish() {
    state = idle;
    element = range = scroll = null;
    clickable = false;
    releaseVirtualCapture(true);
  }

  function cancel() {
    if (state.phase === 'idle') return;
    const receiver = getCapturedElement() ?? element;
    try {
      if (state.mode !== 'scroll' && receiver?.isConnected) {
        cancelPointer(receiver, lastX, lastY);
      }
    } finally {
      finish();
    }
  }

  function press(anchorX: number, anchorY: number, target: HTMLElement | null, dispatchPoint?: { x: number; y: number }) {
    cancel();
    element = target ?? document.elementFromPoint(anchorX, anchorY);
    clickable = !!target;
    lastX = anchorX;
    lastY = anchorY;
    dispatchX = dispatchPoint?.x ?? anchorX;
    dispatchY = dispatchPoint?.y ?? anchorY;
    const rect = target?.getBoundingClientRect();
    if (rect && rect.width > 0 && rect.height > 0 &&
        (dispatchX < rect.left || dispatchX > rect.right || dispatchY < rect.top || dispatchY > rect.bottom)) {
      const inner = innerPoint(rect, dispatchX, dispatchY);
      dispatchX = inner.x;
      dispatchY = inner.y;
    }
    state = { phase: 'pressed', mode: 'none', anchorX, anchorY };
    range = element instanceof HTMLInputElement && element.type === 'range' ? element : null;
    if (element) down(element, dispatchX, dispatchY);
    threshold = getCapturedElement() || range || !target ? DRAG_THRESHOLD_LIGHT : DRAG_THRESHOLD_BUTTON;
  }

  function move(x: number, y: number) {
    if (state.phase === 'idle') return state;
    if (state.phase === 'pressed') {
      if (Math.hypot(x - state.anchorX, y - state.anchorY) < threshold) return state;
      const capture = getCapturedElement();
      if (!capture && !range) scroll = findScrollableAncestor(element);
      state = { ...state, phase: 'dragging', mode: capture ? 'element' : range ? 'range' : scroll ? 'scroll' : 'element' };
      if (scroll && element?.isConnected) cancelPointer(element, x, y);
    }
    if (scroll) {
      if (scroll.isConnected) {
        if (typeof scroll.scrollBy === 'function') scroll.scrollBy({ left: lastX - x, top: lastY - y, behavior: 'instant' });
        else {
          scroll.scrollLeft += lastX - x;
          scroll.scrollTop += lastY - y;
        }
      }
    } else {
      if (state.mode === 'range' && range?.isConnected) updateRange(range, x);
      element ??= document.elementFromPoint(x, y);
      const receiver = getCapturedElement() ?? element;
      if (receiver?.isConnected) {
        receiver.dispatchEvent(pointer('pointermove', mouseInit(x, y, 1, -1)));
        receiver.dispatchEvent(new MouseEvent('mousemove', mouseInit(x, y, 1)));
      }
    }
    lastX = x;
    lastY = y;
    return state;
  }

  function release(x: number, y: number) {
    const dragged = state.phase === 'dragging';
    if (state.phase === 'idle') return { clicked: false, dragged, x, y };
    const receiver = getCapturedElement() ?? element;
    try {
      if (state.mode === 'scroll' || !receiver?.isConnected) return { clicked: false, dragged, x, y };
      const shouldClick = !dragged && clickable;
      if (!dragged) {
        x = dispatchX;
        y = dispatchY;
        if (range) updateRange(range, x);
      }
      up(receiver, x, y, shouldClick);
      if (range && state.mode !== 'element') range.dispatchEvent(new Event('change', { bubbles: true }));
      return { clicked: shouldClick, dragged, x, y };
    } finally {
      finish();
    }
  }

  function dispose() {
    try {
      cancel();
    } finally {
      cleanup();
    }
  }

  return { getState: () => state, press, move, release, cancel, dispose, dispatchImmediateClick };
}
