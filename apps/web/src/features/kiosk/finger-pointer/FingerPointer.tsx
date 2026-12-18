import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';

import { clamp } from '../../../lib/number-utils';
import { createSelfInspectionFingerGesture } from '../../part-measurement/selfInspectionFingerGesture';
import { useSelfInspectionHandCamera } from '../../part-measurement/useSelfInspectionHandCamera';

import { fingerTarget, isDangerous, stillVisible } from './fingerTarget';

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

function dispatchClick(target: HTMLElement) {
  const rect = target.getBoundingClientRect();
  const mouse = {
    bubbles: true, cancelable: true, button: 0,
    clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2
  };
  const pointer = { ...mouse, pointerId: 1, pointerType: 'mouse', isPrimary: true };
  const Pointer = window.PointerEvent ?? MouseEvent;
  const pointerDown = target.dispatchEvent(new Pointer('pointerdown', { ...pointer, buttons: 1 }));
  const mouseDown = target.dispatchEvent(new MouseEvent('mousedown', { ...mouse, buttons: 1 }));
  if (pointerDown && mouseDown && (target.tabIndex >= 0 || target.hasAttribute('tabindex') || target.isContentEditable)) {
    target.focus({ preventScroll: true });
  }
  target.dispatchEvent(new Pointer('pointerup', pointer));
  target.dispatchEvent(new MouseEvent('mouseup', mouse));
  target.dispatchEvent(new MouseEvent('click', mouse));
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
  const hideTimer = useRef(0);
  const idleTimer = useRef(0);
  const armTimer = useRef(0);
  const armed = useRef<{ target: HTMLElement; at: number } | null>(null);
  const readyAt = useRef(0);

  function disarm() {
    armed.current = null;
    window.clearTimeout(armTimer.current);
    if (outline.current) outline.current.style.borderColor = '#38bdf8';
  }

  useLayoutEffect(() => {
    readyAt.current = performance.now() + 300;
    disarm();
    if (outline.current) outline.current.hidden = true;
  }, [route]);

  function showTarget(target: HTMLElement | null) {
    const box = outline.current!;
    box.hidden = !target;
    if (!target) return;
    const rect = target.getBoundingClientRect();
    box.style.transform = `translate(${rect.left - 4}px, ${rect.top - 4}px)`;
    box.style.width = `${rect.width + 8}px`;
    box.style.height = `${rect.height + 8}px`;
    box.style.borderColor = armed.current?.target === target ? '#ef4444' : '#38bdf8';
  }

  function click(target: HTMLElement, now: number) {
    if (isDangerous(target) && (armed.current?.target !== target || now - armed.current.at >= 3000)) {
      disarm();
      armed.current = { target, at: now };
      armTimer.current = window.setTimeout(disarm, 3000);
      return;
    }
    disarm();
    dispatchClick(target);
  }

  // 判定と枠は One Euro / pinchOrigin の座標のまま、印だけを動かす。
  // Pi4 では検出1回に約150ms かかるので、検出の合間は直近の速度のまま先へ進め(最大で1間隔・60px)、
  // 30ms のならしで新しい検出につなぐ。一定の速さの指では印も一定の速さで動く。止まった指での行き過ぎは 60px 以内。
  const motion = useRef({ active: false, snap: true, pinching: false, shownPinch: false, at: 0, dt: 0, px: 0, py: 0, vx: 0, vy: 0, x: 0, y: 0 });
  useLayoutEffect(() => {
    idleTimer.current = window.setTimeout(onStop, 300_000);
    const m = motion.current;
    let last = performance.now();
    let request = requestAnimationFrame(function step() {
      const now = performance.now();
      if (m.active && cursor.current) {
        const ahead = clamp(now - m.at, 0, m.dt);
        let lx = m.vx * ahead;
        let ly = m.vy * ahead;
        const length = Math.hypot(lx, ly);
        if (length > 60) { lx *= 60 / length; ly *= 60 / length; }
        const tx = clamp(m.px + lx, 0, window.innerWidth);
        const ty = clamp(m.py + ly, 0, window.innerHeight);
        const a = m.snap ? 1 : 1 - Math.exp(-(now - last) / 30);
        m.snap = false;
        const x = m.x + (tx - m.x) * a;
        const y = m.y + (ty - m.y) * a;
        if (Math.abs(x - m.x) + Math.abs(y - m.y) > 0.05 || a === 1 || m.shownPinch !== m.pinching) {
          m.shownPinch = m.pinching;
          m.x = x;
          m.y = y;
          cursor.current.style.transform = `translate(${x}px, ${y}px) scale(${m.pinching ? 0.7 : 1})`;
        }
      }
      last = now;
      request = requestAnimationFrame(step);
    });
    return () => {
      cancelAnimationFrame(request);
      window.clearTimeout(hideTimer.current);
      window.clearTimeout(idleTimer.current);
      window.clearTimeout(armTimer.current);
    };
  }, [onStop]);

  const { videoRef, canvasRef } = useSelfInspectionHandCamera((result) => {
    if (!cursor.current) return;
    const now = performance.now();
    const listener = board.current;
    const root = listener?.root ?? null;
    const hit = gesture(result, now, !!root, (x, y, current) => fingerTarget(x, y, current, root),
      `${route}:${listener?.scope ?? ''}`);
    if (!hit) {
      motion.current.active = false;
      disarm();
      listener?.onFrame(null, now);
      showTarget(null);
      return;
    }
    window.clearTimeout(idleTimer.current);
    idleTimer.current = window.setTimeout(onStop, 300_000);
    window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => {
      motion.current.active = false;
      if (cursor.current) cursor.current.hidden = true;
      showTarget(null);
    }, 400);

    cursor.current.hidden = false;
    const m = motion.current;
    const dt = now - m.at;
    // 初回・手の再捕捉・つまみ中は先読みせず、判定位置にすぐ合わせる。
    // つまみを離した直後は、つまみ始めの固定位置との差を速さと見なさない。
    const follow = m.active && !m.pinching && !hit.pinching && dt > 0 && dt <= 300;
    m.vx = follow ? (hit.x - m.px) / dt : 0;
    m.vy = follow ? (hit.y - m.py) / dt : 0;
    m.dt = follow ? dt : 0;
    m.snap = !follow;
    m.px = hit.x;
    m.py = hit.y;
    m.at = now;
    m.pinching = hit.pinching;
    m.active = true;
    if (hit.pinching) cursor.current.dataset.pinching = '';
    else delete cursor.current.dataset.pinching;
    cursor.current.style.backgroundColor = hit.pinching ? '#38bdf8' : 'rgb(56 189 248 / 25%)';

    if (hit.pinchStart && hit.pinchAt < readyAt.current) hit.pinchStart = false;
    if (hit.pinching && hit.target && !stillVisible(hit.target, root, hit.x, hit.y)) hit.target = null;
    if (armed.current && hit.target && armed.current.target !== hit.target) disarm();
    if (root || (listener && hit.openBoard)) {
      disarm();
      listener?.onFrame(hit, now);
    } else if (hit.pinchStart && hit.target && !(listener && hit.pinchFolded)) {
      click(hit.target, now);
    }
    showTarget(hit.target);
  }, onStop, deviceId);

  return (
    <>
      <div className="pointer-events-none fixed bottom-8 right-2 z-30 w-[120px] opacity-70 overflow-hidden rounded-md border border-slate-700 bg-black">
        <video ref={videoRef} muted playsInline className="block w-full -scale-x-100" />
        <canvas ref={canvasRef} className="absolute inset-0 h-full w-full -scale-x-100" />
      </div>
      <div
        ref={outline}
        hidden
        className="pointer-events-none fixed left-0 top-0 z-[9998] rounded-lg border-[3px] border-sky-400"
      />
      <div
        ref={cursor}
        hidden
        className="pointer-events-none fixed left-0 top-0 z-[9999] -ml-3.5 -mt-3.5 size-7 rounded-full border-[3px] border-sky-400 will-change-transform"
      />
    </>
  );
}
