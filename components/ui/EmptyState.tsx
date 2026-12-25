import type { ReactNode } from 'react';

interface EmptyStateProps {
  title: string;
  description?: string;
  icon?: ReactNode;
  /**
   * Optional illustration slot rendered above the icon/title. Pass a
   * lightweight SVG (see components/ui/EmptyStateIllustrations.tsx) to give
   * the empty state more visual polish than an icon alone. When provided it
   * replaces the icon, since the two would otherwise compete for attention.
   */
  illustration?: ReactNode;
  action?: { label: string; onClick: () => void };
  /**
   * Heading level for the title. Defaults to h3; pages that render the empty
   * state directly under their h1 should pass 'h2' to keep heading order.
   */
  headingLevel?: 'h2' | 'h3' | 'h4';
}

export default function EmptyState({
  title,
  description,
  icon,
  illustration,
  action,
  headingLevel: Heading = 'h3',
}: EmptyStateProps) {
  return (
    <div className="flex flex-col items-center justify-center py-16 px-4 text-center">
      {illustration ? (
        <div className="mb-4" data-testid="empty-state-illustration-slot">
          {illustration}
        </div>
      ) : (
        <div className="text-gray-400 dark:text-gray-600 mb-4">
          {icon ?? (
            <svg
              xmlns="http://www.w3.org/2000/svg"
              className="w-12 h-12 mx-auto"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={1.5}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M19.5 14.25v-2.625a3.375 3.375 0 0 0-3.375-3.375h-1.5A1.125 1.125 0 0 1 13.5 7.125v-1.5a3.375 3.375 0 0 0-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.505-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 0 0-9-9Z"
              />
            </svg>
          )}
        </div>
      )}
      <Heading className="text-gray-900 dark:text-white font-semibold text-lg">
        {title}
      </Heading>
      {description && (
        <p className="text-gray-500 dark:text-gray-400 text-sm mt-1 max-w-sm">
          {description}
        </p>
      )}
      {action && (
        <button
          onClick={action.onClick}
          className="mt-4 bg-brand-green text-black font-semibold px-5 py-2 rounded-lg hover:opacity-90 transition"
        >
          {action.label}
        </button>
      )}
    </div>
  );
}
