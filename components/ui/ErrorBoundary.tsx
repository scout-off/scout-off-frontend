import React, { Component, ReactNode } from 'react';
import * as Sentry from '@sentry/nextjs';
import { logger } from '@/lib/clientLogger';

import React, { Component, ErrorInfo, ReactNode } from 'react';
import { useTranslations } from 'next-intl';

interface Props {
  children: ReactNode;
  fallback?: ReactNode;
}

interface State {
  hasError: boolean;
  error?: Error;
}

function DefaultFallback({ onRetry }: { onRetry: () => void }) {
  let title = 'Something went wrong';
  let description = 'An error occurred while rendering this page. Please try again.';
  let retryLabel = 'Try again';

  try {
    const t = useTranslations('errors.boundary');
    title = t('title');
    description = t('description');
    retryLabel = t('retry');
  } catch {
    // Intl provider may have failed; fall back to English defaults.
  }

  return (
    <div className="flex min-h-[200px] flex-col items-center justify-center gap-4 p-6 text-center">
      <h2 className="text-lg font-semibold">{title}</h2>
      <p className="text-sm text-muted-foreground">{description}</p>
      <button
        type="button"
        onClick={onRetry}
        className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"
      >
        {retryLabel}
      </button>
    </div>
  );
}

export class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    logger.error('ErrorBoundary caught an error', {
      error: String(error),
      componentStack: errorInfo.componentStack,
    });

    // Forward to Sentry via the npm package's exported API (issue #1495).
    // The previous code checked `window.Sentry`, but @sentry/nextjs (v10)
    // does not install a `window.Sentry` global (only the CDN loader script
    // does), so every error caught by this boundary was logged to the
    // console and never reached Sentry. Importing captureException and
    // withScope directly from '@sentry/nextjs' works regardless of how
    // Sentry was loaded and is the documented way to report errors from
    // a React class component.
    Sentry.withScope((scope) => {
      scope.setContext('react', { componentStack: errorInfo.componentStack });
      Sentry.captureException(error);
    });
  }

  handleRetry = () => {
    this.setState({ hasError: false, error: undefined });
  };

  render() {
    if (this.state.hasError) {
      if (this.props.fallback) {
        return this.props.fallback;
      }
      return <DefaultFallback onRetry={this.handleRetry} />;
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
