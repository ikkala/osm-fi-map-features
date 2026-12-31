export interface Built {
  year?: number;
  /** OSM's start_date as tagged */
  startDate?: string;
}

/** Undefined for a start_date it does not read, such as "~1897" */
function yearsAllowed(value: string): [earliest: number, latest: number] | undefined {
  const date = value.trim();
  const year = /^(\d{4})(?:-\d\d(?:-\d\d)?)?$/.exec(date);
  if (year) {
    return [Number(year[1]), Number(year[1])];
  }
  const decade = /^(\d{3})0s$/.exec(date);
  if (decade) {
    return [Number(decade[1]) * 10, Number(decade[1]) * 10 + 9];
  }
  // a century's years are counted both from 1 and from 0 ("C19": 1801-1900 or 1800-1899): it allows either
  const century = /^(?:(early|mid|late) )?C(\d{1,2})$/.exec(date);
  if (century) {
    const first = (Number(century[2]) - 1) * 100;
    const third = { early: [0, 34], mid: [33, 67], late: [66, 100] }[century[1] ?? ""] ?? [0, 100];
    return [first + third[0], first + third[1]];
  }
  const span = /^(\S+)\.\.(\S+)$/.exec(date);
  if (span) {
    const from = yearsAllowed(span[1]);
    const to = yearsAllowed(span[2]);
    return from && to ? [from[0], to[1]] : undefined;
  }
  const before = /^before (\S+)$/.exec(date);
  if (before) {
    const until = yearsAllowed(before[1]);
    return until ? [-Infinity, until[0] - 1] : undefined;
  }
  const after = /^after (\S+)$/.exec(date);
  if (after) {
    const since = yearsAllowed(after[1]);
    return since ? [since[1] + 1, Infinity] : undefined;
  }
  return undefined;
}

/** The year a start_date names, when it names one */
export function exactYear(startDate: string | undefined): number | undefined {
  const b = startDate === undefined ? undefined : yearsAllowed(startDate);
  return b && b[0] === b[1] ? b[0] : undefined;
}

/** True as well for a start_date it cannot read */
export function allows(startDate: string, year: number, slackYears = 0): boolean {
  const b = yearsAllowed(startDate);
  return !b || (year >= b[0] - slackYears && year <= b[1] + slackYears);
}

/** Undefined where what is known does not tell */
export function builtBefore(built: Built, year: number): boolean | undefined {
  if (built.year !== undefined) {
    return built.year < year;
  }
  const b = built.startDate === undefined ? undefined : yearsAllowed(built.startDate);
  if (!b) {
    return undefined;
  }
  return b[1] < year || year === Infinity ? true : b[0] >= year ? false : undefined;
}

/** The eras: earliest first, each ending before its year. Undefined where what is known does not tell which */
export function eraOf<T extends { before: number }>(built: Built, eras: readonly T[]): T | undefined {
  for (const era of eras) {
    const inIt = builtBefore(built, era.before);
    if (inIt !== false) {
      return inIt ? era : undefined;
    }
  }
  return undefined;
}
