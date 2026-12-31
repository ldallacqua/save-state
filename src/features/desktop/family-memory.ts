/** When this computer next reads the games a Steam family shares by itself (`steam-family.ts`). */
const NEXT = 'shelf:steam-family-next'

/** Undefined where storage is off, so nothing can be remembered; 0 when never read. */
export const nextFamilyRead = (): number | undefined => {
  try {
    const next = Number(window.localStorage.getItem(NEXT) ?? 0)
    return Number.isFinite(next) ? next : 0
  } catch {
    return undefined
  }
}

/** Whether it was kept. */
export const rememberFamilyRead = (next: number): boolean => {
  try {
    window.localStorage.setItem(NEXT, String(next))
    return true
  } catch {
    return false
  }
}
