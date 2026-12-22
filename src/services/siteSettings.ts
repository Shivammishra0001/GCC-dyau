import { createContext, useContext } from 'react'
import { api } from '../lib/api'

/** Editable site settings served by /api/content/settings (admin → Content → Settings). */
export type SiteSettings = {
  contactEmail: string
  phoneDisplay: string
  addressLines: string[]
  mapLat?: number | null
  mapLon?: number | null
  mapLabel: string
  linkedin: string
  instagram: string
  siteUrl: string
  heroEyebrow?: string
  heroHeadline?: string
  heroBody?: string
  announcement: string
}

export const emptySettings: SiteSettings = { contactEmail: '', phoneDisplay: '', addressLines: [], mapLabel: '', linkedin: '', instagram: '', siteUrl: '', announcement: '' }

export const SiteSettingsContext = createContext<SiteSettings>(emptySettings)
export const useSiteSettings = () => useContext(SiteSettingsContext)

export async function loadSiteSettings(): Promise<SiteSettings> {
  try {
    return { ...emptySettings, ...(await api<Partial<SiteSettings>>('/api/content/settings')) }
  } catch {
    return emptySettings
  }
}

/** Static brand facts merged with admin-managed settings; components read contact details from here. */
export function useSiteFacts() {
  const s = useSiteSettings()
  const phoneHref = s.phoneDisplay ? `tel:${s.phoneDisplay.replace(/[^+\d]/g, '')}` : ''
  return {
    contact: {
      email: s.contactEmail,
      phoneDisplay: s.phoneDisplay,
      phoneHref,
      addressLines: s.addressLines,
      map: s.mapLat != null && s.mapLon != null ? { lat: s.mapLat, lon: s.mapLon, label: s.mapLabel || 'Our office' } : null,
    },
    social: { linkedin: s.linkedin, instagram: s.instagram },
    hasContact: Boolean(s.contactEmail || s.phoneDisplay || s.addressLines.length),
    hasSocial: Boolean(s.linkedin || s.instagram),
    hero: { eyebrow: s.heroEyebrow, headline: s.heroHeadline, body: s.heroBody },
    announcement: s.announcement,
  }
}
