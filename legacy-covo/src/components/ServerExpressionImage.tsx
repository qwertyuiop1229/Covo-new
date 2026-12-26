import { useEffect, useRef, useState } from 'react';
import { loadExpressionImage, type ExpressionScope, type ServerExpression } from '../services/serverExpressions';

export function ExpressionImage({ scope, item, size, decorative }: {
  scope: ExpressionScope; item: Pick<ServerExpression, 'slot' | 'id' | 'name'>; size: number; decorative?: boolean;
}) {
  const node = useRef<HTMLSpanElement>(null);
  const [result, setResult] = useState<{ key: string; url?: string }>();
  const key = scope.uid + '/' + scope.server + '/' + item.id;
  useEffect(() => {
    if (!node.current) return;
    let active = true;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      void loadExpressionImage(scope, item.slot, item.id).then(url => { if (active) setResult({ key, url }); });
    });
    observer.observe(node.current);
    return () => { active = false; observer.disconnect(); };
  }, [key, item.slot, item.id, scope.uid, scope.server]);
  const url = result?.key === key ? result.url : undefined;
  return <span ref={node} className="covo-expression-image" style={{ minWidth: size, minHeight: size }}>
    {url ? <img src={url} alt={decorative ? '' : item.name} width={size} height={size} draggable={false} />
      : result?.key === key ? <span className="text-xs">:{item.name}:</span> : <span aria-hidden="true" className="covo-expression-placeholder" />}
  </span>;
}


