'use client';

import Image, { type ImageLoaderProps } from 'next/image';
import { getMediaProxyUrl } from '@/lib/mediaUrl';

/**
 * Custom next/image loader that routes every IPFS image through the
 * same-origin signed media proxy (`/api/media/[cid]`) instead of a raw
 * gateway URL. The proxy is already CDN-cached and immutable per CID, so
 * next/image's own optimizer is bypassed (`unoptimized`) — resizing, if
 * ever needed, belongs in the proxy (see issue #1855 follow-up).
 */
export function ipfsImageLoader({ src }: ImageLoaderProps): string {
  // `src` is expected to be a bare CID; tolerate an already-built proxy path.
  if (src.startsWith('/api/media/')) return src;
  return getMediaProxyUrl(src);
}

export interface IpfsImageProps {
  cid: string;
  alt: string;
  width?: number;
  height?: number;
  fill?: boolean;
  sizes?: string;
  className?: string;
  priority?: boolean;
}

export default function IpfsImage({
  cid,
  alt,
  width,
  height,
  fill,
  sizes,
  className,
  priority,
}: IpfsImageProps) {
  return (
    <Image
      loader={ipfsImageLoader}
      src={cid}
      alt={alt}
      width={fill ? undefined : (width ?? 160)}
      height={fill ? undefined : (height ?? 160)}
      fill={fill}
      sizes={sizes}
      className={className}
      priority={priority}
      unoptimized
    />
  );
}
