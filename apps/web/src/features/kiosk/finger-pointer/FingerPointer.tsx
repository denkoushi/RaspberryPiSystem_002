import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';

import { clamp } from '../../../lib/number-utils';
import { AGENT_PINCH_MISS_TOLERANCE_MS, RECOVERY_MS, createSelfInspectionFingerGesture } from '../../part-measurement/selfInspectionFingerGesture';
import { useSelfInspectionHandCamera } from '../../part-measurement/useSelfInspectionHandCamera';

import { createFingerInteraction } from './fingerInteraction';
import { fingerTarget, forgetPlaces, isDangerous, magneticCursorPosition, SNAP_RADIUS, stillVisible } from './fingerTarget';

import type { ReactNode, RefObject } from 'react';

type Hit = ReturnType<ReturnType<typeof createSelfInspectionFingerGesture>>;
type Board = {
  scope: string;
  root: HTMLElement | null;
  onFrame: (hit: Hit, now: number) => void;
};

type FingerInput = {
  camera?: MediaDeviceInfo;
  enabled: boolean;
  setEnabled: (enabled: boolean) => void;
  board: RefObject<Board | null>;
};

// 動いている間は手の動きだけを映し、止まってからゆっくりボタンの中心へ寄せる。
const REST_MS = 250;
const PULL_RATE = 10;
const FingerContext = createContext<FingerInput | null>(null);

export function useFingerInput() {
  return useContext(FingerContext);
}

export function FingerPointerProvider({ children }: { children: ReactNode }) {
  const [camera, setCamera] = useState<MediaDeviceInfo>();
  const [enabled, setEnabled] = useState(false);
  const board = useRef<Board | null>(null);
  const stop = useCallback(() => setEnabled(false), []);
  useEffect(() => {
    const media = navigator.mediaDevices;
    let latest = 0;
    function refresh() {
      const request = ++latest;
      media?.enumerateDevices?.().then((devices) => {
        if (request === latest) setCamera(devices.find((device) => device.kind === 'videoinput'));
      }).catch((error) => console.warn('[finger input] enumerateDevices', error));
    }
    refresh();
    media?.addEventListener?.('devicechange', refresh);
    return () => {
      latest++;
      media?.removeEventListener?.('devicechange', refresh);
    };
  }, []);
  const value = useMemo(() => ({ camera, enabled, setEnabled, board }), [camera, enabled]);

  return (
    <FingerContext.Provider value={value}>
      {children}
      {enabled && camera && <FingerPointer deviceId={camera.deviceId} board={board} onStop={stop} />}
    </FingerContext.Provider>
  );
}

const COLOR_IDLE = '#38bdf8';
const COLOR_LOCKED = '#22d3ee';
const COLOR_DRAG = '#f59e0b';
const COLOR_DANGER = '#ef4444';
const SNAP_EASE_MS = 65;
const SNAP_RETARGET_EPSILON = 0.5;
const SNAP_EASE_MIN_DISTANCE = 2;

export function springStep(x: number, v: number, goal: number, dt: number, w = 40) {
  const e = Math.exp(-w * dt);
  const offset = x - goal;
  const s = (v + w * offset) * dt;
  return [goal + (offset + s) * e, (v - w * s) * e] as const;
}

function FingerPointer({ deviceId, board, onStop }: {
  deviceId: string;
  board: FingerInput['board'];
  onStop: () => void;
}) {
  const route = useLocation().key;
  const gesture = useMemo(createSelfInspectionFingerGesture, []);
  const cursor = useRef<HTMLDivElement>(null);
  const outline = useRef<HTMLDivElement>(null);
  const interaction = useRef<ReturnType<typeof createFingerInteraction> | null>(null);
  const ripple = useRef<HTMLDivElement>(null);
  const rippleFrame = useRef(0);
  const rippleTimer = useRef(0);
  const hideTimer = useRef(0);
  const missTimer = useRef(0);
  const idleTimer = useRef(0);
  const armTimer = useRef(0);
  const armed = useRef<{ target: HTMLElement; at: number } | null>(null);
  const readyAt = useRef(0);
  const rest = useRef<{ target: HTMLElement; since: number } | null>(null);

  const pending = useRef<{ target: HTMLElement | null; locked: boolean } | null>(null);
  const shown = useRef<{ target: HTMLElement; rect: DOMRect; pad: number; armed: boolean; locked: boolean } | null>(null);

  function disarm() {
    if (!armed.current) return;
    armed.current = null;
    window.clearTimeout(armTimer.current);
    if (shown.current?.armed && !outline.current?.hidden && !pending.current && motion.current.active) {
      const { target, locked } = shown.current;
      if (motion.current.capturedAt !== undefined) {
        pending.current = { target, locked };
        if (!motion.current.request) motion.current.request = requestAnimationFrame(step);
      } else if (outline.current) showTarget(target, locked);
    }
  }

  useLayoutEffect(() => {
    interaction.current?.cancel();
    cancelAnimationFrame(rippleFrame.current);
    window.clearTimeout(rippleTimer.current);
    if (ripple.current) ripple.current.hidden = true;
    readyAt.current = performance.now() + 300;
    armed.current = null;
    rest.current = null;
    forgetPlaces();
    window.clearTimeout(armTimer.current);
    if (outline.current) showTarget(null);
  }, [route]);

  function showTarget(target: HTMLElement | null, locked = false) {
    const box = outline.current!;
    pending.current = null;
    if (!target) {
      if (!box.hidden) box.hidden = true;
      shown.current = null;
      return;
    }
    const rect = target.getBoundingClientRect();
    const highlight = armed.current?.target === target;
    const last = shown.current;
    if (box.hidden) box.hidden = false;
    if (last?.target === target && last.armed === highlight && last.locked === locked && last.rect.left === rect.left &&
        last.rect.top === rect.top && last.rect.width === rect.width && last.rect.height === rect.height) return;
    const tight = locked && !highlight;
    const pad = tight ? 2 : 4;
    shown.current = { target, rect, pad, armed: highlight, locked };
    box.style.transform = `translate(${rect.left - pad}px, ${rect.top - pad}px)`;
    if (!last || last.rect.width + last.pad * 2 !== rect.width + pad * 2) box.style.width = `${rect.width + pad * 2}px`;
    if (!last || last.rect.height + last.pad * 2 !== rect.height + pad * 2) box.style.height = `${rect.height + pad * 2}px`;
    if (!last || last.armed !== highlight || (!highlight && last.locked !== locked)) {
      box.style.borderColor = highlight ? COLOR_DANGER : locked ? COLOR_LOCKED : COLOR_IDLE;
    }
    box.style.boxShadow = tight ? '0 0 0 4px rgb(34 211 238 / 40%)' : '';
  }

  function canPress(target: HTMLElement | null, now: number) {
    if (target && isDangerous(target) && (armed.current?.target !== target || now - armed.current.at >= 3000)) {
      disarm();
      armed.current = { target, at: now };
      armTimer.current = window.setTimeout(disarm, 3000);
      return false;
    }
    disarm();
    return true;
  }

  function flash(x: number, y: number) {
    const ring = ripple.current;
    if (!ring) return;
    cancelAnimationFrame(rippleFrame.current);
    window.clearTimeout(rippleTimer.current);
    const translate = `translate(${x}px, ${y}px)`;
    ring.hidden = false;
    ring.style.transition = 'none';
    ring.style.transform = `${translate} scale(0.7)`;
    ring.style.opacity = '0.9';
    rippleFrame.current = requestAnimationFrame(() => {
      rippleFrame.current = requestAnimationFrame(() => {
        ring.style.transition = 'transform 220ms ease-out, opacity 220ms ease-out';
        ring.style.transform = `${translate} scale(2.1)`;
        ring.style.opacity = '0';
        rippleTimer.current = window.setTimeout(() => { ring.hidden = true; }, 220);
      });
    });
  }

  // 判定座標(px, py)と表示座標(x, y)は分け、予測値を次の速度計算にも使わない。
  const motion = useRef({
    active: false, easeOut: false, request: 0, at: 0, duration: 0, px: 0, py: 0, fromX: 0, fromY: 0, x: 0, y: 0,
    drawnAt: 0, springVx: 0, springVy: 0,
    // ボタンへ寄せるずれ。手の動きのばねとは分けて足す。
    pullToX: 0, pullToY: 0, pullX: 0, pullY: 0, pullVx: 0, pullVy: 0,
    capturedAt: undefined as number | undefined, vx: 0, vy: 0, predict: false, progress: 0, shownProgress: -1
  });

  function stopMotion() {
    const m = motion.current;
    if (m.request) cancelAnimationFrame(m.request);
    m.request = 0;
    m.active = false;
    m.predict = false;
    m.vx = m.vy = 0;
  }

  function clearLost(now: number, hideCursor: boolean) {
    window.clearTimeout(missTimer.current);
    missTimer.current = 0;
    stopMotion();
    interaction.current?.cancel();
    if (hideCursor && cursor.current) cursor.current.hidden = true;
    disarm();
    board.current?.onFrame(null, now);
    if (outline.current) showTarget(null);
  }

  function step() {
    const m = motion.current;
    m.request = 0;
    if (!m.active || !cursor.current) return;
    const now = performance.now();
    const elapsed = now - m.at;
    let x: number, y: number, more: boolean;
    let { pullX, pullY } = m;
    if (m.capturedAt !== undefined) {
      const dt = clamp(now - m.drawnAt, 0, 50) / 1000;
      m.drawnAt = now;
      const maxLead = m.predict ? Math.min(40, SNAP_RADIUS / Math.hypot(m.vx, m.vy)) : 0;
      const lead = Math.min(elapsed, maxLead);
      const goalX = clamp(m.px + m.vx * lead, 0, window.innerWidth);
      const goalY = clamp(m.py + m.vy * lead, 0, window.innerHeight);
      [x, m.springVx] = springStep(m.x, m.springVx, goalX, dt);
      [y, m.springVy] = springStep(m.y, m.springVy, goalY, dt);
      x = clamp(x, 0, window.innerWidth);
      y = clamp(y, 0, window.innerHeight);
      [pullX, m.pullVx] = springStep(pullX, m.pullVx, m.pullToX, dt, PULL_RATE);
      [pullY, m.pullVy] = springStep(pullY, m.pullVy, m.pullToY, dt, PULL_RATE);
      const pulling = Math.hypot(pullX - m.pullToX, pullY - m.pullToY) >= 0.1 || Math.hypot(m.pullVx, m.pullVy) >= 1;
      if (!pulling) {
        pullX = m.pullToX;
        pullY = m.pullToY;
        m.pullVx = m.pullVy = 0;
      }
      more = lead < maxLead || Math.hypot(x - goalX, y - goalY) >= 0.1 || Math.hypot(m.springVx, m.springVy) >= 1;
      if (!more) {
        x = goalX;
        y = goalY;
        m.springVx = m.springVy = 0;
      }
      more ||= pulling;
    } else {
      const t = m.duration ? clamp(elapsed / m.duration, 0, 1) : 1;
      const a = m.easeOut ? 1 - (1 - t) ** 2 : t;
      x = clamp(m.fromX + (m.px - m.fromX) * a, 0, window.innerWidth);
      y = clamp(m.fromY + (m.py - m.fromY) * a, 0, window.innerHeight);
      more = t < 1;
    }
    if (pending.current) showTarget(pending.current.target, pending.current.locked);
    if (x !== m.x || y !== m.y || pullX !== m.pullX || pullY !== m.pullY || m.shownProgress !== m.progress) {
      m.shownProgress = m.progress;
      m.x = x;
      m.y = y;
      m.pullX = pullX;
      m.pullY = pullY;
      cursor.current.style.transform = `translate(${x + pullX}px, ${y + pullY}px) scale(${1 - 0.3 * m.progress})`;
    }
    if (more) m.request = requestAnimationFrame(step);
  }

  useEffect(() => {
    window.addEventListener('scroll', forgetPlaces, { capture: true, passive: true });
    window.addEventListener('resize', forgetPlaces);
    return () => {
      window.removeEventListener('scroll', forgetPlaces, { capture: true });
      window.removeEventListener('resize', forgetPlaces);
      forgetPlaces();
    };
  }, []);

  useLayoutEffect(() => {
    const controller = createFingerInteraction();
    interaction.current = controller;
    idleTimer.current = window.setTimeout(onStop, 300_000);
    return () => {
      controller.dispose();
      interaction.current = null;
      cancelAnimationFrame(rippleFrame.current);
      window.clearTimeout(rippleTimer.current);
      stopMotion();
      window.clearTimeout(hideTimer.current);
      window.clearTimeout(missTimer.current);
      window.clearTimeout(idleTimer.current);
      window.clearTimeout(armTimer.current);
    };
  }, [onStop]);

  const { videoRef, canvasRef } = useSelfInspectionHandCamera((result) => {
    const controller = interaction.current;
    if (!cursor.current || !controller) return;
    const now = performance.now();
    const listener = board.current;
    const root = listener?.root ?? null;
    const hit = gesture(result, now, !!root, (x, y, current, sticky) => {
      // 速く動く間は近くの的を探さない。つまみ始め(sticky なし)は押す的を決めるので、位置を取り直して必ず探す。
      if (sticky === undefined) forgetPlaces();
      return fingerTarget(x, y, current, root, { sticky, nearby: result.capturedAt === undefined || sticky !== false });
    },
      `${route}:${listener?.scope ?? ''}`);
    const m = motion.current;
    if (!hit) {
      if (gesture.keepingMotion() && m.active) {
        // 欠落時もばねは実測目標まで進める。
        if (m.predict && !m.request) {
          m.drawnAt = now;
          m.request = requestAnimationFrame(step);
        }
        m.predict = false;
        m.vx = m.vy = 0;
        window.clearTimeout(missTimer.current);
        // カメラフックは2コマ目以降の連続欠落を間引くため、保持期限で確実に片付ける。
        missTimer.current = window.setTimeout(() => clearLost(performance.now(), true),
          gesture.keepingPinch() ? AGENT_PINCH_MISS_TOLERANCE_MS : RECOVERY_MS);
        return;
      }
      clearLost(now, result.capturedAt !== undefined);
      return;
    }
    window.clearTimeout(missTimer.current);
    missTimer.current = 0;
    window.clearTimeout(idleTimer.current);
    idleTimer.current = window.setTimeout(onStop, 300_000);
    window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => {
      controller.cancel();
      stopMotion();
      if (cursor.current) cursor.current.hidden = true;
      showTarget(null);
    }, 400);

    cursor.current.hidden = false;
    const agent = result.capturedAt !== undefined;
    if (hit.pinchCanceled) controller.cancel();
    if (hit.pinchStart && hit.pinchAt < readyAt.current) hit.pinchStart = false;
    if (hit.pinching && hit.target && !stillVisible(hit.target, root, hit.x, hit.y)) {
      hit.target = null;
      hit.pinchStart = false;
    }
    if (armed.current && hit.target && armed.current.target !== hit.target) disarm();
    let pressedPoint: { x: number; y: number } | undefined;
    if (root || (listener && hit.openBoard)) {
      disarm();
      controller.cancel();
      listener?.onFrame(hit, now);
    } else if (hit.pinchStart && !(listener && hit.pinchFolded)) {
      if ((agent || hit.target) && canPress(hit.target, now)) {
        if (agent) {
          pressedPoint = hit.target ? magneticCursorPosition(hit.x, hit.y, hit.target, true) : undefined;
          controller.press(hit.x, hit.y, hit.target, pressedPoint);
        } else if (hit.target) controller.dispatchImmediateClick(hit.target);
      }
    } else if (agent && hit.pinching) {
      controller.move(hit.x, hit.y);
    } else if (agent && hit.pinchEnd) {
      const released = controller.release(hit.x, hit.y);
      if (released.clicked) flash(released.x, released.y);
    }

    if (!cursor.current) return;
    const state = controller.getState();
    const dragging = state.phase === 'dragging';
    const locked = hit.locked && !!hit.target && !armed.current && !dragging;
    if (!hit.locked || !hit.target) rest.current = null;
    else if (rest.current?.target !== hit.target) rest.current = { target: hit.target, since: now };
    const resting = !!rest.current && now - rest.current.since >= REST_MS;
    const snapped = state.phase === 'pressed'
      ? pressedPoint ?? magneticCursorPosition(state.anchorX, state.anchorY, hit.target, true)
      : hit.frozen && hit.target
        ? magneticCursorPosition(hit.x, hit.y, hit.target, true)
        : !dragging && (agent ? resting : hit.locked || hit.slow)
          ? magneticCursorPosition(hit.x, hit.y, hit.target, hit.locked)
          : hit;
    const point = !agent ? snapped : state.phase === 'pressed' ? { x: state.anchorX, y: state.anchorY } : hit;
    m.pullToX = snapped.x - point.x;
    m.pullToY = snapped.y - point.y;
    const dt = result.capturedAt !== undefined && m.capturedAt !== undefined ? result.capturedAt - m.capturedAt : 0;
    const moving = m.active && !hit.frozen && !hit.locked && (state.phase === 'idle' || dragging);
    const track = moving && !dragging && !hit.target && !hit.pinchProgress && dt >= 16 && dt <= 120 && now - m.at <= 120;
    const vx = track ? (point.x - m.px) / dt : 0;
    const vy = track ? (point.y - m.py) / dt : 0;
    const speed = Math.hypot(vx, vy);
    const prior = Math.hypot(m.vx, m.vy);
    m.predict = prior > 0 && speed >= prior * 0.85 && vx * m.vx + vy * m.vy > 0.95 * speed * prior;
    m.vx = vx;
    m.vy = vy;
    if (agent && (!m.active || m.capturedAt === undefined)) {
      m.x = point.x;
      m.y = point.y;
      m.shownProgress = -1;
      m.springVx = m.springVy = 0;
      m.pullX = m.pullY = m.pullVx = m.pullVy = 0;
    }
    if (!agent && (m.pullX || m.pullY)) {
      // ブラウザ検出へ切り替わった後に、寄せたずれを残さない。
      m.x += m.pullX;
      m.y += m.pullY;
      m.pullX = m.pullY = m.pullVx = m.pullVy = 0;
    }
    if (agent && !m.request) m.drawnAt = now;
    m.capturedAt = result.capturedAt;
    const retarget = moving ? m.px !== point.x || m.py !== point.y
      : !m.active || Math.hypot(point.x - m.px, point.y - m.py) > SNAP_RETARGET_EPSILON;
    if (!agent && retarget) {
      m.easeOut = !moving && m.active && Math.hypot(point.x - m.x, point.y - m.y) > SNAP_EASE_MIN_DISTANCE;
      m.fromX = moving || m.easeOut ? m.x : point.x;
      m.fromY = moving || m.easeOut ? m.y : point.y;
      m.duration = !moving ? (m.easeOut ? SNAP_EASE_MS : 0) : hit.intervalMs;
    }
    if (agent || retarget) {
      m.px = point.x;
      m.py = point.y;
      m.at = now;
    }
    m.progress = hit.pinchProgress;
    m.active = true;
    if (!m.request) m.request = requestAnimationFrame(step);
    cursor.current.toggleAttribute('data-pinching', hit.pinching);
    cursor.current.toggleAttribute('data-dragging', dragging);
    cursor.current.toggleAttribute('data-locked', locked);
    cursor.current.style.borderColor = dragging ? COLOR_DRAG : locked ? COLOR_LOCKED : COLOR_IDLE;
    cursor.current.style.boxShadow = dragging ? '0 0 0 3px rgb(245 158 11 / 35%)'
      : locked ? '0 0 0 5px rgb(34 211 238 / 35%)' : '';
    cursor.current.style.backgroundColor = dragging ? COLOR_DRAG
      : locked ? `rgb(34 211 238 / ${45 + 55 * hit.pinchProgress}%)` : `rgb(56 189 248 / ${25 + 75 * hit.pinchProgress}%)`;
    if (agent) pending.current = { target: dragging ? null : hit.target, locked };
    else showTarget(hit.target, locked);
  }, onStop, deviceId);

  return (
    <>
      <div className="pointer-events-none fixed bottom-8 right-2 z-30 w-[120px] opacity-70 overflow-hidden rounded-md border border-slate-700 bg-black">
        <video ref={videoRef} muted playsInline className="block w-full -scale-x-100" />
        <canvas ref={canvasRef} className="absolute inset-0 h-full w-full -scale-x-100" />
      </div>
      <div
        ref={outline}
        style={{ willChange: 'transform', contain: 'strict' }}
        hidden
        className="pointer-events-none fixed left-0 top-0 z-[9998] rounded-lg border-[3px] border-sky-400"
      />
      <div
        ref={ripple}
        data-finger-ripple=""
        hidden
        className="pointer-events-none fixed left-0 top-0 z-[9999] -ml-3.5 -mt-3.5 size-7 rounded-full border-2 border-sky-400"
      />
      <div
        ref={cursor}
        hidden
        className="pointer-events-none fixed left-0 top-0 z-[9999] -ml-3.5 -mt-3.5 size-7 rounded-full border-[3px] border-sky-400 will-change-transform"
      />
    </>
  );
}
