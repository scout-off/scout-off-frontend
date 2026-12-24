'use client';

import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { ExternalLink as ExternalLinkIcon } from 'lucide-react';

interface ExternalLinkProps {
  href: string;
  children: ReactNode;
  className?: string;
}

export function ExternalLink({ href, children, className }: ExternalLinkProps) {
  const t = useTranslations('common');

  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={className}
    >
      {children}
      <ExternalLinkIcon aria-hidden className="inline ml-1 h-3 w-3" />
      <span className="sr-only">{t('opens_in_new_tab')}</span>
    </a>
  );
}

export default ExternalLink;
