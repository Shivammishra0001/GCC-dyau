import { useEffect, useState } from 'react'
import { admin, type FeatureKey } from './api'

type Flags = Partial<Record<FeatureKey, boolean>>
let cache: Flags | null = null
let inflight: Promise<Flags> | null = null
const listeners = new Set<(f: Flags) => void>()

/** One fetch of the module switches per page load, shared by the sidebar and every page that hides a card behind a flag. */
export function loadFeatures(force = false): Promise<Flags> {
  if (cache && !force) return Promise.resolve(cache)
  if (!inflight) {
    inflight = admin.features()
      .then((items) => { cache = Object.fromEntries(items.map((f) => [f.key, f.enabled])) as Flags; listeners.forEach((l) => l(cache!)); return cache })
      .catch(() => cache ?? {})
      .finally(() => { inflight = null })
  }
  return inflight
}

export function useFeatures() {
  const [flags, setFlags] = useState<Flags>(cache ?? {})
  useEffect(() => {
    listeners.add(setFlags)
    loadFeatures().then(setFlags)
    return () => { listeners.delete(setFlags) }
  }, [])
  return flags
}

export const useFeature = (key: FeatureKey) => Boolean(useFeatures()[key])
