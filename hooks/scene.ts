import type { Agent, Place } from '../types'

// About how wide a character cell is in the app; the surface shrinks a picture that comes out too wide.
const CELL_PX = 8
const COL_W = 120
const ROW_H = 105
const WALL = 40
const WALK_MS = 1400
// shortcut: only this many agents are drawn (Svg has a size cap), the list under the scene still names them all.
const MAX_DRAWN = 21

// Pixel art: each letter is one square of the matching colour.
const BODY = ['...HHHHHH...', '..HHHHHHHH..', '..HSSSSSSH..', '..SKSSSSKS..', '..SSSSSSSS..', '...SSSSSS...', '..CCCCCCCC..', '.CCCCCCCCCC.', '.CCCCCCCCCC.', '.SCCCCCCCCS.', '..CCCCCCCC..', '..PPPPPPPP..']
const STAND = ['..PPP..PPP..', '..PPP..PPP..', '..PPP..PPP..', '..KKK..KKK..']
const STEP = ['..PPP..PPP..', '..PPP..KKK..', '..KKK.......']
const DESK = ['....KKKKKKKK....', '....KLLLLLLK....', '....KLLLLLLK....', '....KKKKKKKK....', '.......KK.......', 'WWWWWWWWWWWWWWWW', 'WWWWWWWWWWWWWWWW', '.DD..........DD.']
const CHARGER = ['.GGGGGG.', '.GLLLLG.', '.GLLLLG.', '.GGGGGG.', '.GGGYGG.', '.GGYYGG.', '.GGYYGG.', '.GGYGGG.', 'KKKKKKKK']

const pixels = (rows: string[], colors: Record<string, string>, size: number, top = 0) =>
  rows
    .flatMap((row, y) =>
      [...row.matchAll(/([A-Z])\1*/g)].map(
        run => `<rect x="${run.index * size}" y="${(y + top) * size}" width="${run[0].length * size}" height="${size}" fill="${colors[run[1] ?? '']}"/>`,
      ),
    )
    .join('')

const pick = (list: string[], n: number) => list[n % list.length] ?? ''

const colorsOf = (id: string) => {
  let h = 0
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return {
    K: '#1d2b2a',
    H: pick(['#2b1d14', '#6b3a1e', '#15161c', '#8a5a2b'], h),
    S: pick(['#e0a878', '#c68642', '#8d5524', '#f1c9a5'], h >>> 3),
    C: pick(['#c8442f', '#2f6fdb', '#7a3fa0', '#1f7a4d', '#d9772b', '#b83a72'], h >>> 6),
    P: pick(['#2f3b52', '#4a3b2a', '#39423f'], h >>> 9),
  }
}

const xml = (s: string) =>
  s.replace(/[\u0000-\u001f]/g, ' ').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const cut = (s: string, n: number) => {
  const chars = [...s]
  return chars.length > n ? `${chars.slice(0, n - 1).join('')}…` : s
}

const line = (text: string, y: number, paper: string, ink: string) => {
  const shown = cut(text, 20)
  const w = [...shown].length * 5.3 + 10
  return `<rect x="${-w / 2}" y="${y}" width="${w}" height="14" fill="${paper}"/><text x="0" y="${y + 10}" text-anchor="middle" font-family="monospace" font-size="8.5" fill="${ink}">${xml(shown)}</text>`
}

export const statusOf = (a: Agent) =>
  a.place === 'front' ? 'Permission chahiye!' : a.isWorking ? a.doing || 'Soch raha hai' : 'Free, charge ho raha'

/** The whole office as one SVG document, sized to a pane `cells` wide: a wider pane gets more desks to a row. */
export function drawOffice(all: Agent[], now: number, cells: number): { source: string; width: number; height: number } {
  const shownWidth = Math.max(240, cells * CELL_PX)
  const cols = Math.min(6, Math.max(3, Math.floor(shownWidth / 120)))
  const agents = all.filter(a => a.slot < MAX_DRAWN)
  const rows = Math.floor(Math.max(0, ...agents.map(a => a.slot)) / cols) + 1
  const width = cols * COL_W
  const frontTop = WALL + rows * ROW_H * 2
  const height = frontTop + rows * ROW_H + 6

  const band: Record<Place, number> = { charger: 0, desk: 1, front: 2 }
  const spot = (place: Agent['from'], slot: number) => {
    const x = ((slot % cols) + 0.5) * COL_W
    if (place === 'door') return { x, y: height + 60 }
    const y = WALL + band[place] * rows * ROW_H + (Math.floor(slot / cols) + 1) * ROW_H
    return { x: place === 'charger' ? x + 12 : x, y: place === 'desk' ? y - 18 : y - 4 }
  }

  let floor = ''
  for (let y = WALL; y < height; y += 40)
    for (let x = ((y - WALL) / 40) % 2 ? 40 : 0; x < width; x += 80)
      floor += `<rect x="${x}" y="${y}" width="40" height="40" fill="#ceb688"/>`

  // Drawn back to front, so a desk covers the legs of whoever sits behind it.
  const layers: { y: number; svg: string }[] = []
  for (let slot = 0; slot < rows * cols; slot++) {
    const c = spot('charger', slot)
    layers.push({ y: c.y - 3, svg: `<g transform="translate(${c.x - 54} ${c.y - 38})">${pixels(CHARGER, { G: '#e9efe9', L: '#8fe0c8', Y: '#f2b632', K: '#1d2b2a' }, 4)}</g>` })
    const d = spot('desk', slot)
    layers.push({ y: d.y + 1, svg: `<g transform="translate(${d.x - 32} ${d.y - 17})">${pixels(DESK, { K: '#1d2b2a', L: '#8fe0c8', W: '#8a5a34', D: '#5f3c20' }, 4)}</g>` })
  }
  for (const a of agents) {
    const to = spot(a.place, a.slot)
    const from = spot(a.from, a.slot)
    const gone = Math.max(0, now - a.movedAt)
    const isWalking = gone < WALK_MS && a.from !== a.place
    const colors = colorsOf(a.id)
    const legs = isWalking
      ? `<g>${pixels(STAND, colors, 3, 12)}<animate attributeName="opacity" values="1;0" calcMode="discrete" dur="0.3s" repeatDur="${(WALK_MS - gone) / 1000}s"/></g><g opacity="0">${pixels(STEP, colors, 3, 12)}<animate attributeName="opacity" values="0;1" calcMode="discrete" dur="0.3s" repeatDur="${(WALK_MS - gone) / 1000}s"/></g>`
      : pixels(STAND, colors, 3, 12)
    const walk = isWalking
      ? `<animateTransform attributeName="transform" type="translate" from="${from.x} ${from.y}" to="${to.x} ${to.y}" begin="-${gone / 1000}s" dur="${WALK_MS / 1000}s"/>`
      : ''
    const isAsking = a.place === 'front'
    const mood = isAsking ? 'hop' : a.place === 'desk' ? 'type' : ''
    layers.push({
      y: to.y,
      svg: `<g transform="translate(${to.x} ${to.y})">${walk}<g class="${mood}"><g transform="translate(-18 -48)">${pixels(BODY, colors, 3)}${legs}</g></g>${line(a.name, -82, '#1d2b2a', '#fff8e7')}${line(statusOf(a), -68, isAsking ? '#f2b632' : '#fff8e7', '#1d2b2a')}</g>`,
    })
  }

  const source = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" shape-rendering="crispEdges"><style>.type{animation:t .5s steps(2) infinite}.hop{animation:h .8s ease-out infinite}@keyframes t{50%{transform:translateY(2px)}}@keyframes h{30%{transform:translateY(-6px)}60%{transform:none}}@media (prefers-reduced-motion:reduce){.type,.hop{animation:none}}</style><rect width="${width}" height="${height}" fill="#d9c39a"/>${floor}<rect width="${width}" height="${WALL}" fill="#24524e"/><rect y="${WALL - 5}" width="${width}" height="5" fill="#183c39"/><rect y="${frontTop}" width="${width}" height="${height - frontTop}" fill="#e8a92e" opacity="0.3"/><path d="M0 ${frontTop}H${width}" stroke="#f2b632" stroke-width="3" stroke-dasharray="9 5"/><text x="6" y="${frontTop + 13}" font-family="monospace" font-size="8" font-weight="700" fill="#1d2b2a">PERMISSION LINE</text>${layers
    .sort((a, b) => a.y - b.y)
    .map(l => l.svg)
    .join('')}</svg>`
  return { source, width: Math.round(shownWidth), height: Math.round((shownWidth * height) / width) }
}
