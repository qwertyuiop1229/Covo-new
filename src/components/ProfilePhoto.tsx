import { Download, X } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { AttachmentZoomImage, closePhotoViewer, dismissPhotoBackdrop } from './AttachmentZoomImage';

type Photo = { source: string; origin: DOMRect; width: number; height: number };

function ProfilePhotoViewer({ photo, label, onClose }: { photo: Photo; label: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [failed, setFailed] = useState(false);
  const extension = /^data:image\/(png|jpeg|webp|gif|avif);base64,/i.exec(photo.source)?.[1]?.toLowerCase();

  useLayoutEffect(() => {
    const viewer = dialog.current;
    if (!viewer) return;
    viewer.showModal();
    const stage = viewer.querySelector<HTMLElement>('.covo-image-zoom');
    let animation: Animation | undefined;
    if (stage?.animate && !viewer.closest('[data-reduce-motion="true"]')
      && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const destination = stage.getBoundingClientRect();
      const fit = Math.min((destination.width - 16) / photo.width, (destination.height - 16) / photo.height);
      if (fit > 0) {
        const scale = Math.min(1, photo.origin.width / (photo.width * fit), photo.origin.height / (photo.height * fit));
        const x = photo.origin.x + photo.origin.width / 2 - destination.x - destination.width / 2;
        const y = photo.origin.y + photo.origin.height / 2 - destination.y - destination.height / 2;
        animation = stage.animate([
          { transform: `translate(${x}px, ${y}px) scale(${scale})`, opacity: .55 },
          { transform: 'none', opacity: 1 },
        ], { duration: 235, easing: 'cubic-bezier(.2,.75,.25,1)' });
      }
    }
    return () => { animation?.cancel(); if (viewer.open) viewer.close(); };
  }, [photo]);

  return <dialog ref={dialog} className="covo-photo-viewer covo-profile-photo-viewer" aria-label={label}
    onClose={event => { event.stopPropagation(); if (!event.currentTarget.open) onClose(); }}
    onCancel={event => { event.stopPropagation(); event.preventDefault(); closePhotoViewer(event.currentTarget); }}
    onKeyDown={event => event.stopPropagation()}
    onClick={event => { event.stopPropagation(); dismissPhotoBackdrop(event); }}>
    <header className="covo-photo-viewer-header">
      <h2 className="flex-1 truncate text-sm font-semibold">{label}</h2>
      {extension && !failed && <a className="covo-icon" href={photo.source} download={label + '.' + extension} aria-label="表示中の画像を保存"><Download size={17}/></a>}
      <button type="button" autoFocus className="covo-icon" aria-label="プレビューを閉じる" onClick={() => closePhotoViewer(dialog.current)}><X size={18}/></button>
    </header>
    {failed ? <p className="covo-profile-photo-error" role="status">画像を開けませんでした。</p>
      : <AttachmentZoomImage source={photo.source} name={label} onError={() => setFailed(true)} />}
  </dialog>;
}

export function ProfilePhoto({ source, label, className, children }: {
  source?: string;
  label: string;
  className?: string;
  children: ReactNode;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [photo, setPhoto] = useState<Photo>();
  const [failed, setFailed] = useState<string>();

  useLayoutEffect(() => setPhoto(undefined), [source]);

  if (!source) return <>{children}</>;
  return <>
    <button ref={trigger} type="button" className={['covo-profile-photo-trigger', className].filter(Boolean).join(' ')}
      aria-label={label + 'を拡大'} aria-haspopup="dialog" disabled={failed === source}
      onErrorCapture={event => { if (event.target instanceof HTMLImageElement) setFailed(source); }}
      onClick={event => {
        const image = event.currentTarget.querySelector('img');
        if (!image?.currentSrc || !image.naturalWidth || !image.naturalHeight) return;
        event.currentTarget.focus({ preventScroll: true });
        setPhoto({ source: image.currentSrc, origin: image.getBoundingClientRect(), width: image.naturalWidth, height: image.naturalHeight });
      }}>
      {children}
    </button>
    {photo && failed !== source && <ProfilePhotoViewer photo={photo} label={label} onClose={() => {
      setPhoto(undefined);
      trigger.current?.focus({ preventScroll: true });
    }}/>}
  </>;
}

export function ProfileBannerPhoto({ source, name }: { source?: string; name: string }) {
  if (!source) return null;
  return <ProfilePhoto source={source} label={name + 'の背景画像'} className="covo-profile-banner-trigger">
    <img src={source} alt="" referrerPolicy="no-referrer"/>
  </ProfilePhoto>;
}
