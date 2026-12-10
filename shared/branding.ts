export const brandingImageDefaults = {
  logo: '/mark.svg',
  'workspace-signin-image': '/login-artwork.webp',
  'landing-workspace-image': '/landing-workspace.webp',
  'guide-workspace-image': '/landing-workspace.webp',
} as const;

export type BrandingImageSlot = keyof typeof brandingImageDefaults;

const brandingImagePrefix = '/api/branding/';

export function brandingImagePath(slot: BrandingImageSlot) {
  return brandingImagePrefix + slot;
}

export function parseBrandingImagePath(path: string): BrandingImageSlot | null {
  if (!path.startsWith(brandingImagePrefix)) return null;
  const slot = path.slice(brandingImagePrefix.length);
  return Object.hasOwn(brandingImageDefaults, slot) ? slot as BrandingImageSlot : null;
}
