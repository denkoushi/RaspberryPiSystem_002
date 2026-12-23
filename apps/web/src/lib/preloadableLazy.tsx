import { lazy, useState, type ComponentType } from 'react';

/**
 * 先に読み終えていれば、Suspense を通さずにそのまま描く lazy。
 * React.lazy は読み込み済みでも一度は待ちに入り、React は待ちの表示を最低300ms 保つため、その分遅れる。
 */
export function preloadableLazy<P extends object>(load: () => Promise<{ default: ComponentType<P> }>) {
  let ready: ComponentType<P> | undefined;
  const preload = () => load().then(module => {
    ready = module.default;
    return module;
  });
  const Lazy = lazy(preload) as unknown as ComponentType<P>;
  function Preloadable(props: P) {
    // 表示中に読み終わっても部品を差し替えない(作り直しになり入力が消えるため)。
    const [Component] = useState(() => ready ?? Lazy);
    return <Component {...props} />;
  }
  return Object.assign(Preloadable, { preload });
}
