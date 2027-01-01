export function present<T extends {} | null>(item: T | undefined): T {
  if (item === undefined) {
    throw new RangeError("an item is missing");
  }
  return item;
}

export function itemAt<T extends {} | null>(items: ArrayLike<T>, index: number): T {
  const item = items[index];
  if (item === undefined) {
    throw new RangeError(`no item ${index} among ${items.length}`);
  }
  return item;
}

export function firstOf<T extends {} | null>(items: ArrayLike<T>): T {
  return itemAt(items, 0);
}

export function lastOf<T extends {} | null>(items: ArrayLike<T>): T {
  return itemAt(items, items.length - 1);
}

export function pairsOf<T extends {} | null>(items: ArrayLike<T>): [T, T][] {
  const pairs: [T, T][] = [];
  for (let i = 1; i < items.length; i++) {
    pairs.push([present(items[i - 1]), present(items[i])]);
  }
  return pairs;
}
