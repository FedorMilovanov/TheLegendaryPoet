import { useLayoutEffect, useRef } from 'react';
import { ArrowLeft } from 'lucide-react';
import { Link } from './ui/Link';

export function focusRecovery(heading: HTMLHeadingElement | null) {
  if (!heading || heading.closest('[inert]') || document.querySelector('[aria-modal="true"]')) return;
  const active = document.activeElement;
  if (active && active !== document.body && active.id !== 'main-content') return;
  heading.focus({ preventScroll: true });
  const box = heading.getBoundingClientRect();
  if (box.top < 88 || box.bottom > window.innerHeight - 80) {
    heading.scrollIntoView({ block: 'center', behavior: 'instant' });
  }
}

type MissingDetailProps = { title: string; to: string; action: string };

export default function MissingDetail({ title, to, action }: MissingDetailProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => focusRecovery(heading.current), [title]);
  return (
    <section data-missing-detail aria-labelledby="missing-heading"
      className="theme-page-surface theme-text flex min-h-[90svh] flex-col items-center justify-center px-5 pb-28 pt-28 text-center">
      <div aria-hidden="true" className="theme-poet-accent flex items-center gap-4 font-serif text-2xl tracking-widest">
        <span className="h-px w-12 bg-current opacity-50" />404<span className="h-px w-12 bg-current opacity-50" />
      </div>
      <h1 id="missing-heading" ref={heading} tabIndex={-1}
        className="recovery-heading mt-4 scroll-mt-28 text-balance font-serif text-4xl leading-tight sm:text-5xl">
        {title}
      </h1>
      <p className="theme-functional-muted mt-3 max-w-xs text-balance leading-relaxed">
        Возможно, ссылка устарела или в адресе есть ошибка.
      </p>
      <Link to={to} className="theme-control-action mt-7 inline-flex min-h-12 items-center justify-center gap-2 rounded-full border border-current/40 px-5 py-2 font-medium transition-colors hover:border-current focus-visible:outline-2 focus-visible:outline-offset-4">
        <ArrowLeft size={17} aria-hidden="true" />{action}
      </Link>
    </section>
  );
}
