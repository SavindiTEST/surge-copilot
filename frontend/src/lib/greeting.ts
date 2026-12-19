/** "Good morning, Sophie", by the clock on this computer. */
export function greeting(name?: string) {
  const h = new Date().getHours()
  const hello = h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'
  const first = (name ?? '').trim().split(' ')[0]
  return first ? `${hello}, ${first}` : hello
}
