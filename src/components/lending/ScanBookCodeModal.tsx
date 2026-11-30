'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Camera, CheckCircle2, ImagePlus, MapPin, ScanBarcode, X } from 'lucide-react';
import { Modal } from '@/components/Modal';
import { Spinner } from '@/components/lending/ui';
import { acceptBookCode, detectBookCode, drawFrameRead, FRAME_PLAN, getDetector, GUIDE, type Detector } from '@/lib/fastBarcode';
import { decodeGray, decodePhoto, rgbaToGray, type GrayImage } from '@/lib/barcodeDecode';
import { codeMatchesBook, type CatalogBook } from '@/lib/lending';

interface ScanBookCodeModalProps {
  open: boolean;
  book: CatalogBook | null;
  // Where the book stands ("Regál A → Police 2"), shown while scanning.
  location: string | null;
  onShowMap?: () => void;
  onClose: () => void;
  // Called with the code of the right book; resolves true once it is borrowed.
  onCode: (code: string) => Promise<boolean>;
}

// A wrong code is pointed out this long before the same one counts again.
const WRONG_CODE_MS = 2500;
const FRAME_GAP_MS = 90;

function canvasGray(canvas: HTMLCanvasElement): GrayImage | null {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx || !canvas.width || !canvas.height) return null;
  return rgbaToGray(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height);
}

async function codeFromPhoto(file: File): Promise<string | null> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = url;
    });
    const scale = Math.min(1, 2000 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height);
    const gray = canvasGray(canvas);
    return gray ? acceptBookCode(decodePhoto(gray)) : null;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Borrowing proves the reader holds the book: they scan the barcode on its
// back cover, and only the code of that very book (its edition) counts.
export function ScanBookCodeModal({ open, book, location, onShowMap, onClose, onCode }: ScanBookCodeModalProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [cameraError, setCameraError] = useState('');
  const [problem, setProblem] = useState('');
  const [working, setWorking] = useState(false);
  const [done, setDone] = useState(false);
  // The loop reads the latest book and handler without restarting the camera.
  const bookRef = useRef(book);
  const onCodeRef = useRef(onCode);
  const busyRef = useRef(false);
  const wrongRef = useRef<{ code: string; until: number } | null>(null);
  useEffect(() => {
    bookRef.current = book;
    onCodeRef.current = onCode;
  });

  // What to do with a code read off the camera or a photo.
  const handleCode = async (code: string) => {
    const current = bookRef.current;
    if (!current || busyRef.current) return;
    if (!codeMatchesBook(current, code)) {
      const wrong = wrongRef.current;
      if (wrong && wrong.code === code && wrong.until > Date.now()) return;
      wrongRef.current = { code, until: Date.now() + WRONG_CODE_MS };
      setProblem(`Tohle je jiná kniha (kód ${code}). Naskenuj čárový kód knihy „${current.title}“.`);
      return;
    }
    busyRef.current = true;
    setProblem('');
    setWorking(true);
    const ok = await onCodeRef.current(code).catch(() => false);
    setWorking(false);
    if (ok) {
      setDone(true);
      return;
    }
    busyRef.current = false;
  };
  const handleCodeRef = useRef(handleCode);
  useEffect(() => {
    handleCodeRef.current = handleCode;
  });

  useEffect(() => {
    if (!open) return;
    setCameraError('');
    setProblem('');
    setWorking(false);
    setDone(false);
    busyRef.current = false;
    wrongRef.current = null;

    let cancelled = false;
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let detector: Detector | null = null;
    let frame = 0;
    const crop = document.createElement('canvas');
    getDetector(process.env.NEXT_PUBLIC_BASE_PATH || '')
      .then((d) => {
        detector = d;
      })
      .catch(() => null);

    const readFrame = async (): Promise<string | null> => {
      const video = videoRef.current;
      const box = boxRef.current;
      if (!video?.videoWidth || !box?.clientWidth) return null;
      const read = detector ? FRAME_PLAN[frame++ % FRAME_PLAN.length] : FRAME_PLAN[0];
      if (!drawFrameRead(crop, video, read, video.videoWidth, video.videoHeight, box.clientWidth, box.clientHeight)) return null;
      if (detector) return detectBookCode(detector, crop);
      const gray = canvasGray(crop);
      return gray ? acceptBookCode(decodeGray(gray)) : null;
    };

    const loop = async () => {
      if (cancelled) return;
      if (!busyRef.current) {
        const code = await readFrame().catch(() => null);
        if (cancelled) return;
        if (code) await handleCodeRef.current(code);
      }
      // A slower JavaScript decoder without the native one: give the page air.
      timer = setTimeout(loop, detector ? FRAME_GAP_MS : 220);
    };

    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('no camera');
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } },
            audio: false,
          });
        } catch (err) {
          if ((err as { name?: string })?.name === 'NotAllowedError') throw err;
          stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        }
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          await video.play().catch(() => null);
        }
        loop();
      } catch (err) {
        if (cancelled) return;
        setCameraError(
          (err as { name?: string })?.name === 'NotAllowedError'
            ? 'Přístup ke kameře je zakázaný. Povol ho, nebo kód vyfoť.'
            : 'Kamera tu nejde spustit. Kód můžeš vyfotit.'
        );
      }
    })();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [open]);

  const onPhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setProblem('');
    const code = await codeFromPhoto(file);
    if (code) await handleCode(code);
    else setProblem('Na fotce se kód nepodařilo přečíst. Vyfoť ho zblízka a ostře, celý v záběru.');
  };

  return (
    <Modal open={open} onClose={onClose} label="Půjčit naskenováním kódu">
      <div className="flex flex-col gap-4 p-5 pt-2 sm:pt-5">
        <div className="flex items-start gap-3">
          <div className="p-2.5 bg-indigo-600/15 border border-indigo-500/25 rounded-xl text-indigo-300 shrink-0">
            <ScanBarcode size={20} />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-lg font-bold text-slate-50 leading-tight">Naskenuj kód knihy</h2>
            <p className="text-xs text-slate-400 line-clamp-2">{book?.title}</p>
          </div>
          <button aria-label="Zavřít" onClick={onClose} className="p-2 text-slate-400 hover:text-slate-50 rounded-full hover:bg-slate-800">
            <X size={18} />
          </button>
        </div>

        {location && (
          <div className="flex items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-100">
            <MapPin size={14} className="shrink-0 text-amber-300" />
            <span className="min-w-0 flex-1">
              Najdeš ji: <strong className="font-semibold">{location}</strong>
            </span>
            {onShowMap && (
              <button onClick={onShowMap} className="shrink-0 font-medium text-amber-200 underline underline-offset-2 hover:text-amber-50">
                Mapa
              </button>
            )}
          </div>
        )}

        <div ref={boxRef} className="theme-keep-dark relative aspect-[4/3] overflow-hidden rounded-2xl bg-black">
          {done ? (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-emerald-950/80 text-emerald-200 animate-fadeIn">
              <CheckCircle2 size={40} />
              <p className="text-sm font-semibold">Půjčeno</p>
            </div>
          ) : cameraError ? (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-6 text-center text-slate-300">
              <Camera size={28} className="text-slate-500" />
              <p className="text-xs">{cameraError}</p>
            </div>
          ) : (
            <>
              <video ref={videoRef} muted playsInline className="absolute inset-0 h-full w-full object-cover" />
              <div
                aria-hidden
                className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-xl border-2 border-white/80 shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]"
                style={{ width: `${GUIDE.width * 100}%`, height: `${GUIDE.height * 100}%` }}
              />
              <p className="absolute inset-x-0 bottom-3 text-center text-xs font-medium text-white drop-shadow">
                {working ? 'Půjčuji…' : 'Namiř čárový kód ze zadní strany knihy do rámečku'}
              </p>
            </>
          )}
          {working && (
            <div className="absolute inset-0 flex items-center justify-center bg-black/40">
              <Spinner size={28} />
            </div>
          )}
        </div>

        {problem && (
          <p role="alert" className="rounded-xl border border-red-500/30 bg-red-950/40 px-3 py-2 text-xs text-red-200 animate-rise">
            {problem}
          </p>
        )}

        {!done && (
          <label className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2.5 text-xs font-medium text-slate-200 hover:bg-slate-800">
            <ImagePlus size={15} /> Vyfotit kód
            <input type="file" accept="image/*" capture="environment" onChange={onPhoto} className="hidden" />
          </label>
        )}
      </div>
    </Modal>
  );
}
