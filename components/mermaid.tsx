'use client';

import { useTheme } from 'next-themes';
import { use, useEffect, useId, useState } from 'react';

export function Mermaid({ chart }: { chart: string }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) return null;
  return <MermaidContent chart={chart} />;
}

const cache = new Map<string, Promise<unknown>>();

function cachePromise<T>(key: string[], load: () => Promise<T>): Promise<T> {
  const cacheKey = key.join(':');
  const cached = cache.get(cacheKey);
  if (cached) return cached as Promise<T>;
  const promise = load();
  cache.set(cacheKey, promise);
  return promise;
}

function MermaidContent({ chart }: { chart: string }) {
  const id = useId();
  const { resolvedTheme } = useTheme();
  const { default: mermaid } = use(cachePromise(['mermaid'], () => import('mermaid')));

  mermaid.initialize({
    startOnLoad: false,
    fontFamily: 'inherit',
    theme: resolvedTheme === 'dark' ? 'dark' : 'default',
  });

  const { svg } = use(cachePromise([chart, resolvedTheme ?? ''], () => mermaid.render(id, chart)));

  return <div dangerouslySetInnerHTML={{ __html: svg }} />;
}
