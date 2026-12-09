import { useEffect, useRef, useState } from 'react';
import { Icon } from './Icon';

/** Shrinks any image to at most `max` px on the long side and returns a JPEG data URL. */
async function toJpeg(src: CanvasImageSource & { width?: number; height?: number; videoWidth?: number; videoHeight?: number }, max = 900, mirror = false) {
  const w0 = (src as HTMLVideoElement).videoWidth || (src as HTMLImageElement).naturalWidth || Number(src.width);
  const h0 = (src as HTMLVideoElement).videoHeight || (src as HTMLImageElement).naturalHeight || Number(src.height);
  const k = Math.min(1, max / Math.max(w0, h0));
  const c = document.createElement('canvas');
  c.width = Math.round(w0 * k); c.height = Math.round(h0 * k);
  const x = c.getContext('2d')!;
  if (mirror) { x.translate(c.width, 0); x.scale(-1, 1); }
  x.drawImage(src, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.82);
}

function fileToJpeg(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!/^image\//.test(file.type)) { reject(new Error('Choose a photo')); return; }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = async () => { try { resolve(await toJpeg(img)); } catch (e) { reject(e); } finally { URL.revokeObjectURL(url); } };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('This photo could not be read')); };
    img.src = url;
  });
}

const liveCameraPossible = () => typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && window.isSecureContext;

/**
 * Takes a photo with the device camera.
 * - Live preview with the computer's webcam / tablet camera when the browser allows it (HTTPS or the server PC itself).
 * - Otherwise (and always as a fallback) opens the phone/tablet camera app through a file input.
 */
export function PhotoCapture({ label, hint, value, onChange, facing = 'user', guide = 'face', required, allowUpload = true, prompt }: {
  label: string; hint?: string; value: string | null; onChange: (dataUrl: string | null) => void;
  facing?: 'user' | 'environment'; guide?: 'face' | 'card'; required?: boolean;
  /** false = live camera only (attendance selfie); phones without a live preview open the camera app. */
  allowUpload?: boolean; prompt?: string;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const [live, setLive] = useState(false);
  const [err, setErr] = useState('');
  const [flash, setFlash] = useState(false);

  const [ready, setReady] = useState(false);
  const stop = () => { stream.current?.getTracks().forEach((t) => t.stop()); stream.current = null; setLive(false); setReady(false); };
  useEffect(() => stop, []);
  // Attach the stream once the <video> element is on screen (it only exists while `live`).
  useEffect(() => {
    const v = video.current;
    if (!live || !v || !stream.current) return;
    v.srcObject = stream.current;
    const ok = () => setReady(v.videoWidth > 0);
    v.addEventListener('loadedmetadata', ok);
    v.play().catch(() => {});
    return () => v.removeEventListener('loadedmetadata', ok);
  }, [live]);

  async function start() {
    setErr('');
    if (!liveCameraPossible()) { file.current?.click(); return; }
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 960 } }, audio: false });
      stream.current = s; setLive(true);
    } catch (e: any) {
      setErr(e?.name === 'NotAllowedError' ? `Camera permission was refused. Allow the camera in the browser${allowUpload ? ', or use “Upload photo”' : ''}.` : allowUpload ? 'No camera found. Use “Upload photo”.' : 'No camera found on this device.');
      stop();
    }
  }

  async function snap() {
    if (!video.current || !video.current.videoWidth) { setErr('The camera is still starting. Wait a moment and press Capture again.'); return; }
    setErr('');
    setFlash(true); setTimeout(() => setFlash(false), 350);
    onChange(await toJpeg(video.current, 900, facing === 'user'));
    stop();
  }

  async function picked(f?: File) {
    if (!f) return;
    try { onChange(await fileToJpeg(f)); setErr(''); } catch (e: any) { setErr(e.message); }
  }

  return (
    <div className={`cam ${value ? 'has' : ''} g-${guide}`}>
      <div className="cam-h"><b>{label}{required && ' *'}</b>{hint && <span>{hint}</span>}</div>
      <div className={`cam-box ${flash ? 'flash' : ''}`}>
        {live ? (
          <>
            <video ref={video} playsInline muted className={facing === 'user' ? 'mirror' : ''} />
            <div className={`cam-guide ${guide}`} aria-hidden="true" />
            <div className="cam-scan" aria-hidden="true" />
          </>
        ) : value ? (
          <img src={value} alt={label} />
        ) : (
          <button type="button" className="cam-empty" onClick={start}>
            <Icon name={guide === 'card' ? 'idcard' : 'camera'} />
            <span>{prompt ?? (guide === 'card' ? 'Photograph the ID card' : 'Take seller’s photo')}</span>
          </button>
        )}
        {value && !live && <span className="cam-ok"><Icon name="check" />Captured</span>}
      </div>
      <div className="cam-act">
        {live ? (
          <>
            <button type="button" className="btn gold" onClick={snap} disabled={!ready}><Icon name="camera" />{ready ? 'Capture' : 'Starting camera…'}</button>
            <button type="button" className="btn" onClick={stop}>Cancel</button>
          </>
        ) : (
          <>
            <button type="button" className={`btn ${value ? '' : 'pri'}`} onClick={start}><Icon name="camera" />{value ? 'Retake' : 'Open camera'}</button>
            {allowUpload && <button type="button" className="btn" onClick={() => file.current?.click()}><Icon name="dl" />Upload photo</button>}
            {value && !required && <button type="button" className="btn bad" onClick={() => onChange(null)}>Remove</button>}
          </>
        )}
      </div>
      {err && <div className="cam-err" role="alert"><Icon name="warn" />{err}</div>}
      <input ref={file} type="file" accept="image/*" capture={facing} hidden data-upload={allowUpload ? '1' : '0'} onChange={(e) => { picked(e.target.files?.[0]); e.target.value = ''; }} />
    </div>
  );
}
