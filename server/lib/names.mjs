const SCIENTIST_NAMES = [
  "Noether",
  "Turing",
  "Lovelace",
  "Ramanujan",
  "Curie",
  "Euler",
  "Hopper",
  "Shannon",
  "Feynman",
  "Kovalevskaya",
  "Gauss",
  "Hamilton",
  "Germain",
  "Hilbert",
  "Knuth",
  "Dijkstra",
  "Lamport",
  "Liskov",
  "McCarthy",
  "Backus",
  "Meitner",
  "Wu",
  "Chandrasekhar",
  "Sohonie",
  "Mirzakhani",
  "Zhang",
  "Al-Khwarizmi",
  "Hypatia",
  "Babbage",
  "Bernoulli",
  "Faraday",
  "Maxwell"
];

const VALID_CUSTOM_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/;

export function sanitizeWorkerName(name) {
  if (typeof name !== "string") return null;
  const trimmed = name.trim();
  if (!trimmed || !VALID_CUSTOM_NAME.test(trimmed)) return null;
  return trimmed;
}

export class WorkerNameAllocator {
  constructor(existingNames = []) {
    this.used = new Set(existingNames.map(n => String(n).toLowerCase()));
    this.cursor = Math.floor(Math.random() * SCIENTIST_NAMES.length);
  }

  /** Mark names taken elsewhere (for example by another server process) as used. */
  observe(names = []) {
    for (const n of names) {
      if (n) this.used.add(String(n).toLowerCase());
    }
  }

  allocate(requestedName = null) {
    const clean = sanitizeWorkerName(requestedName);
    if (clean) {
      if (!this.used.has(clean.toLowerCase())) {
        this.used.add(clean.toLowerCase());
        return clean;
      }
      for (let i = 2; i < 1000; i++) {
        const candidate = `${clean}-${i}`;
        if (!this.used.has(candidate.toLowerCase())) {
          this.used.add(candidate.toLowerCase());
          return candidate;
        }
      }
    }

    for (let offset = 0; offset < SCIENTIST_NAMES.length; offset++) {
      const idx = (this.cursor + offset) % SCIENTIST_NAMES.length;
      const candidate = SCIENTIST_NAMES[idx];
      if (!this.used.has(candidate.toLowerCase())) {
        this.cursor = (idx + 1) % SCIENTIST_NAMES.length;
        this.used.add(candidate.toLowerCase());
        return candidate;
      }
    }

    // All pool names exhausted; append numeric suffix
    for (let suffix = 2; suffix < 1000; suffix++) {
      const base = SCIENTIST_NAMES[this.cursor % SCIENTIST_NAMES.length];
      this.cursor++;
      const candidate = `${base}-${suffix}`;
      if (!this.used.has(candidate.toLowerCase())) {
        this.used.add(candidate.toLowerCase());
        return candidate;
      }
    }

    return `Worker-${Date.now().toString(36)}`;
  }
}
