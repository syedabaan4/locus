import * as React from "react"

/**
 * The element menus and tooltips must stay inside, when that is smaller than the page. The popover
 * sets it, because its window is wider than the part of it that shows.
 */
export const CollisionBoundaryContext = React.createContext<Element | null>(null)

export function useCollisionBoundary() {
  return React.useContext(CollisionBoundaryContext) ?? undefined
}
