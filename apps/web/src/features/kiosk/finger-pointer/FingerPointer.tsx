import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';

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

  // 判定と枠は One Euro / pinchOrigin の座標のまま、印だけを検出間隔に合わせて動かす。
  const motion = useRef({
    at: -Infinity, duration: 0, pending: false, pinching: false,
    x: 0, y: 0, fromX: 0, fromY: 0, toX: 0, toY: 0, lastX: 0, lastY: 0
  });
  useLayoutEffect(() => {
    idleTimer.current = window.setTimeout(onStop, 300_000);
    const m = motion.current;
    let request = requestAnimationFrame(function step() {
      if (m.pending && cursor.current) {
        const t = m.duration ? Math.min(1, (performance.now() - m.at) / m.duration) : 1;
        m.x = m.fromX + (m.toX - m.fromX) * t;
        m.y = m.fromY + (m.toY - m.fromY) * t;
        cursor.current.style.transform = `translate(${m.x}px, ${m.y}px) scale(${m.pinching ? 0.7 : 1})`;
        m.pending = t < 1;
      }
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
      motion.current.at = -Infinity;
      motion.current.pending = false;
      disarm();
      listener?.onFrame(null, now);
      showTarget(null);
      return;
    }
    window.clearTimeout(idleTimer.current);
    idleTimer.current = window.setTimeout(onStop, 300_000);
    window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => {
      motion.current.at = -Infinity;
      motion.current.pending = false;
      if (cursor.current) cursor.current.hidden = true;
      showTarget(null);
    }, 400);

    cursor.current.hidden = false;
    const m = motion.current;
    const dt = now - m.at;
    // 初回・手の再捕捉・つまみ中は直ちに判定位置に合わせる。
    m.duration = !hit.pinching && dt > 0 && dt <= 300 ? dt : 0;
    const dx = hit.x - m.lastX;
    const dy = hit.y - m.lastY;
    // 速度 × 検出間隔の 1/3。急停止時の戻りは 6px 以内に抑える。
    const lead = m.duration && !m.pinching ? Math.min(1 / 3, 6 / Math.hypot(dx, dy)) : 0;
    m.fromX = m.duration ? m.x : hit.x;
    m.fromY = m.duration ? m.y : hit.y;
    m.toX = Math.max(0, Math.min(window.innerWidth, hit.x + dx * lead));
    m.toY = Math.max(0, Math.min(window.innerHeight, hit.y + dy * lead));
    m.lastX = hit.x;
    m.lastY = hit.y;
    m.at = now;
    m.pinching = hit.pinching;
    m.pending = true;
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
