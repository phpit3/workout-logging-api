export function normalize(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}
