import { useEffect, useRef, useState } from 'react';
import { Icon } from './Icon';
import { Modal, Note } from './kit';
import { scanPicture, toGray } from '../lib/barcode';

/**
 * Reads the tag's barcode with the phone (or laptop) camera. Uses the browser's own barcode reader where there is
 * one (Chrome on Android), and our own Code 128 reader everywhere else – iPhone Safari, Firefox, Chrome on Windows.
 * Barcode guns and RFID readers do not need this – they type into the scan box.
 */
export function CameraScan({ onCode, onClose }: { onCode: (code: string) => void; onClose: () => void }) {
  const vid = useRef<HTMLVideoElement>(null);
  const [err, setErr] = useState('');
  const [ready, setReady] = useState(false);
  const [zoom, setZoom] = useState<{ min: number; max: number; value: number } | null>(null);
  const [torch, setTorch] = useState<boolean | null>(null);
  const track = useRef<MediaStreamTrack | null>(null);
  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer = 0;
    let stopped = false;
    const reads = new Map<string, number[]>();
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true } as any) as CanvasRenderingContext2D | null;
    const found = (code: string) => { stopped = true; try { navigator.vibrate?.(60); } catch { /* ignore */ } onCode(code); };
    (async () => {
      if (!window.isSecureContext) { setErr('The camera works only on the secure https:// address of the billing software.'); return; }
      let det: any = null;
      const BD = (window as any).BarcodeDetector;
      try { if (BD && ((await BD.getSupportedFormats?.()) || []).includes('code_128')) det = new BD({ formats: ['code_128'] }); } catch { det = null; }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false,
        });
        if (stopped || !vid.current) return;
        const t = stream.getVideoTracks()[0];
        track.current = t;
        const caps: any = (t as any).getCapabilities?.() || {};
        try { if (caps.focusMode?.includes?.('continuous')) await t.applyConstraints({ advanced: [{ focusMode: 'continuous' } as any] }); } catch { /* not all phones */ }
        if (caps.zoom && caps.zoom.max > caps.zoom.min) {
          const value = Math.min(caps.zoom.max, Math.max(caps.zoom.min, 2));
          try { await t.applyConstraints({ advanced: [{ zoom: value } as any] }); } catch { /* ignore */ }
          setZoom({ min: caps.zoom.min, max: caps.zoom.max, value });
        }
        if (caps.torch) setTorch(false);
        vid.current.srcObject = stream;
        await vid.current.play();
        setReady(true);
        const tick = async () => {
          const v = vid.current;
          if (stopped || !v) return;
          try {
            if (det) {
              const r = await det.detect(v);
              if (r?.[0]?.rawValue) return found(String(r[0].rawValue));
            }
            const vw = v.videoWidth, vh = v.videoHeight;
            if (ctx && vw && vh) {
              // the middle band of the picture, where the frame is drawn, at full camera resolution
              const bw = Math.round(vw * 0.92), bh = Math.round(vh * 0.5);
              canvas.width = bw; canvas.height = bh;
              ctx.drawImage(v, (vw - bw) / 2, (vh - bh) / 2, bw, bh, 0, 0, bw, bh);
              const img = ctx.getImageData(0, 0, bw, bh);
              const now = Date.now();
              for (const code of scanPicture(toGray(img.data, bw, bh), bw, bh, 32)) {
                const times = (reads.get(code) || []).filter((x) => now - x < 2000);
                times.push(now);
                reads.set(code, times);
                if (times.length >= 2) return found(code);
              }
            }
          } catch { /* keep trying */ }
          if (!stopped) timer = window.setTimeout(tick, 90);
        };
        tick();
      } catch (e: any) {
        setErr(e?.name === 'NotAllowedError' ? 'Camera permission is blocked. Allow the camera for this site in the browser settings.' : 'Could not start the camera.');
      }
    })();
    return () => { stopped = true; clearTimeout(timer); stream?.getTracks().forEach((t) => t.stop()); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const setZoomTo = async (value: number) => {
    if (!zoom || !track.current) return;
    const z = Math.min(zoom.max, Math.max(zoom.min, value));
    try { await track.current.applyConstraints({ advanced: [{ zoom: z } as any] }); setZoom({ ...zoom, value: z }); } catch { /* ignore */ }
  };
  const toggleTorch = async () => {
    if (torch == null || !track.current) return;
    try { await track.current.applyConstraints({ advanced: [{ torch: !torch } as any] }); setTorch(!torch); } catch { /* ignore */ }
  };
  return (
    <Modal title="Scan the tag" onClose={onClose} footer={<button className="btn" onClick={onClose}>Close</button>}>
      <div className="scan-cam">
        <video ref={vid} playsInline muted />
        {ready && <><span className="scan-frame" /><span className="scan-line" /></>}
        {!ready && !err && <span className="scan-wait">Starting camera…</span>}
      </div>
      {ready && (zoom || torch != null) && (
        <div className="cam-tools">
          {zoom && [1, 2, 3].filter((z) => z <= zoom.max + 0.01 && z >= zoom.min - 0.01).map((z) => (
            <button key={z} type="button" className={`btn sm ${Math.abs(zoom.value - z) < 0.05 ? 'on' : ''}`} onClick={() => setZoomTo(z)}>{z}×</button>))}
          {torch != null && <button type="button" className={`btn sm ${torch ? 'on' : ''}`} onClick={toggleTorch}>Light</button>}
        </div>
      )}
      {err ? <Note kind="w">{err}</Note> : <p className="small muted" style={{ margin: '10px 0 0' }}>Hold the phone about 10 cm from the tag with the barcode across the frame. It reads by itself. If the barcode looks small, use 2× or 3×.</p>}
    </Modal>
  );
}

/**
 * Scan box: a barcode gun or RFID reader types the code and presses Enter; people can type a tag number;
 * the camera button reads the barcode with the phone. Focus stays in the box for the next scan.
 */
export function ScanBox({ onCode, busy, placeholder, autoFocus = true }: { onCode: (code: string) => void | Promise<void>; busy?: boolean; placeholder?: string; autoFocus?: boolean }) {
  const [v, setV] = useState('');
  const [cam, setCam] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  const hasCamera = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
  // On phones a focused box pops up the keyboard, so only desktops (scanner guns) keep the cursor in it.
  const desk = typeof window !== 'undefined' && !window.matchMedia?.('(pointer: coarse)').matches;
  async function run(code: string, fromCamera = false) {
    const c = code.trim();
    if (!c) return;
    setV('');
    await onCode(c);
    if (!fromCamera || desk) ref.current?.focus();
  }
  return (
    <div className="scanbox">
      <Icon name="scan" />
      <input ref={ref} className="in" value={v} onChange={(e) => setV(e.target.value)} autoFocus={autoFocus && desk}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); run(v); } }}
        placeholder={placeholder || 'Scan tag / RFID, or type the tag number'} aria-label="Scan tag"
        autoComplete="off" autoCorrect="off" autoCapitalize="characters" spellCheck={false} disabled={busy} />
      <button className="btn" onClick={() => run(v)} disabled={busy || !v.trim()}>Find</button>
      {hasCamera && <button className="btn gold" onClick={() => setCam(true)}><Icon name="camera" />Camera</button>}
      {cam && <CameraScan onCode={(c) => { setCam(false); run(c, true); }} onClose={() => setCam(false)} />}
    </div>
  );
}
