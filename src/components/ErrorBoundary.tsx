import { Component, createRef, type ErrorInfo, type ReactNode } from 'react';
import { Home, RotateCw, WifiOff } from 'lucide-react';
import { Link } from './ui/Link';
import { focusRecovery } from './MissingDetail';
import { applyTransientDiscoveryHead } from '../routes/discoveryHead';
import { isChunkLoadFailure, rearmFailedRoutes, recoverMountedChunk } from '../routes/routeModules';

interface ErrorBoundaryProps {
  children: ReactNode;
  resetKey?: string;
  visitKey?: string;
  onRetry?: () => void;
  variant?: 'root' | 'page';
}

interface ErrorBoundaryState {
  hasError: boolean;
  chunkFailure: boolean;
}

export default class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, chunkFailure: false };

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, chunkFailure: isChunkLoadFailure(error) };
  }

  private heading = createRef<HTMLHeadingElement>();

  componentDidCatch(error: Error, _info: ErrorInfo) {
    if (typeof window === 'undefined' || this.props.resetKey !== window.location.pathname) return;
    applyTransientDiscoveryHead('error', window.location.pathname);
    if (this.props.variant === 'page') recoverMountedChunk(error);
    focusRecovery(this.heading.current);
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps, prevState: ErrorBoundaryState) {
    if (prevState.hasError && this.state.hasError &&
        (prevProps.resetKey !== this.props.resetKey || prevProps.visitKey !== this.props.visitKey)) {
      rearmFailedRoutes();
      this.setState({ hasError: false, chunkFailure: false });
    }
  }

  private reload = () => {
    if (typeof window !== 'undefined') window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      const pageMode = this.props.variant === 'page';
      const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
      const retry = !this.state.chunkFailure && this.props.onRetry;
      const description = offline
        ? 'Проверьте подключение к интернету и попробуйте ещё раз.'
        : retry
          ? 'Не удалось открыть материал. Можно повторить загрузку, не прерывая музыку.'
          : 'Не удалось загрузить страницу целиком. Обновите её, чтобы получить текущую версию сайта.';

      return (
        <section
          className={`flex items-center justify-center px-4 text-center text-white ${pageMode ? 'min-h-[85svh] pb-28 pt-28' : 'min-h-screen bg-[#050505] py-20'}`}
          role="alert"
          aria-live="assertive"
        >
          <div className="theme-dark-island theme-dark-island-text relative w-full max-w-xl overflow-hidden rounded-[2rem] border border-amber-300/15 bg-[#061018] bg-[radial-gradient(circle_at_50%_0%,rgba(251,191,36,0.09),transparent_40%)] p-5 shadow-[0_28px_100px_rgba(0,0,0,0.42)] sm:p-10">
            <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-2xl border border-amber-300/15 bg-amber-300/[0.055] text-amber-200">
              {offline ? <WifiOff size={24} /> : <RotateCw size={24} />}
            </div>
            <div className="section-label">{offline ? 'Нет соединения' : 'Загрузка прервалась'}</div>
            <h1 ref={this.heading} tabIndex={-1} className="recovery-heading mb-4 scroll-mt-28 text-balance font-serif text-3xl font-bold sm:text-4xl">{offline ? 'Загрузка не завершилась' : 'Попробуем восстановить страницу'}</h1>
            <p className="mx-auto mb-8 max-w-md text-sm leading-relaxed text-cyan-100/80">{description}</p>
            <div className="flex flex-col justify-center gap-3 sm:flex-row">
              <button
                type="button"
                onClick={retry || this.reload}
                className="inline-flex min-h-12 items-center justify-center gap-2 rounded-full bg-cyan-300 px-6 text-xs font-bold uppercase tracking-[0.14em] text-black transition hover:bg-cyan-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-100"
              >
                <RotateCw size={16} /> {retry ? 'Повторить попытку' : 'Обновить страницу'}
              </button>
              <Link
                to="/"
                className="inline-flex min-h-12 items-center justify-center gap-2 rounded-full border border-cyan-400/15 px-6 text-xs font-bold uppercase tracking-[0.14em] text-cyan-200 transition hover:border-cyan-300/35 hover:bg-cyan-400/[0.055] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-200"
              >
                <Home size={16} /> На главную
              </Link>
            </div>
          </div>
        </section>
      );
    }

    return this.props.children;
  }
}
