'use client';

import Image from 'next/image';
import { useState } from 'react';
import { brandingImageDefaults, brandingImagePath } from '../shared/branding';

type Slot = 'landing-workspace-image' | 'guide-workspace-image';

export default function WorkspacePreviewImage({ slot, alt, loading }: {
  slot: Slot;
  alt: string;
  loading?: 'eager' | 'lazy';
}) {
  const [failedSlot, setFailedSlot] = useState<Slot>();
  return (
    <Image
      src={failedSlot === slot ? brandingImageDefaults[slot] : brandingImagePath(slot)}
      alt={alt}
      width={1600}
      height={840}
      loading={loading}
      unoptimized
      onError={() => setFailedSlot(slot)}
    />
  );
}
