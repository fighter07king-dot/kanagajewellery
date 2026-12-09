import { useEffect, useRef } from 'react';

export type PadApi = { has: () => boolean; clear: () => void; data: () => string };

/** Finger / stylus / mouse signature pad. */
export function SignaturePad({ padRef }: { padRef: React.MutableRefObject<PadApi | null> }) {
  const cv = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = cv.current!; const ratio = window.devicePixelRatio || 1; const rect = c.getBoundingClientRect();
    c.width = Math.max(300, rect.width) * ratio; c.height = 170 * ratio;
    const ctx = c.getContext('2d')!; ctx.scale(ratio, ratio); ctx.lineWidth = 2.2; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#111'; ctx.fillStyle = '#111';
    let drawing = false, has = false, last: [number, number] = [0, 0];
    const down = (e: PointerEvent) => { drawing = true; has = true; c.setPointerCapture(e.pointerId); last = [e.offsetX, e.offsetY]; ctx.beginPath(); ctx.arc(last[0], last[1], 1, 0, 7); ctx.fill(); };
    const move = (e: PointerEvent) => { if (!drawing) return; ctx.beginPath(); ctx.moveTo(last[0], last[1]); ctx.lineTo(e.offsetX, e.offsetY); ctx.stroke(); last = [e.offsetX, e.offsetY]; };
    const up = () => { drawing = false; };
    c.addEventListener('pointerdown', down); c.addEventListener('pointermove', move); c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
    padRef.current = {
      has: () => has,
      clear: () => { ctx.clearRect(0, 0, c.width, c.height); has = false; },
      data: () => {
        const o = document.createElement('canvas'); o.width = 480; o.height = Math.round(480 * c.height / c.width);
        const x = o.getContext('2d')!; x.fillStyle = '#fff'; x.fillRect(0, 0, o.width, o.height); x.drawImage(c, 0, 0, o.width, o.height);
        return o.toDataURL('image/jpeg', 0.75);
      },
    };
    return () => { c.removeEventListener('pointerdown', down); c.removeEventListener('pointermove', move); c.removeEventListener('pointerup', up); c.removeEventListener('pointercancel', up); };
  }, [padRef]);
  return <div className="sig-box"><canvas ref={cv} /><div className="line" /><div className="hint">Seller signs here with finger, stylus or mouse</div></div>;
}
