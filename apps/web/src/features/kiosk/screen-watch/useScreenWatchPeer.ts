import { useEffect, useMemo, useRef, useState } from 'react';

import { getRTCConfiguration } from '../../webrtc/rtcConfiguration';
import { sendSignalingMessage } from '../../webrtc/signalingBus';

const frameRate = 15;
/** A 4K kiosk sends twice the data per frame for no gain on the viewer's screen. */
const maxWidth = 1920;
const maxHeight = 1080;
/** On a thin line send at most 1280x720: a whole-screen change arrives sooner than at full size. */
const thinWidth = 1280;
const thinHeight = 720;
const thinLineBps = 600_000;
const wideLineBps = 1_000_000;
/** Consecutive 2-second samples before switching, so one noisy reading never flips the size. */
const samplesToSwitch = 3;
/** The estimate starts low and ramps up; ignore the first samples so a fast line never starts small. */
const warmUpSamples = 3;

export async function startCapture(): Promise<MediaStream> {
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: { frameRate: { ideal: frameRate, max: frameRate }, width: { max: maxWidth }, height: { max: maxHeight }, displaySurface: 'browser' },
    selfBrowserSurface: 'include', audio: false, preferCurrentTab: true
  } as DisplayMediaStreamOptions);
  for (const track of stream.getVideoTracks()) track.contentHint = 'detail';
  return stream;
}

export const stopStream = (stream: MediaStream) => stream.getTracks().forEach(track => track.stop());
export const formatDelay = (seconds: number | undefined) =>
  seconds !== undefined && Number.isFinite(seconds) && seconds >= 0 ? `${seconds.toFixed(1)}秒` : '—';

type Signal = { description?: RTCSessionDescriptionInit; candidate?: RTCIceCandidateInit };
type PeerEvents = {
  stream: (stream: MediaStream) => void;
  delay: (seconds: number | undefined) => void;
  ended: (failed: boolean) => void;
};

/** One watch, independent from call negotiation. All async completions check disposal. */
export class ScreenWatchPeer {
  readonly pc = new RTCPeerConnection(getRTCConfiguration());
  private closed = false;
  private tracks = new Set<MediaStreamTrack>();
  private candidates: RTCIceCandidateInit[] = [];
  private pending = Promise.resolve();
  private statsTimer?: ReturnType<typeof setInterval>;
  private readingStats = false;
  private sender?: RTCRtpSender;
  private baseScale = 1;
  private thinScale = 1;
  private thinLine = false;
  private thinSamples = 0;
  private wideSamples = 0;
  private lineSamples = 0;

  constructor(private watchId: string, private role: 'viewer' | 'target', private events: PeerEvents) {
    this.pc.onicecandidate = ({ candidate }) => {
      if (candidate && !this.closed) {
        try { this.send({ candidate: candidate.toJSON() }); } catch { this.end(true); }
      }
    };
    this.pc.ontrack = ({ track, streams }) => {
      if (this.closed) { track.stop(); return; }
      const stream = streams[0] ?? new MediaStream([track]);
      this.tracks.add(track);
      stream.getTracks().forEach(item => this.tracks.add(item));
      this.events.stream(stream);
    };
    this.pc.onconnectionstatechange = () => {
      if (!this.closed && this.pc.connectionState === 'failed') this.end(true);
    };
    if (role === 'viewer') this.statsTimer = setInterval(() => { void this.readStats(); }, 2000);
  }

  private send(signal: Signal) {
    if (!sendSignalingMessage({ type: 'watch.signal', payload: { watchId: this.watchId, ...signal } })) {
      throw new Error('Signaling disconnected');
    }
  }

  async offer(stream: MediaStream): Promise<void> {
    stream.getTracks().forEach(track => this.tracks.add(track));
    const track = stream.getVideoTracks()[0];
    if (!track || track.readyState === 'ended') throw new Error('Capture ended');
    track.onended = () => this.end(false);
    const sender = this.pc.addTrack(track, stream);
    const { width = 0, height = 0 } = track.getSettings();
    this.baseScale = Math.max(1, width / maxWidth, height / maxHeight);
    // A capture already at 720p or smaller is never shrunk further.
    this.thinScale = width && height ? Math.max(1, width / thinWidth, height / thinHeight) : this.baseScale * 1.5;
    const parameters = sender.getParameters();
    if (parameters.encodings?.length) {
      for (const encoding of parameters.encodings) {
        encoding.maxFramerate = frameRate;
        encoding.maxBitrate = 1_500_000;
        // Only when the capture ignored the size limit, so the usual case sends no scale at all.
        if (this.baseScale > 1) encoding.scaleResolutionDownBy = this.baseScale;
      }
      parameters.degradationPreference = 'maintain-resolution';
      try {
        await sender.setParameters(parameters);
      } catch (error) {
        if (this.closed) return;
        if (!(error instanceof Error || error instanceof DOMException) || !['NotSupportedError', 'TypeError'].includes(error.name)) throw error;
        // Retry without the optional preference on Chromium versions that reject it.
        delete parameters.degradationPreference;
        await sender.setParameters(parameters);
      }
    }
    if (this.closed) return;
    this.sender = sender;
    this.statsTimer = setInterval(() => { void this.adaptToLine(); }, 2000);
    const offer = await this.pc.createOffer();
    if (this.closed) return;
    await this.pc.setLocalDescription(offer);
    if (!this.closed) this.send({ description: this.pc.localDescription ?? offer });
  }

  signal(payload: Signal): Promise<void> {
    this.pending = this.pending.then(async () => {
      if (this.closed) return;
      if (payload.description) {
        const expected = this.role === 'viewer' ? 'offer' : 'answer';
        if (payload.description.type !== expected) throw new Error('Unexpected watch description');
        await this.pc.setRemoteDescription(payload.description);
        if (this.closed) return;
        for (const candidate of this.candidates.splice(0)) {
          await this.pc.addIceCandidate(candidate);
          if (this.closed) return;
        }
        if (this.role === 'viewer') {
          const answer = await this.pc.createAnswer();
          if (this.closed) return;
          await this.pc.setLocalDescription(answer);
          if (!this.closed) this.send({ description: this.pc.localDescription ?? answer });
        }
      }
      if (payload.candidate && !this.closed) {
        if (this.pc.remoteDescription) await this.pc.addIceCandidate(payload.candidate);
        else this.candidates.push(payload.candidate);
      }
    }).catch(() => { if (!this.closed) this.end(true); });
    return this.pending;
  }

  private async readStats() {
    if (this.closed || this.readingStats) return;
    this.readingStats = true;
    try {
      const stats = await this.pc.getStats();
      if (this.closed) return;
      let selected: string | undefined;
      stats.forEach(stat => { if (stat.type === 'transport') selected = stat.selectedCandidatePairId; });
      let rtt: number | undefined;
      stats.forEach(stat => {
        if (stat.type === 'candidate-pair' && (selected ? stat.id === selected : stat.selected || (stat.nominated && stat.state === 'succeeded'))) {
          rtt = stat.currentRoundTripTime;
        }
      });
      this.events.delay(rtt);
    } catch { /* Stats can be unavailable while negotiation is in progress. */ }
    finally { this.readingStats = false; }
  }

  /** Sender side: drop to about 720p while the line stays thin, and return once it stays wide. */
  private async adaptToLine() {
    if (this.closed || this.readingStats || !this.sender) return;
    this.readingStats = true;
    try {
      const stats = await this.pc.getStats();
      if (this.closed) return;
      let selected: string | undefined;
      stats.forEach(stat => { if (stat.type === 'transport') selected = stat.selectedCandidatePairId; });
      let bps: number | undefined;
      stats.forEach(stat => {
        if (stat.type === 'candidate-pair' && (selected ? stat.id === selected : stat.selected || (stat.nominated && stat.state === 'succeeded'))) {
          bps = stat.availableOutgoingBitrate;
        }
      });
      if (bps === undefined || !Number.isFinite(bps)) {
        // A gap breaks the run: only consecutive readings may switch the size.
        this.thinSamples = 0;
        this.wideSamples = 0;
        return;
      }
      if (++this.lineSamples <= warmUpSamples) return;
      this.thinSamples = bps < thinLineBps ? this.thinSamples + 1 : 0;
      this.wideSamples = bps > wideLineBps ? this.wideSamples + 1 : 0;
      const next = this.thinLine ? this.wideSamples < samplesToSwitch : this.thinSamples >= samplesToSwitch;
      if (next === this.thinLine || this.thinScale === this.baseScale) return;
      const parameters = this.sender.getParameters();
      if (!parameters.encodings?.length) return;
      for (const encoding of parameters.encodings) {
        encoding.scaleResolutionDownBy = next ? this.thinScale : this.baseScale;
      }
      await this.sender.setParameters(parameters);
      if (this.closed) return;
      this.thinLine = next;
      this.thinSamples = 0;
      this.wideSamples = 0;
    } catch { /* Stats and parameters can be unavailable while negotiation is in progress. */ }
    finally { this.readingStats = false; }
  }

  private end(failed: boolean) {
    if (this.closed) return;
    sendSignalingMessage({ type: 'watch.stop', payload: { watchId: this.watchId } });
    this.close();
    this.events.ended(failed);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.statsTimer);
    this.pc.onicecandidate = null;
    this.pc.onconnectionstatechange = null;
    this.pc.ontrack = null;
    this.pc.close();
    for (const track of this.tracks) { track.onended = null; track.stop(); }
    this.tracks.clear();
    this.candidates = [];
  }
}

export function useScreenWatchPeer(onEnded: (failed: boolean) => void) {
  const endedRef = useRef(onEnded);
  endedRef.current = onEnded;
  const peer = useRef<ScreenWatchPeer | null>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [delay, setDelay] = useState<number>();
  const controls = useMemo(() => ({
    start(watchId: string, role: 'viewer' | 'target') {
      peer.current?.close();
      setStream(null); setDelay(undefined);
      const next = new ScreenWatchPeer(watchId, role, {
        stream: setStream, delay: setDelay, ended: failed => endedRef.current(failed)
      });
      peer.current = next;
      return next;
    },
    signal(payload: { [key: string]: unknown }) { void peer.current?.signal(payload as Signal); },
    close() {
      peer.current?.close(); peer.current = null;
      setStream(null); setDelay(undefined);
    }
  }), []);
  useEffect(() => () => { peer.current?.close(); peer.current = null; }, []);
  return { controls, stream, delay: formatDelay(delay) };
}
