export function parseEpisodes(value) {
  const items = new Set();
  for (const part of String(value ?? "").split(",")) {
    const match = /^\s*(\d+)\s*(?:[-–]\s*(\d+)\s*)?$/.exec(part);
    if (!match) throw Error("Enter episodes like 51–54, 58, 60.");
    const first = Number(match[1]),
      last = Number(match[2] ?? first);
    if (first < 1 || last < first || last > 99999)
      throw Error("Use ascending ranges and episode numbers from 1 to 99999.");
    if (last - first >= 500) throw Error("Add up to 500 episodes per batch.");
    for (let n = first; n <= last; n++) {
      items.add(n);
      if (items.size > 500) throw Error("Add up to 500 episodes per batch.");
    }
  }
  return [...items];
}
