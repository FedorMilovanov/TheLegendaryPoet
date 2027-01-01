import './AnalyticsConsent.css';
import { useEffect, useRef, useState } from 'react';
import { Link } from './ui/Link';
import {
  ANALYTICS_CONSENT_EVENT,
  ANALYTICS_ROUTE_SETTLED_EVENT,
  getAnalyticsConsent,
  hasConfiguredAnalytics,
  initAnalytics,
  observeAnalyticsConsentStorage,
  setAnalyticsConsent,
  trackPageView,
  type AnalyticsConsent,
  type AnalyticsRouteSettledDetail,
} from '../utils/analytics';

export function AnalyticsRouteTracker() {
  const settledRouteRef = useRef<AnalyticsRouteSettledDetail | null>(null);
  const lastTrackedNavigationRef = useRef<string | null>(null);

  useEffect(() => {
    const send = (detail: AnalyticsRouteSettledDetail) => {
      settledRouteRef.current = detail;
      if (getAnalyticsConsent() !== 'granted') return;
      if (lastTrackedNavigationRef.current === detail.navigationToken) return;

      initAnalytics();
      trackPageView(detail.path, detail.title);
      lastTrackedNavigationRef.current = detail.navigationToken;
    };

    const handleSettledRoute = (event: Event) => {
      send((event as CustomEvent<AnalyticsRouteSettledDetail>).detail);
    };
    const handleConsent = (event: Event) => {
      const next = (event as CustomEvent<AnalyticsConsent | null>).detail;
      if (next !== 'granted') {
        lastTrackedNavigationRef.current = null;
        return;
      }
      const settledRoute = settledRouteRef.current;
      if (settledRoute) send(settledRoute);
    };

    window.addEventListener(ANALYTICS_ROUTE_SETTLED_EVENT, handleSettledRoute);
    window.addEventListener(ANALYTICS_CONSENT_EVENT, handleConsent);
    const stopObservingStorage = observeAnalyticsConsentStorage();
    return () => {
      stopObservingStorage();
      window.removeEventListener(ANALYTICS_ROUTE_SETTLED_EVENT, handleSettledRoute);
      window.removeEventListener(ANALYTICS_CONSENT_EVENT, handleConsent);
    };
  }, []);

  return null;
}

export default function AnalyticsConsentBanner() {
  const [consent, setConsent] = useState<AnalyticsConsent | null>(() => getAnalyticsConsent());

  useEffect(() => {
    const handleConsent = (event: Event) => setConsent((event as CustomEvent<AnalyticsConsent | null>).detail);
    window.addEventListener(ANALYTICS_CONSENT_EVENT, handleConsent);
    return () => window.removeEventListener(ANALYTICS_CONSENT_EVENT, handleConsent);
  }, []);

  if (!hasConfiguredAnalytics() || consent !== null) return null;

  const choose = (value: AnalyticsConsent) => {
    setAnalyticsConsent(value);
    setConsent(value);
  };

  return (
    <aside
      aria-label="Настройки аналитики"
      className="analytics-consent-banner theme-dark-island fixed inset-x-3 z-[105] mx-auto max-w-3xl tlp-consent-shadow"
    >
      <div className="grid gap-5 md:grid-cols-[1fr_auto] md:items-center">
        <div>
          <h2 className="font-serif font-semibold theme-dark-island-text">Помочь улучшать проект?</h2>
          <p className="text-sm theme-dark-island-muted">
            Необязательная аналитика Google и Яндекса загружается только после согласия. Отказ не ограничивает статьи, музыку и другие функции. Подробнее — в{' '}
            <Link to="/privacy" className="theme-dark-island-accent underline decoration-cyan-300/35 underline-offset-4">
              политике конфиденциальности
            </Link>.
          </p>
        </div>
        <div className="tlp-consent-options">
          <button
            type="button"
            onClick={() => choose('denied')}
            className="tlp-consent-action"
          >
            Без аналитики
          </button>
          <button
            type="button"
            onClick={() => choose('granted')}
            className="tlp-consent-action"
          >
            Разрешить
          </button>
        </div>
      </div>
    </aside>
  );
}
