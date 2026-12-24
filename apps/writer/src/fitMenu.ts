/** Between a menu over the editor and the edge of the space it has. */
export const EDGE = 4

/**
 * A menu too tall for `room` in one column takes two, filled downwards. Returns its height that
 * way; the caller caps it to the room, and it scrolls if it's still too short.
 */
export const fitColumns = (menu: HTMLElement, room: number): number => {
  menu.style.maxHeight = ""
  delete menu.dataset.columns
  if (menu.offsetHeight > room) {
    menu.dataset.columns = "2"
    menu.style.setProperty("--menu-rows", String(Math.ceil(menu.children.length / 2)))
  }
  return menu.offsetHeight
}
